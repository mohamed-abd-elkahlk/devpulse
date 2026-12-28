import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addMember,
  bearer,
  makeProject,
  makeTestApp,
  registerUser,
  resetDb,
  TEST_TOKENS,
  type RegisteredUser,
  type TestApp,
} from "../helpers.js";

let ctx: TestApp;
let owner: RegisteredUser;
let member: RegisteredUser;
let outsider: RegisteredUser;
let projectId: string;

async function setupProject(): Promise<void> {
  owner = await registerUser(ctx.app, "edge-owner@example.com");
  member = await registerUser(ctx.app, "edge-member@example.com");
  outsider = await registerUser(ctx.app, "edge-outsider@example.com");
  projectId = (await makeProject(ctx.app, owner, { name: "Edge Project" })).id;
  await addMember(ctx.app, owner, projectId, member.email);
}

async function createIssue(
  as: RegisteredUser,
  payload: Record<string, unknown>,
): Promise<{ id: string; number: number }> {
  const res = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/issues`,
    headers: bearer(as.accessToken),
    payload,
  });
  if (res.statusCode !== 201) throw new Error(`create issue: ${res.statusCode} ${res.body}`);
  return res.json() as { id: string; number: number };
}

async function jobCount(): Promise<number> {
  const rows = await ctx.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM jobs`;
  return Number(rows[0]?.n);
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
  await setupProject();
});

describe("validation boundaries", () => {
  it("rejects over-length title/comment and unknown PATCH fields", async () => {
    const longTitle = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "x".repeat(201) },
    });
    expect(longTitle.statusCode).toBe(400);

    const issue = await createIssue(owner, { title: "Boundaries" });
    const badPatch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
      payload: { projectId: "00000000-0000-0000-0000-000000000000" },
    });
    expect(badPatch.statusCode).toBe(400);

    const longComment = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: bearer(owner.accessToken),
      payload: { body: "y".repeat(5001) },
    });
    expect(longComment.statusCode).toBe(400);

    const badEmail = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
      payload: { email: "not-an-email" },
    });
    expect(badEmail.statusCode).toBe(400);
  });

  it("rejects limit=101 and accepts limit=100", async () => {
    const bad = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?limit=101`,
      headers: bearer(owner.accessToken),
    });
    expect(bad.statusCode).toBe(400);
    const ok = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?limit=100`,
      headers: bearer(owner.accessToken),
    });
    expect(ok.statusCode).toBe(200);
  });
});

describe("github repo linking edges", () => {
  it("duplicate repo link conflicts on create and patch; clearing with null works", async () => {
    const first = await makeProject(ctx.app, owner, {
      name: "Repo One",
      githubRepoFullName: "devpulse/edge-repo",
    });
    const dupCreate = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: bearer(owner.accessToken),
      payload: { name: "Repo Two", githubRepoFullName: "devpulse/edge-repo" },
    });
    expect(dupCreate.statusCode).toBe(409);

    const dupPatch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}`,
      headers: bearer(owner.accessToken),
      payload: { githubRepoFullName: "devpulse/edge-repo" },
    });
    expect(dupPatch.statusCode).toBe(409);

    const cleared = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${first.id}`,
      headers: bearer(owner.accessToken),
      payload: { githubRepoFullName: null },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().githubRepoFullName).toBeNull();
  });
});

describe("membership edges", () => {
  it("removing a member revokes access (404 after); removing a non-member 404s", async () => {
    const removed = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/members/${member.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(removed.statusCode).toBe(204);

    const after = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}`,
      headers: bearer(member.accessToken),
    });
    expect(after.statusCode).toBe(404);

    const ghost = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/members/${outsider.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(ghost.statusCode).toBe(404);
  });

  it("owner can delete another member's comment", async () => {
    const issue = await createIssue(owner, { title: "Moderation" });
    const comment = (
      await ctx.app.inject({
        method: "POST",
        url: `/api/v1/issues/${issue.id}/comments`,
        headers: bearer(member.accessToken),
        payload: { body: "member note" },
      })
    ).json() as { id: string };
    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issue.id}/comments/${comment.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(del.statusCode).toBe(204);
  });
});

describe("notification producer edges", () => {
  it("self-assign on create and self status change enqueue nothing", async () => {
    const issue = await createIssue(owner, { title: "Mine", assigneeId: owner.id });
    expect(await jobCount()).toBe(0);
    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
      payload: { status: "done" },
    });
    expect(patch.statusCode).toBe(200);
    expect(await jobCount()).toBe(0);
  });

  it("assignee == reporter gets exactly one commented job (distinct recipients)", async () => {
    const issue = await createIssue(owner, { title: "Solo", assigneeId: owner.id });
    await ctx.prisma.$executeRaw`DELETE FROM jobs`;
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: bearer(member.accessToken),
      payload: { body: "ping" },
    });
    expect(await jobCount()).toBe(1);
  });

  it("unassigning enqueues no job; title-only edit enqueues none but publishes an event", async () => {
    const issue = await createIssue(owner, { title: "Flow", assigneeId: member.id });
    await ctx.prisma.$executeRaw`DELETE FROM jobs`;
    ctx.events.length = 0;

    const unassign = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
      payload: { assigneeId: null },
    });
    expect(unassign.statusCode).toBe(200);
    expect(await jobCount()).toBe(0);
    ctx.events.length = 0;

    const rename = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
      payload: { title: "Flow renamed" },
    });
    expect(rename.statusCode).toBe(200);
    expect(await jobCount()).toBe(0);
    const event = await ctx.waitForEvent("issue.updated");
    expect(event.payload.changes).toMatchObject({ title: ["Flow", "Flow renamed"] });
  });

  it("unassigned issue creation enqueues nothing", async () => {
    await createIssue(owner, { title: "Nobody" });
    expect(await jobCount()).toBe(0);
  });
});

describe("comments pagination", () => {
  it("pages through comments with cursor and terminates cleanly", async () => {
    const issue = await createIssue(owner, { title: "Paged" });
    for (let i = 1; i <= 3; i++) {
      await ctx.app.inject({
        method: "POST",
        url: `/api/v1/issues/${issue.id}/comments`,
        headers: bearer(owner.accessToken),
        payload: { body: `c${i}` },
      });
    }
    const page1 = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${issue.id}/comments?limit=2`,
      headers: bearer(owner.accessToken),
    });
    const body1 = page1.json() as { items: Array<{ body: string }>; nextCursor: string | null };
    expect(body1.items.map((c) => c.body)).toEqual(["c1", "c2"]);
    expect(body1.nextCursor).toBeTruthy();

    const page2 = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${issue.id}/comments?limit=2&cursor=${body1.nextCursor}`,
      headers: bearer(owner.accessToken),
    });
    const body2 = page2.json() as { items: Array<{ body: string }>; nextCursor: string | null };
    expect(body2.items.map((c) => c.body)).toEqual(["c3"]);
    expect(body2.nextCursor).toBeNull();
  });
});

describe("invitation expiry and rotation", () => {
  async function inviteNew(email: string): Promise<string> {
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/invitations`,
      headers: bearer(owner.accessToken),
      payload: { email },
    });
    const jobs = await ctx.prisma.$queryRaw<Array<{ payload: { body: string } }>>`
      SELECT payload FROM jobs WHERE type = 'send_email' ORDER BY created_at DESC LIMIT 1`;
    const match = (jobs[0]?.payload.body ?? "").match(/invite=([A-Za-z0-9_-]+)/);
    if (!match?.[1]) throw new Error("no token in invitation email");
    return match[1];
  }

  it("expired tokens reject at registration", async () => {
    const token = await inviteNew("expired@example.com");
    await ctx.prisma.invitation.updateMany({
      where: { projectId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        email: "expired@example.com",
        name: "Expired",
        password: "correct-horse-battery",
        inviteToken: token,
      },
    });
    expect(res.statusCode).toBe(401);
    expect(await ctx.prisma.user.findUnique({ where: { email: "expired@example.com" } })).toBeNull();
  });

  it("re-inviting rotates the token: old link dies, new link works", async () => {
    const first = await inviteNew("rotate@example.com");
    const second = await inviteNew("rotate@example.com");
    expect(second).not.toBe(first);

    const oldUse = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        email: "rotate@example.com",
        name: "Rotate",
        password: "correct-horse-battery",
        inviteToken: first,
      },
    });
    expect(oldUse.statusCode).toBe(401);

    const newUse = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        email: "rotate@example.com",
        name: "Rotate",
        password: "correct-horse-battery",
        inviteToken: second,
      },
    });
    expect(newUse.statusCode).toBe(201);
  });
});

describe("internal sync edges", () => {
  const SYNC = "/internal/v1/github/issues-sync";
  const headers = { "x-internal-token": TEST_TOKENS.webhookInternalToken };

  function payload(overrides: Record<string, unknown> = {}) {
    return {
      repoFullName: "devpulse/edge-sync",
      externalId: "I_edge_1",
      githubNumber: 7,
      title: "Synced",
      body: "b",
      state: "open",
      action: "opened",
      externalUrl: "https://github.com/devpulse/edge-sync/issues/7",
      senderLogin: "octocat",
      occurredAt: "2026-12-23T00:00:00Z",
      ...overrides,
    };
  }

  it("rejects malformed sync payloads with 400", async () => {
    const bad = await ctx.app.inject({
      method: "POST",
      url: SYNC,
      headers,
      payload: { repoFullName: "devpulse/edge-sync" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("edited sync with unchanged content enqueues no second notify_team; changed title does", async () => {
    await makeProject(ctx.app, owner, { githubRepoFullName: "devpulse/edge-sync" });
    const first = await ctx.app.inject({ method: "POST", url: SYNC, headers, payload: payload() });
    expect(first.statusCode).toBe(201);

    const sameEdit = await ctx.app.inject({
      method: "POST",
      url: SYNC,
      headers,
      payload: payload({ action: "edited", occurredAt: "2026-12-23T00:05:00Z" }),
    });
    expect(sameEdit.statusCode).toBe(200);
    let count = await ctx.prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM jobs WHERE type = 'notify_team'`;
    expect(Number(count[0]?.n)).toBe(1);

    const changedEdit = await ctx.app.inject({
      method: "POST",
      url: SYNC,
      headers,
      payload: payload({
        action: "edited",
        title: "Synced v2",
        occurredAt: "2026-12-23T00:10:00Z",
      }),
    });
    expect(changedEdit.statusCode).toBe(200);
    count = await ctx.prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM jobs WHERE type = 'notify_team'`;
    expect(Number(count[0]?.n)).toBe(2);
    const issue = await ctx.prisma.issue.findFirstOrThrow({
      where: { externalSource: "github", externalId: "I_edge_1" },
    });
    expect(issue.title).toBe("Synced v2");
  });
});

describe("test-event unreachable webhook", () => {
  it("returns 502 when webhook-api cannot be reached", async () => {
    const isolated = await makeTestApp({
      envOverrides: {
        WEBHOOK_API_URL: "http://127.0.0.1:1",
        GITHUB_WEBHOOK_SECRET: "test-secret-for-502",
      },
    });
    try {
      await resetDb(isolated.prisma);
      const isoOwner = await registerUser(isolated.app, "iso-owner@example.com");
      const project = await makeProject(isolated.app, isoOwner, {
        githubRepoFullName: "devpulse/iso",
      });
      const res = await isolated.app.inject({
        method: "POST",
        url: `/api/v1/projects/${project.id}/github/test-event`,
        headers: bearer(isoOwner.accessToken),
      });
      expect(res.statusCode).toBe(502);
    } finally {
      await isolated.close();
    }
  });
});
