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

describe("reports overview (Step 7f)", () => {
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

  const overview = (user: RegisteredUser, qs = "") =>
    ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/reports/overview${qs}`,
      headers: bearer(user.accessToken),
    });
  const createIssue = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(user.accessToken),
      payload: { title: "Issue", ...body },
    });

  it("aggregates status, velocity, workload, priority and type pivots", async () => {
    const types = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issue-types`,
      headers: bearer(owner.accessToken),
    });
    const bugId = ((types.json() as { items: Array<{ id: string; name: string }> }).items.find((t) => t.name === "Bug")!).id;

    await createIssue(owner, { title: "Open high", priority: "high", assigneeId: member.id, issueTypeId: bugId, estimate: 3 });
    await createIssue(owner, { title: "Doing", priority: "high", assigneeId: member.id, status: "in_progress" });
    await createIssue(owner, { title: "Done bug", priority: "low", status: "done", issueTypeId: bugId, estimate: 5 });

    const res = await overview(member);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      total: number;
      byStatus: Record<string, number>;
      percentDone: number;
      estimateByStatus: Record<string, number>;
      velocity: { last7Days: number };
      workload: Array<{ key: string | null; open: number; done: number }>;
      byPriority: Array<{ key: string; high: number }>;
      byType: Array<{ key: string | null; total: number }>;
      avgCycleTimeDays: number | null;
    };
    expect(body.total).toBe(3);
    expect(body.byStatus).toEqual({ open: 1, in_progress: 1, done: 1 });
    expect(body.percentDone).toBe(33.3);
    expect(body.estimateByStatus).toEqual({ open: 3, in_progress: 0, done: 5 });
    expect(body.velocity.last7Days).toBe(1);
    expect(body.workload).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: member.id, open: 1, in_progress: 1 })]),
    );
    expect(body.byPriority).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "high", open: 1, in_progress: 1 })]),
    );
    expect(body.byType).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: bugId, total: 2 })]),
    );
    expect(typeof body.avgCycleTimeDays).toBe("number");
  });

  it("blockers list, epic rollup, burndown + flow series lengths", async () => {
    const epic = (await createIssue(owner, { title: "Epic" })).json() as { id: string };
    const child = (await createIssue(owner, { title: "Child", parentId: epic.id, estimate: 2 })).json() as { id: string };
    await createIssue(owner, { title: "Child done", parentId: epic.id, status: "done", estimate: 3 });
    const blocker = (await createIssue(owner, { title: "Blocker" })).json() as { id: string };
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${blocker.id}/links`,
      headers: bearer(owner.accessToken),
      payload: { linkedIssueId: child.id, type: "blocks" },
    });

    const body = (await overview(owner, "?days=7")).json() as {
      blockers: Array<{ id: string }>;
      epics: Array<{ id: string; totalIssues: number; doneIssues: number; estimateSum: number }>;
      burndown: unknown[];
      cumulativeFlow: unknown[];
    };
    expect(body.blockers.map((b) => b.id)).toEqual([child.id]);
    expect(body.epics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: epic.id, totalIssues: 2, doneIssues: 1, estimateSum: 5 }),
      ]),
    );
    expect(body.burndown).toHaveLength(7);
    expect(body.cumulativeFlow).toHaveLength(7);
  });

  it("cycle scope narrows the overview; cross-project cycleId → 400", async () => {
    const cycle = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/cycles`,
      headers: bearer(owner.accessToken),
      payload: { name: "S1", startDate: new Date().toISOString(), endDate: new Date(Date.now() + 7 * 86400000).toISOString() },
    });
    const cycleId = (cycle.json() as { id: string }).id;
    await createIssue(owner, { title: "In cycle", cycleId });
    await createIssue(owner, { title: "No cycle" });

    const scoped = (await overview(owner, `?cycleId=${cycleId}`)).json() as { total: number };
    expect(scoped.total).toBe(1);
    expect((await overview(owner, "?cycleId=00000000-0000-0000-0000-000000000000")).statusCode).toBe(400);
    expect((await overview(owner, "?days=0")).statusCode).toBe(400);
    expect((await overview(owner, "?days=999")).statusCode).toBe(400);
  });

  it("permissions: members read, outsider 404, anonymous 401", async () => {
    expect((await overview(member)).statusCode).toBe(200);
    expect((await overview(outsider)).statusCode).toBe(404);
    const anon = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/reports/overview`,
    });
    expect(anon.statusCode).toBe(401);
  });
});
