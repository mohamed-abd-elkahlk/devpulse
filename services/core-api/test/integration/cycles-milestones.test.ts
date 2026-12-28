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

const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString();
};

describe("cycles + milestones (Step 7c)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let outsider: RegisteredUser;
  let projectId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    outsider = await registerUser(ctx.app, "outsider@example.com", "Outsider");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
  });

  afterEach(async () => {
    await ctx.close();
  });

  const cycles = (user: RegisteredUser) =>
    ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/cycles`,
      headers: bearer(user.accessToken),
    });
  const createCycle = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/cycles`,
      headers: bearer(user.accessToken),
      payload: body,
    });
  const createMilestone = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/milestones`,
      headers: bearer(user.accessToken),
      payload: body,
    });
  const createIssue = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(user.accessToken),
      payload: { title: "Issue", ...body },
    });
  const patchIssue = (user: RegisteredUser, id: string, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${id}`,
      headers: bearer(user.accessToken),
      payload: body,
    });

  it("cycle CRUD + validation: end before start 400; member cannot create (403); viewer can list", async () => {
    expect(
      (await createCycle(owner, { name: "Bad", startDate: day(2), endDate: day(1) })).statusCode,
    ).toBe(400);
    const created = await createCycle(owner, { name: "Sprint 1", startDate: day(-2), endDate: day(5) });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      name: "Sprint 1",
      completedAt: null,
      progress: { total: 0, percentDone: 0 },
    });

    expect(
      (await createCycle(member, { name: "Nope", startDate: day(0), endDate: day(7) })).statusCode,
    ).toBe(403);
    expect((await cycles(member)).statusCode).toBe(200);
    expect((await cycles(outsider)).statusCode).toBe(404);
  });

  it("issues join cycles; progress + burndown reflect statuses", async () => {
    const cycle = (await createCycle(owner, { name: "S1", startDate: day(-2), endDate: day(5) })).json() as { id: string };
    const open = (await createIssue(owner, { title: "Open one", cycleId: cycle.id })).json() as { id: string };
    const done = (await createIssue(owner, { title: "Done one", cycleId: cycle.id, status: "done" })).json() as { id: string };
    expect(open.id).toBeTruthy();

    const progress = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/cycles/${cycle.id}/progress`,
      headers: bearer(member.accessToken),
    });
    expect(progress.json()).toEqual({
      cycleId: cycle.id,
      total: 2,
      byStatus: { open: 1, in_progress: 0, done: 1 },
      percentDone: 50,
    });

    const burndown = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/cycles/${cycle.id}/burndown`,
      headers: bearer(owner.accessToken),
    });
    expect(burndown.statusCode).toBe(200);
    const body = burndown.json() as { total: number; points: Array<{ remaining: number }> };
    expect(body.total).toBe(2);
    expect(body.points.length).toBeGreaterThanOrEqual(3);
    expect(body.points[body.points.length - 1]?.remaining).toBe(1);

    // Reassign done issue out of the cycle via PATCH.
    const moved = await patchIssue(owner, done.id, { cycleId: null });
    expect(moved.json()).toMatchObject({ cycleId: null });
  });

  it("complete with carryover moves only unfinished issues; completed cycle is immutable", async () => {
    const c1 = (await createCycle(owner, { name: "S1", startDate: day(-7), endDate: day(0) })).json() as { id: string };
    const c2 = (await createCycle(owner, { name: "S2", startDate: day(1), endDate: day(8) })).json() as { id: string };
    const open = (await createIssue(owner, { title: "Carry me", cycleId: c1.id })).json() as { id: string };
    const done = (await createIssue(owner, { title: "Stay done", cycleId: c1.id, status: "done" })).json() as { id: string };

    const complete = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/cycles/${c1.id}/complete`,
      headers: bearer(owner.accessToken),
      payload: { carryOverToCycleId: c2.id },
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.json()).toMatchObject({ carriedOver: 1 });
    expect((complete.json() as { completedAt: string | null }).completedAt).not.toBeNull();

    const openNow = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${open.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(openNow.json()).toMatchObject({ cycleId: c2.id });
    const doneNow = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${done.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(doneNow.json()).toMatchObject({ cycleId: c1.id });

    // Immutable: patch + re-complete + assigning new issues all rejected.
    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/cycles/${c1.id}`,
      headers: bearer(owner.accessToken),
      payload: { name: "Rename" },
    });
    expect(patch.statusCode).toBe(409);
    const again = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/cycles/${c1.id}/complete`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(again.statusCode).toBe(409);
    expect((await createIssue(owner, { title: "Late", cycleId: c1.id })).statusCode).toBe(409);
    expect((await patchIssue(owner, open.id, { cycleId: c1.id })).statusCode).toBe(409);
  });

  it("cycle assignment validates project ownership (400 cross-project)", async () => {
    const other = (await makeProject(ctx.app, owner, { name: "Other" })).id;
    const foreign = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${other}/cycles`,
      headers: bearer(owner.accessToken),
      payload: { name: "Foreign", startDate: day(0), endDate: day(7) },
    });
    const foreignId = (foreign.json() as { id: string }).id;
    expect((await createIssue(owner, { cycleId: foreignId })).statusCode).toBe(400);
  });

  it("milestones: CRUD, progress, complete immutability, delete unlinks issues", async () => {
    const created = await createMilestone(owner, { name: "v1.0", dueDate: day(30) });
    expect(created.statusCode).toBe(201);
    const ms = created.json() as { id: string };
    const issue = (await createIssue(owner, { title: "Ship it", milestoneId: ms.id })).json() as { id: string };
    expect(issue.id).toBeTruthy();

    const progress = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/milestones/${ms.id}/progress`,
      headers: bearer(member.accessToken),
    });
    expect(progress.json()).toMatchObject({ milestoneId: ms.id, total: 1, percentDone: 0 });

    await patchIssue(owner, issue.id, { status: "done" });
    const progress2 = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/milestones/${ms.id}/progress`,
      headers: bearer(owner.accessToken),
    });
    expect(progress2.json()).toMatchObject({ percentDone: 100 });

    const complete = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/milestones/${ms.id}/complete`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(complete.statusCode).toBe(200);
    expect((await createIssue(owner, { milestoneId: ms.id })).statusCode).toBe(409);

    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/milestones/${ms.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(del.statusCode).toBe(204);
    const after = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(after.json()).toMatchObject({ milestoneId: null });
  });

  it("member cannot create milestones (403); outsider 404 on lists", async () => {
    expect((await createMilestone(member, { name: "Nope" })).statusCode).toBe(403);
    const outsiderList = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/milestones`,
      headers: bearer(outsider.accessToken),
    });
    expect(outsiderList.statusCode).toBe(404);
    const anon = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/cycles`,
    });
    expect(anon.statusCode).toBe(401);
  });
});
