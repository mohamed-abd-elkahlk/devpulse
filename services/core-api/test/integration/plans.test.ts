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

describe("plans (backlog #4)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let outsider: RegisteredUser;
  let projectA: string;
  let projectB: string;
  let projectC: string;
  let a1: string;
  let a2: string;
  let b1: string;
  let c1: string;

  const makeIssue = async (projectId: string, payload: Record<string, unknown>) => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(owner.accessToken),
      payload,
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { id: string }).id;
  };

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    outsider = await registerUser(ctx.app, "outsider@example.com", "Outsider");
    projectA = (await makeProject(ctx.app, owner)).id;
    projectB = (await makeProject(ctx.app, owner)).id;
    projectC = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectA, member.email);
    a1 = await makeIssue(projectA, { title: "Epic A1", estimate: 5 });
    a2 = await makeIssue(projectA, { title: "Epic A2", estimate: 3 });
    b1 = await makeIssue(projectB, { title: "Epic B1", estimate: 8, assigneeId: owner.id });
    c1 = await makeIssue(projectC, { title: "Unrelated" });
    // A1 blocks A2.
    const link = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${a1}/links`,
      headers: bearer(owner.accessToken),
      payload: { linkedIssueId: a2, type: "blocks" },
    });
    expect(link.statusCode).toBe(201);
  });

  afterEach(async () => {
    await ctx.close();
  });

  const makePlan = async (user: RegisteredUser = owner) => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/plans",
      headers: bearer(user.accessToken),
      payload: {
        name: "2027 Roadmap",
        projectIds: [projectA, projectB],
        startDate: "2027-01-04",
        endDate: "2027-03-31",
      },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { id: string }).id;
  };

  const addItem = (planId: string, user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/plans/${planId}/items`,
      headers: bearer(user.accessToken),
      payload: body,
    });

  const seedItems = async (planId: string) => {
    expect((await addItem(planId, owner, { issueId: a1, plannedStart: "2027-01-04", plannedEnd: "2027-01-09" })).statusCode).toBe(201);
    expect((await addItem(planId, owner, { issueId: a2, plannedStart: "2027-01-20", plannedEnd: "2027-01-23" })).statusCode).toBe(201);
    expect((await addItem(planId, owner, { issueId: b1, plannedStart: "2027-01-04", plannedEnd: "2027-01-12" })).statusCode).toBe(201);
  };

  it("plan CRUD + access: linked-project member reads, outsider 404, read-only member cannot write", async () => {
    const planId = await makePlan();
    const detail = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/plans/${planId}`,
      headers: bearer(member.accessToken),
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      name: "2027 Roadmap",
      projects: expect.arrayContaining([expect.objectContaining({ id: projectA }), expect.objectContaining({ id: projectB })]),
    });

    const outsiderGet = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/plans/${planId}`,
      headers: bearer(outsider.accessToken),
    });
    expect(outsiderGet.statusCode).toBe(404);
    // Outsider cannot create a plan over someone else's projects.
    expect((await ctx.app.inject({
      method: "POST",
      url: "/api/v1/plans",
      headers: bearer(outsider.accessToken),
      payload: { name: "Sneaky", projectIds: [projectA], startDate: "2027-01-04", endDate: "2027-02-01" },
    })).statusCode).toBe(404);
    // Member is not maintainer on every linked project → write 403.
    expect((await addItem(planId, member, { issueId: a1, plannedStart: "2027-01-04", plannedEnd: "2027-01-09" })).statusCode).toBe(403);
    // Bad range → 400.
    expect((await ctx.app.inject({
      method: "POST",
      url: "/api/v1/plans",
      headers: bearer(owner.accessToken),
      payload: { name: "Bad", projectIds: [projectA], startDate: "2027-02-01", endDate: "2027-01-01" },
    })).statusCode).toBe(400);
    // List visibility.
    const memberList = await ctx.app.inject({ method: "GET", url: "/api/v1/plans", headers: bearer(member.accessToken) });
    expect((memberList.json() as { items: Array<{ id: string }> }).items.map((p) => p.id)).toContain(planId);
    const outsiderList = await ctx.app.inject({ method: "GET", url: "/api/v1/plans", headers: bearer(outsider.accessToken) });
    expect((outsiderList.json() as { items: unknown[] }).items).toHaveLength(0);
  });

  it("items: linked-project issues only, dup 409, bad window 400", async () => {
    const planId = await makePlan();
    await seedItems(planId);
    expect((await addItem(planId, owner, { issueId: a1, plannedStart: "2027-02-01", plannedEnd: "2027-02-05" })).statusCode).toBe(409);
    expect((await addItem(planId, owner, { issueId: c1, plannedStart: "2027-02-01", plannedEnd: "2027-02-05" })).statusCode).toBe(400);
    const badWindow = await addItem(planId, owner, { issueId: a1, plannedStart: "2027-02-05", plannedEnd: "2027-02-01" });
    expect(badWindow.statusCode).toBe(400);
  });

  it("auto-schedule packs by blocks dependencies from the plan start", async () => {
    const planId = await makePlan();
    await seedItems(planId);
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/plans/${planId}/auto-schedule`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const byIssue = new Map<string, { plannedStart: string; plannedEnd: string }>(
      (res.json() as { items: Array<{ issueId: string; plannedStart: string; plannedEnd: string }> }).items.map((i) => [
        i.issueId,
        { plannedStart: i.plannedStart, plannedEnd: i.plannedEnd },
      ]),
    );
    // A1: Jan 4 + 5d window; A2 starts when A1 ends (5d→Jan 9) + 3d; B1 parallel from Jan 4 + 8d.
    expect(byIssue.get(a1)).toEqual({ plannedStart: "2027-01-04", plannedEnd: "2027-01-09" });
    expect(byIssue.get(a2)).toEqual({ plannedStart: "2027-01-09", plannedEnd: "2027-01-12" });
    expect(byIssue.get(b1)).toEqual({ plannedStart: "2027-01-04", plannedEnd: "2027-01-12" });
  });

  it("capacity buckets weekly points and flags over-capacity weeks", async () => {
    const planId = await makePlan();
    await seedItems(planId);
    const res = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/plans/${planId}/capacity?capacityPointsPerWeek=10`,
      headers: bearer(owner.accessToken),
    });
    const body = res.json() as {
      totalPoints: number;
      weeks: Array<{ weekStart: string; loadPoints: number; overCapacity: boolean }>;
      byAssignee: Array<{ userId: string; points: number }>;
      overCapacityWeeks: string[];
    };
    expect(body.totalPoints).toBe(16);
    const firstWeek = body.weeks.find((w) => w.weekStart === "2027-01-04");
    // A1 (5) + B1 (8) start in week of Jan 4; A2 starts Jan 20 (week of Jan 18).
    expect(firstWeek).toMatchObject({ loadPoints: 13, overCapacity: true });
    expect(body.overCapacityWeeks).toContain("2027-01-04");
    expect(body.byAssignee).toEqual(expect.arrayContaining([expect.objectContaining({ userId: owner.id, points: 8 })]));
  });

  it("scenarios snapshot items; moving an item or auto-scheduling diverges without touching the plan", async () => {
    const planId = await makePlan();
    await seedItems(planId);
    const scenario = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/plans/${planId}/scenarios`,
      headers: bearer(owner.accessToken),
      payload: { name: "Lean Q1", capacityPointsPerWeek: 10 },
    });
    expect(scenario.statusCode).toBe(201);
    const scenarioId = (scenario.json() as { id: string }).id;
    expect(scenario.json()).toMatchObject({ itemCount: 3 });

    const detail = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/plans/${planId}/scenarios/${scenarioId}`,
      headers: bearer(owner.accessToken),
    });
    const scenB1 = (detail.json() as { items: Array<{ id: string; issueId: string }> }).items.find((i) => i.issueId === b1)!;
    const moved = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/plans/${planId}/scenarios/${scenarioId}/items/${scenB1.id}`,
      headers: bearer(owner.accessToken),
      payload: { plannedStart: "2027-01-11" },
    });
    expect(moved.json()).toMatchObject({ plannedStart: "2027-01-11" });

    const cap = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/plans/${planId}/scenarios/${scenarioId}/capacity`,
      headers: bearer(owner.accessToken),
    });
    const capBody = cap.json() as { weeks: Array<{ weekStart: string; loadPoints: number; overCapacity: boolean }> };
    expect(capBody.weeks.find((w) => w.weekStart === "2027-01-04")).toMatchObject({ loadPoints: 5, overCapacity: false });
    expect(capBody.weeks.find((w) => w.weekStart === "2027-01-11")).toMatchObject({ loadPoints: 8 });

    // Original plan item unchanged.
    const planDetail = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/plans/${planId}`,
      headers: bearer(owner.accessToken),
    });
    const planB1 = (planDetail.json() as { items: Array<{ issueId: string; plannedStart: string }> }).items.find((i) => i.issueId === b1)!;
    expect(planB1.plannedStart).toBe("2027-01-04");

    // Auto-schedule the scenario from Feb 1: deps still respected.
    const auto = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/plans/${planId}/scenarios/${scenarioId}/auto-schedule`,
      headers: bearer(owner.accessToken),
      payload: { baseStart: "2027-02-01" },
    });
    const byIssue = new Map<string, { plannedStart: string }>(
      (auto.json() as { items: Array<{ issueId: string; plannedStart: string }> }).items.map((i) => [i.issueId, { plannedStart: i.plannedStart }]),
    );
    expect(byIssue.get(a1)!.plannedStart).toBe("2027-02-01");
    expect(byIssue.get(a2)!.plannedStart).toBe("2027-02-06");
  });

  it("removing a linked project drops its items; deleting the plan removes it", async () => {
    const planId = await makePlan();
    await seedItems(planId);
    const removed = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/plans/${planId}/projects/${projectB}`,
      headers: bearer(owner.accessToken),
    });
    expect(removed.statusCode).toBe(204);
    const detail = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/plans/${planId}`,
      headers: bearer(owner.accessToken),
    });
    const itemIssueIds = (detail.json() as { items: Array<{ issueId: string }> }).items.map((i) => i.issueId);
    expect(itemIssueIds).not.toContain(b1);
    expect(itemIssueIds).toContain(a1);

    expect((await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/plans/${planId}`,
      headers: bearer(owner.accessToken),
    })).statusCode).toBe(204);
    expect((await ctx.app.inject({
      method: "GET",
      url: `/api/v1/plans/${planId}`,
      headers: bearer(owner.accessToken),
    })).statusCode).toBe(404);
  });
});
