import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addMember,
  bearer,
  makeProject,
  makeTestApp,
  registerUser,
  resetDb,
  type RegisteredUser,
  type TestApp,
} from "../helpers.js";

// A known Monday: 2026-12-21 is a Monday.
const MONDAY = "2026-12-21";
const TUESDAY = "2026-12-22";

describe("timesheets (backlog #1)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let outsider: RegisteredUser;
  let projectId: string;
  let issueId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    outsider = await registerUser(ctx.app, "outsider@example.com", "Outsider");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
    const issue = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "Timed work" },
    });
    issueId = (issue.json() as { id: string }).id;
  });

  afterEach(async () => {
    await ctx.close();
  });

  const log = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/worklogs",
      headers: bearer(user.accessToken),
      payload: body,
    });

  it("upserts per (user, issue, day) and week overviews normalize to Monday", async () => {
    const first = await log(member, { issueId, date: TUESDAY, minutes: 60 });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ date: TUESDAY, minutes: 60 });

    const second = await log(member, { issueId, date: TUESDAY, minutes: 90, note: "more" });
    expect(second.json()).toMatchObject({ minutes: 90, note: "more" });
    expect(await ctx.prisma.worklog.count({ where: { userId: member.id } })).toBe(1);

    // Wednesday param normalizes to the Monday week.
    const week = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me/timesheets/2026-12-23",
      headers: bearer(member.accessToken),
    });
    expect(week.json()).toMatchObject({ weekStart: MONDAY, status: "draft", totalMinutes: 90 });
    expect((week.json() as { byIssue: Array<{ minutes: number }> }).byIssue).toEqual([
      expect.objectContaining({ issueId, minutes: 90 }),
    ]);
  });

  it("lifecycle: submit → approve → lock blocks edits; self-review forbidden", async () => {
    await log(member, { issueId, date: MONDAY, minutes: 120 });

    const approveEarly = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/timesheets/${member.id}/${MONDAY}/approve`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(approveEarly.statusCode).toBe(409); // still draft

    const submitted = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/me/timesheets/${MONDAY}/submit`,
      headers: bearer(member.accessToken),
      payload: {},
    });
    expect(submitted.json()).toMatchObject({ status: "submitted" });

    // Edits blocked while submitted.
    expect((await log(member, { issueId, date: MONDAY, minutes: 30 })).statusCode).toBe(409);

    // Self-approval forbidden even for the owner reviewing own week.
    await log(owner, { issueId, date: MONDAY, minutes: 10 });
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/me/timesheets/${MONDAY}/submit`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    const selfApprove = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/timesheets/${owner.id}/${MONDAY}/approve`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(selfApprove.statusCode).toBe(403);

    const approved = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/timesheets/${member.id}/${MONDAY}/approve`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(approved.json()).toMatchObject({ status: "approved" });

    const locked = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/timesheets/${member.id}/${MONDAY}/lock`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(locked.json()).toMatchObject({ status: "locked" });
    expect((await log(member, { issueId, date: TUESDAY, minutes: 30 })).statusCode).toBe(409);
  });

  it("reject returns week to editable draft; outsider approver gets 403", async () => {
    await log(member, { issueId, date: MONDAY, minutes: 60 });
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/me/timesheets/${MONDAY}/submit`,
      headers: bearer(member.accessToken),
      payload: {},
    });
    const byOutsider = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/timesheets/${member.id}/${MONDAY}/approve`,
      headers: bearer(outsider.accessToken),
      payload: {},
    });
    expect(byOutsider.statusCode).toBe(403);

    const rejected = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/timesheets/${member.id}/${MONDAY}/reject`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(rejected.json()).toMatchObject({ status: "rejected" });
    // Editable again (and reopens to draft).
    expect((await log(member, { issueId, date: MONDAY, minutes: 45 })).statusCode).toBe(201);
    const week = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/me/timesheets/${MONDAY}`,
      headers: bearer(member.accessToken),
    });
    expect(week.json()).toMatchObject({ status: "draft", totalMinutes: 45 });
  });

  it("pending queue lists submitted weeks of shared-project members to maintainers", async () => {
    await log(member, { issueId, date: MONDAY, minutes: 60 });
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/me/timesheets/${MONDAY}/submit`,
      headers: bearer(member.accessToken),
      payload: {},
    });
    const pending = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/timesheets/pending",
      headers: bearer(owner.accessToken),
    });
    expect(pending.json()).toMatchObject({
      items: [expect.objectContaining({ userId: member.id, weekStart: MONDAY, totalMinutes: 60 })],
    });
    const outsiderPending = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/timesheets/pending",
      headers: bearer(outsider.accessToken),
    });
    expect(outsiderPending.json()).toEqual({ items: [] });
  });

  it("project timesheet report aggregates minutes per user and issue", async () => {
    await log(member, { issueId, date: MONDAY, minutes: 60 });
    await log(owner, { issueId, date: MONDAY, minutes: 30 });
    const report = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/reports/timesheet?from=${MONDAY}&to=${TUESDAY}`,
      headers: bearer(member.accessToken),
    });
    expect(report.json()).toMatchObject({
      totalMinutes: 90,
      byUser: expect.arrayContaining([
        expect.objectContaining({ userId: member.id, minutes: 60 }),
        expect.objectContaining({ userId: owner.id, minutes: 30 }),
      ]),
      byIssue: [expect.objectContaining({ issueId, minutes: 90 })],
    });
    const outsiderReport = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/reports/timesheet`,
      headers: bearer(outsider.accessToken),
    });
    expect(outsiderReport.statusCode).toBe(404);
  });

  it("validates dates/minutes and hides others' worklogs", async () => {
    expect((await log(member, { issueId, date: "2026-13-40", minutes: 10 })).statusCode).toBe(400);
    expect((await log(member, { issueId, date: MONDAY, minutes: 0 })).statusCode).toBe(400);
    expect((await log(member, { issueId, date: MONDAY, minutes: 2000 })).statusCode).toBe(400);
    expect((await log(outsider, { issueId, date: MONDAY, minutes: 10 })).statusCode).toBe(404);

    await log(member, { issueId, date: MONDAY, minutes: 60 });
    const mine = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me/worklogs",
      headers: bearer(member.accessToken),
    });
    expect((mine.json() as { items: unknown[] }).items).toHaveLength(1);
    const theirs = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me/worklogs",
      headers: bearer(owner.accessToken),
    });
    expect((theirs.json() as { items: unknown[] }).items).toHaveLength(0);
  });
});
