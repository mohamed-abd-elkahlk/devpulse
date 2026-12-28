import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addMember,
  makeProject,
  makeTestApp,
  registerUser,
  resetDb,
  TEST_TOKENS,
  type TestApp,
} from "../helpers.js";

let ctx: TestApp;
const SYNC_URL = "/internal/v1/github/issues-sync";

function syncPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    repoFullName: "devpulse/demo",
    externalId: "I_kwDOExample123",
    githubNumber: 42,
    title: "Mirrored bug",
    body: "from github",
    state: "open",
    action: "opened",
    externalUrl: "https://github.com/devpulse/demo/issues/42",
    senderLogin: "octocat",
    occurredAt: "2026-12-12T00:00:00Z",
    ...overrides,
  };
}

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
});

describe("internal membership lookup (ws-service contract)", () => {
  it("returns the role only to the WS token; other tokens fail", async () => {
    const owner = await registerUser(ctx.app, "ws-owner@example.com");
    const member = await registerUser(ctx.app, "ws-member@example.com");
    const project = await makeProject(ctx.app, owner);
    await addMember(ctx.app, owner, project.id, member.email);
    const url = `/internal/v1/projects/${project.id}/members/${member.id}`;

    const noToken = await ctx.app.inject({ method: "GET", url });
    expect(noToken.statusCode).toBe(401);

    const webhookToken = await ctx.app.inject({
      method: "GET",
      url,
      headers: { "x-internal-token": TEST_TOKENS.webhookInternalToken },
    });
    expect(webhookToken.statusCode).toBe(401);

    const ok = await ctx.app.inject({
      method: "GET",
      url,
      headers: { "x-internal-token": TEST_TOKENS.wsInternalToken },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ role: "member" });

    const outsider = await registerUser(ctx.app, "ws-outsider@example.com");
    const missing = await ctx.app.inject({
      method: "GET",
      url: `/internal/v1/projects/${project.id}/members/${outsider.id}`,
      headers: { "x-internal-token": TEST_TOKENS.wsInternalToken },
    });
    expect(missing.statusCode).toBe(404);
  });
});

describe("github issues-sync (webhook-api contract)", () => {
  it("404s with reason=unlinked when no project claims the repo", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: SYNC_URL,
      headers: { "x-internal-token": TEST_TOKENS.webhookInternalToken },
      payload: syncPayload(),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.details).toMatchObject({ reason: "unlinked" });
  });

  it("creates a mirrored issue + notify_team job once; replay is a no-op", async () => {
    const owner = await registerUser(ctx.app, "sync-owner@example.com");
    const member = await registerUser(ctx.app, "sync-member@example.com");
    const project = await makeProject(ctx.app, owner, { githubRepoFullName: "devpulse/demo" });
    await addMember(ctx.app, owner, project.id, member.email);

    const headers = { "x-internal-token": TEST_TOKENS.webhookInternalToken };
    const first = await ctx.app.inject({
      method: "POST",
      url: SYNC_URL,
      headers,
      payload: syncPayload(),
    });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ created: true });

    const issue = await ctx.prisma.issue.findFirstOrThrow({ where: { projectId: project.id } });
    expect(issue.number).toBe(1);
    expect(issue.reporterId).toBeNull();
    expect(issue.externalNumber).toBe(42);
    expect(issue.status).toBe("open");

    const jobs = await ctx.prisma.$queryRaw<
      Array<{ type: string; payload: { recipients: Array<{ email: string }>; message: string } }>
    >`SELECT type, payload FROM jobs`;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.type).toBe("notify_team");
    expect(jobs[0]?.payload.message).toContain("#42 opened");
    expect(jobs[0]?.payload.recipients.map((r) => r.email).sort()).toEqual([
      member.email,
      owner.email,
    ]);

    // Exact replay (same occurredAt): no new job, still one issue.
    const replay = await ctx.app.inject({
      method: "POST",
      url: SYNC_URL,
      headers,
      payload: syncPayload(),
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({ created: false });
    expect(await ctx.prisma.issue.count()).toBe(1);
    const jobCount = await ctx.prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM jobs`;
    expect(Number(jobCount[0]?.n)).toBe(1);

    // Closed state mirrors to done.
    const closed = await ctx.app.inject({
      method: "POST",
      url: SYNC_URL,
      headers,
      payload: syncPayload({ state: "closed", action: "closed", occurredAt: "2026-12-12T01:00:00Z" }),
    });
    expect(closed.statusCode).toBe(200);
    const updated = await ctx.prisma.issue.findFirstOrThrow({ where: { projectId: project.id } });
    expect(updated.status).toBe("done");
  });

  it("rejects sync calls without the webhook token", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: SYNC_URL,
      headers: { "x-internal-token": TEST_TOKENS.wsInternalToken },
      payload: syncPayload(),
    });
    expect(res.statusCode).toBe(401);
  });
});
