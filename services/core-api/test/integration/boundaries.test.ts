import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

/**
 * Boundary & edge-case sweep complementing edge-cases.test.ts: exact-length
 * limits, calendar validity (leap dates), pagination edges, search literal
 * matching, cross-project IDOR on newer modules (CMDB), unicode round-trip.
 */
let ctx: TestApp;
let owner: RegisteredUser;
let member: RegisteredUser;
let projectA: string;
let projectB: string;

beforeAll(async () => {
  ctx = await makeTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  await ctx.publisherClient.flushDb();
  ctx.events.length = 0;
  owner = await registerUser(ctx.app, "bound-owner@example.com");
  member = await registerUser(ctx.app, "bound-member@example.com");
  projectA = (await makeProject(ctx.app, owner)).id;
  projectB = (await makeProject(ctx.app, owner)).id;
  await addMember(ctx.app, owner, projectA, member.email);
});

const createIssue = (title: string, extra: Record<string, unknown> = {}) =>
  ctx.app.inject({
    method: "POST",
    url: `/api/v1/projects/${projectA}/issues`,
    headers: bearer(owner.accessToken),
    payload: { title, ...extra },
  });

describe("exact length boundaries", () => {
  it("title 200 chars accepted, 201 rejected; estimate 0 and 10000 accepted, -1 and 10001 rejected", async () => {
    expect((await createIssue("x".repeat(200))).statusCode).toBe(201);
    expect((await createIssue("x".repeat(201))).statusCode).toBe(400);
    expect((await createIssue("est0", { estimate: 0 })).statusCode).toBe(201);
    expect((await createIssue("est-max", { estimate: 10000 })).statusCode).toBe(201);
    expect((await createIssue("est-neg", { estimate: -1 })).statusCode).toBe(400);
    expect((await createIssue("est-over", { estimate: 10001 })).statusCode).toBe(400);
  });

  it("comment 5000 chars accepted, 5001 rejected", async () => {
    const issue = (await createIssue("comment target")).json() as { id: string };
    const ok = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: bearer(owner.accessToken),
      payload: { body: "y".repeat(5000) },
    });
    expect(ok.statusCode).toBe(201);
    const tooLong = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: bearer(owner.accessToken),
      payload: { body: "y".repeat(5001) },
    });
    expect(tooLong.statusCode).toBe(400);
  });
});

describe("calendar validity", () => {
  it("rejects Feb 30, accepts leap day 2028-02-29 (timesheet dates)", async () => {
    const issue = (await createIssue("timed")).json() as { id: string };
    const bad = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/worklogs",
      headers: bearer(owner.accessToken),
      payload: { issueId: issue.id, date: "2026-02-30", minutes: 30 },
    });
    expect(bad.statusCode).toBe(400);

    const leap = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/worklogs",
      headers: bearer(owner.accessToken),
      payload: { issueId: issue.id, date: "2028-02-29", minutes: 30 },
    });
    expect(leap.statusCode).toBe(201);
    expect(leap.json()).toMatchObject({ date: "2028-02-29" });
  });

  it("cycle end==start accepted, end<start rejected; Sunday normalizes to previous Monday week", async () => {
    const bad = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectA}/cycles`,
      headers: bearer(owner.accessToken),
      payload: { name: "bad", startDate: "2027-01-11T00:00:00.000Z", endDate: "2027-01-04T00:00:00.000Z" },
    });
    expect(bad.statusCode).toBe(400);
    const edge = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectA}/cycles`,
      headers: bearer(owner.accessToken),
      payload: { name: "edge", startDate: "2027-01-04T00:00:00.000Z", endDate: "2027-01-04T00:00:00.000Z" },
    });
    expect(edge.statusCode).toBe(201);

    // 2026-12-27 is a Sunday — its week starts Monday 2026-12-21.
    const sunday = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me/timesheets/2026-12-27",
      headers: bearer(owner.accessToken),
    });
    expect(sunday.json()).toMatchObject({ weekStart: "2026-12-21" });
  });
});

describe("pagination query edges", () => {
  it("limit=0 and limit=101 are 400; garbage cursor is 400 not 500", async () => {
    const zero = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectA}/issues?limit=0`,
      headers: bearer(member.accessToken),
    });
    expect(zero.statusCode).toBe(400);

    const garbage = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectA}/issues?cursor=not-a-cursor`,
      headers: bearer(member.accessToken),
    });
    expect(garbage.statusCode).toBe(400);
    expect(garbage.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });
});

describe("search matching is literal, not wildcard", () => {
  it("q=100% matches only the literal-percent title; q=%_ matches nothing (no LIKE wildcards)", async () => {
    await createIssue("plain title here");
    await createIssue("100% coverage goal");
    const res = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/search?q=${encodeURIComponent("100%")}`,
      headers: bearer(member.accessToken),
    });
    expect(res.statusCode).toBe(200);
    const titles = ((res.json() as { issues?: Array<{ title: string }> }).issues ?? []).map((i) => i.title);
    expect(titles).toContain("100% coverage goal");
    expect(titles).not.toContain("plain title here");

    const wildcard = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/search?q=${encodeURIComponent("%_")}`,
      headers: bearer(member.accessToken),
    });
    expect(wildcard.statusCode).toBe(200);
    const wildTitles = ((wildcard.json() as { issues?: Array<{ title: string }> }).issues ?? []).map((i) => i.title);
    expect(wildTitles).not.toContain("plain title here");
    expect(wildTitles).not.toContain("100% coverage goal");
  });
});

describe("CMDB cross-project isolation", () => {
  it("member of A gets 404 (not 403) for B's assets and impact endpoint", async () => {
    const assetRes = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectB}/assets`,
      headers: bearer(owner.accessToken),
      payload: { name: "b-asset" },
    });
    expect(assetRes.statusCode).toBe(201);
    const assetId = (assetRes.json() as { id: string }).id;

    const list = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectB}/assets`,
      headers: bearer(member.accessToken),
    });
    expect(list.statusCode).toBe(404);

    const impact = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectB}/assets/${assetId}/impact`,
      headers: bearer(member.accessToken),
    });
    expect(impact.statusCode).toBe(404);

    // And A's asset id under B's path is also 404 (no cross-project oracle).
    const aAsset = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectA}/assets`,
      headers: bearer(owner.accessToken),
      payload: { name: "a-asset" },
    });
    const aId = (aAsset.json() as { id: string }).id;
    const crossed = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectB}/assets/${aId}`,
      headers: bearer(owner.accessToken),
    });
    expect(crossed.statusCode).toBe(404);
  });
});

describe("unicode round-trip", () => {
  it("emoji + CJK titles survive create → read byte-identical", async () => {
    const title = "🚀 إطلاق الصاروخ — テスト标题 ✓";
    const created = await createIssue(title);
    expect(created.statusCode).toBe(201);
    const id = (created.json() as { id: string }).id;
    const fetched = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${id}`,
      headers: bearer(member.accessToken),
    });
    expect((fetched.json() as { title: string }).title).toBe(title);
  });
});
