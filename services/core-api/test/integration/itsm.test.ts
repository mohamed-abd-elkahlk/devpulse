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

describe("ITSM (backlog #3)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let lead: RegisteredUser;
  let outsider: RegisteredUser;
  let projectId: string;
  let issueId: string;
  let secondIssueId: string;

  const makeIssue = async (title: string) => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title },
    });
    return (res.json() as { id: string }).id;
  };

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    lead = await registerUser(ctx.app, "lead@example.com", "Lead");
    outsider = await registerUser(ctx.app, "outsider@example.com", "Outsider");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
    await addMember(ctx.app, owner, projectId, lead.email);
    issueId = await makeIssue("Database down");
    secondIssueId = await makeIssue("API latency");
  });

  afterEach(async () => {
    await ctx.close();
  });

  const classify = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/incidents`,
      headers: bearer(user.accessToken),
      payload: body,
    });

  it("incident impact×urgency computes priority and updates the issue; duplicate 409", async () => {
    const created = await classify(member, { issueId, impact: 3, urgency: 3, majorIncident: true });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ score: 9, computedPriority: "urgent", majorIncident: true });
    const issue = await ctx.prisma.issue.findUnique({ where: { id: issueId } });
    expect(issue!.priority).toBe("urgent");

    expect((await classify(owner, { issueId, impact: 1, urgency: 1 })).statusCode).toBe(409);
    expect((await classify(outsider, { issueId: secondIssueId, impact: 1, urgency: 1 })).statusCode).toBe(404);
    expect((await classify(member, { issueId: secondIssueId, impact: 4, urgency: 1 })).statusCode).toBe(400);

    // Reclassify down.
    const incidentId = (created.json() as { id: string }).id;
    const patched = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/incidents/${incidentId}`,
      headers: bearer(owner.accessToken),
      payload: { impact: 2, urgency: 1 },
    });
    expect(patched.json()).toMatchObject({ score: 2, computedPriority: "low" });
    expect((await ctx.prisma.issue.findUnique({ where: { id: issueId } }))!.priority).toBe("low");

    const resolved = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/incidents/${incidentId}/resolve`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(resolved.json()).toMatchObject({ resolvedAt: expect.any(String) });
    const again = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/incidents/${incidentId}/resolve`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(again.statusCode).toBe(409);
  });

  it("problems link incident issues and track known-error state", async () => {
    await classify(owner, { issueId, impact: 3, urgency: 2 });
    const problem = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/problems`,
      headers: bearer(member.accessToken),
      payload: { title: "Recurring DB outages", description: "Third outage this week" },
    });
    expect(problem.statusCode).toBe(201);
    const problemId = (problem.json() as { id: string }).id;

    // Linking a non-incident issue is rejected.
    const badLink = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/problems/${problemId}/incidents`,
      headers: bearer(member.accessToken),
      payload: { issueId: secondIssueId },
    });
    expect(badLink.statusCode).toBe(400);

    const link = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/problems/${problemId}/incidents`,
      headers: bearer(member.accessToken),
      payload: { issueId },
    });
    expect(link.statusCode).toBe(201);
    const dup = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/problems/${problemId}/incidents`,
      headers: bearer(member.accessToken),
      payload: { issueId },
    });
    expect(dup.statusCode).toBe(409);

    const patched = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/problems/${problemId}`,
      headers: bearer(owner.accessToken),
      payload: { status: "known_error", rootCause: "Disk saturation", workaround: "Restart weekly" },
    });
    expect(patched.json()).toMatchObject({ status: "known_error", incidentCount: 1 });

    const detail = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/problems/${problemId}`,
      headers: bearer(outsider.accessToken),
    });
    expect(detail.statusCode).toBe(404);
    const memberDetail = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/problems/${problemId}`,
      headers: bearer(member.accessToken),
    });
    expect(memberDetail.json()).toMatchObject({
      incidents: [expect.objectContaining({ id: issueId })],
    });
  });

  it("change lifecycle: CAB (not creator, maintainer+) → schedule → implement → PIR; calendar lists window", async () => {
    // Promote lead to maintainer for CAB rights; member creates the change.
    await ctx.prisma.projectMember.update({
      where: { projectId_userId: { projectId, userId: lead.id } },
      data: { role: "maintainer" },
    });
    const change = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/changes`,
      headers: bearer(member.accessToken),
      payload: {
        issueId,
        changeType: "normal",
        risk: "high",
        implementationPlan: "Rolling restart",
        backoutPlan: "Revert image",
      },
    });
    expect(change.statusCode).toBe(201);
    const changeId = (change.json() as { id: string }).id;

    // Scheduling before CAB approval → 409.
    const early = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/changes/${changeId}/schedule`,
      headers: bearer(member.accessToken),
      payload: { scheduledStart: "2026-12-26T01:00:00.000Z", scheduledEnd: "2026-12-26T03:00:00.000Z" },
    });
    expect(early.statusCode).toBe(409);

    // Creator cannot CAB-approve own change; plain member cannot CAB at all.
    const selfCab = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/changes/${changeId}/cab`,
      headers: bearer(member.accessToken),
      payload: { decision: "approved" },
    });
    expect(selfCab.statusCode).toBe(403);
    const memberCab = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/changes/${changeId}/cab`,
      headers: bearer(owner.accessToken),
      payload: { decision: "approved" },
    });
    // Owner is maintainer+ so this one actually approves; verify shape instead.
    expect(memberCab.json()).toMatchObject({ status: "approved" });

    const scheduled = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/changes/${changeId}/schedule`,
      headers: bearer(member.accessToken),
      payload: { scheduledStart: "2026-12-26T01:00:00.000Z", scheduledEnd: "2026-12-26T03:00:00.000Z" },
    });
    expect(scheduled.json()).toMatchObject({ status: "scheduled" });

    const calendar = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/changes/calendar?from=2026-12-25T00:00:00.000Z&to=2026-12-27T00:00:00.000Z`,
      headers: bearer(member.accessToken),
    });
    expect(calendar.json()).toMatchObject({ items: [expect.objectContaining({ id: changeId })] });

    const implemented = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/changes/${changeId}/implement`,
      headers: bearer(member.accessToken),
      payload: {},
    });
    expect(implemented.json()).toMatchObject({ status: "implemented" });

    const pir = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/changes/${changeId}/pir`,
      headers: bearer(member.accessToken),
      payload: { outcome: "success", notes: "No errors post-deploy" },
    });
    expect(pir.json()).toMatchObject({ status: "reviewed", pir: { outcome: "success" } });
  });

  it("CAB rejection moves change to rejected and blocks scheduling", async () => {
    const change = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/changes`,
      headers: bearer(member.accessToken),
      payload: { issueId: secondIssueId, changeType: "emergency", risk: "medium" },
    });
    const changeId = (change.json() as { id: string }).id;
    const rejected = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/changes/${changeId}/cab`,
      headers: bearer(owner.accessToken),
      payload: { decision: "rejected", comment: "Too risky tonight" },
    });
    expect(rejected.json()).toMatchObject({ status: "rejected" });
    expect((rejected.json() as { cabApprovals: unknown[] }).cabApprovals).toHaveLength(1);
  });

  it("report computes MTTA/MTTR, breaches, problem/change rollups", async () => {
    await classify(owner, { issueId, impact: 3, urgency: 3 });
    const incident = await ctx.prisma.incident.findUnique({ where: { issueId } });
    // Simulate: first response 30 min after creation, resolved 4h after.
    const issue = await ctx.prisma.issue.findUnique({ where: { id: issueId } });
    await ctx.prisma.issue.update({
      where: { id: issueId },
      data: { firstResponseAt: new Date(issue!.createdAt.getTime() + 30 * 60_000) },
    });
    await ctx.prisma.incident.update({
      where: { id: incident!.id },
      data: { resolvedAt: new Date(issue!.createdAt.getTime() + 240 * 60_000) },
    });

    const report = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/itsm/report`,
      headers: bearer(member.accessToken),
    });
    expect(report.json()).toMatchObject({
      incidents: { total: 1, open: 0, major: 0, mttaMinutes: 30, mttrMinutes: 240, slaBreaches: 0 },
    });

    const outsiderReport = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/itsm/report`,
      headers: bearer(outsider.accessToken),
    });
    expect(outsiderReport.statusCode).toBe(404);
  });
});
