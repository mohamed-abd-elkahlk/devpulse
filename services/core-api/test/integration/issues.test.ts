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

let ctx: TestApp;
let owner: RegisteredUser;
let member: RegisteredUser;
let outsider: RegisteredUser;
let projectId: string;

async function setupProject(): Promise<void> {
  owner = await registerUser(ctx.app, "owner@example.com");
  member = await registerUser(ctx.app, "member@example.com");
  outsider = await registerUser(ctx.app, "outsider@example.com");
  const project = await makeProject(ctx.app, owner);
  projectId = project.id;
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

describe("authorization matrix", () => {
  it("outsiders get 404 on every project-scoped route", async () => {
    const issue = await createIssue(owner, { title: "Secret plans" });
    const attempts: Array<[string, string]> = [
      ["GET", `/api/v1/projects/${projectId}`],
      ["GET", `/api/v1/projects/${projectId}/members`],
      ["GET", `/api/v1/projects/${projectId}/issues`],
      ["GET", `/api/v1/issues/${issue.id}`],
      ["GET", `/api/v1/issues/${issue.id}/comments`],
      ["PATCH", `/api/v1/projects/${projectId}`],
    ];
    for (const [method, url] of attempts) {
      const res = await ctx.app.inject({
        method: method as "GET",
        url,
        headers: bearer(outsider.accessToken),
        payload: method === "PATCH" ? { name: "x" } : undefined,
      });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
  });

  it("members cannot manage the project or its members (403, not 404)", async () => {
    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}`,
      headers: bearer(member.accessToken),
      payload: { name: "Hijacked" },
    });
    expect(patch.statusCode).toBe(403);

    const add = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(member.accessToken),
      payload: { email: outsider.email },
    });
    expect(add.statusCode).toBe(403);
  });

  it("owner manages members; duplicates conflict; removing the owner is refused", async () => {
    const dup = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
      payload: { email: member.email },
    });
    expect(dup.statusCode).toBe(409);

    const removeOwner = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/members/${owner.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(removeOwner.statusCode).toBe(409);

    const unknownUser = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
      payload: { email: "nobody@example.com" },
    });
    expect(unknownUser.statusCode).toBe(404);
  });

  it("only author or owner can delete a comment; only reporter/assignee/owner delete an issue", async () => {
    const issue = await createIssue(owner, { title: "Discuss", assigneeId: member.id });
    const commentRes = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: bearer(owner.accessToken),
      payload: { body: "owner note" },
    });
    const comment = commentRes.json() as { id: string };

    // mate is a member but neither author nor owner of THIS comment
    const memberDelete = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issue.id}/comments/${comment.id}`,
      headers: bearer(member.accessToken),
    });
    expect(memberDelete.statusCode).toBe(403);

    const authorDelete = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issue.id}/comments/${comment.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(authorDelete.statusCode).toBe(204);

    // third member (neither reporter nor assignee) cannot delete the issue
    const third = await registerUser(ctx.app, "third@example.com");
    await addMember(ctx.app, owner, projectId, third.email);
    const thirdDelete = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(third.accessToken),
    });
    expect(thirdDelete.statusCode).toBe(403);

    // assignee can
    const assigneeDelete = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(member.accessToken),
    });
    expect(assigneeDelete.statusCode).toBe(204);
  });
});

describe("issue lifecycle + jobs (producer matrix)", () => {
  it("assigning on create enqueues exactly one notify_user with the email snapshot", async () => {
    const issue = await createIssue(owner, { title: "Fix it", assigneeId: member.id });
    expect(issue.number).toBe(1);
    const jobs = await ctx.prisma.$queryRaw<
      Array<{ type: string; status: string; payload: Record<string, unknown>; dedupe_key: string }>
    >`SELECT type, status, payload, dedupe_key FROM jobs`;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.type).toBe("notify_user");
    expect(jobs[0]?.status).toBe("queued");
    expect(jobs[0]?.payload).toMatchObject({
      userId: member.id,
      to: member.email,
      kind: "assigned",
      issueId: issue.id,
      issueNumber: 1,
      issueTitle: "Fix it",
    });
    expect(jobs[0]?.dedupe_key).toContain(`notify:issue:${issue.id}:assigned:${member.id}:`);
  });

  it("self-assignment enqueues nothing", async () => {
    await createIssue(owner, { title: "Mine", assigneeId: owner.id });
    const count = await ctx.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM jobs`;
    expect(Number(count[0]?.n)).toBe(0);
  });

  it("rejects assigning to a non-member", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "Bad assignee", assigneeId: outsider.id },
    });
    expect(res.statusCode).toBe(400);
  });

  it("comments notify assignee and reporter minus the actor, once each", async () => {
    const issue = await createIssue(owner, { title: "Discuss", assigneeId: member.id });
    await ctx.prisma.$executeRaw`DELETE FROM jobs`;
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: bearer(member.accessToken),
      payload: { body: "looking into it" },
    });
    expect(res.statusCode).toBe(201);
    const jobs = await ctx.prisma.$queryRaw<Array<{ payload: Record<string, unknown> }>>`
      SELECT payload FROM jobs WHERE type = 'notify_user'`;
    expect(jobs).toHaveLength(1); // reporter (owner) only — actor excluded, no duplicates
    expect(jobs[0]?.payload).toMatchObject({ userId: owner.id, to: owner.email, kind: "commented" });
  });

  it("status changes notify the assignee; reassigning notifies the new assignee", async () => {
    const issue = await createIssue(owner, { title: "Flow", assigneeId: member.id });
    await ctx.prisma.$executeRaw`DELETE FROM jobs`;
    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
      payload: { status: "done" },
    });
    expect(patch.statusCode).toBe(200);
    let jobs = await ctx.prisma.$queryRaw<Array<{ payload: Record<string, unknown> }>>`
      SELECT payload FROM jobs`;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.payload).toMatchObject({ kind: "status_changed", userId: member.id });

    await ctx.prisma.$executeRaw`DELETE FROM jobs`;
    const third = await registerUser(ctx.app, "reassign@example.com");
    await addMember(ctx.app, owner, projectId, third.email);
    const reassign = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
      payload: { assigneeId: third.id },
    });
    expect(reassign.statusCode).toBe(200);
    jobs = await ctx.prisma.$queryRaw<Array<{ payload: Record<string, unknown> }>>`
      SELECT payload FROM jobs`;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.payload).toMatchObject({ kind: "assigned", userId: third.id, to: third.email });
  });
});

describe("pagination, filters, numbering", () => {
  it("paginates newest-first with a stable cursor and rejects bad limits/cursors", async () => {
    for (let i = 1; i <= 3; i++) await createIssue(owner, { title: `Issue ${i}` });
    const page1 = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?limit=2`,
      headers: bearer(owner.accessToken),
    });
    const body1 = page1.json() as { items: Array<{ number: number }>; nextCursor: string | null };
    expect(body1.items.map((i) => i.number)).toEqual([3, 2]);
    expect(body1.nextCursor).toBeTruthy();

    const page2 = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?limit=2&cursor=${body1.nextCursor}`,
      headers: bearer(owner.accessToken),
    });
    expect((page2.json() as { items: Array<{ number: number }> }).items.map((i) => i.number)).toEqual([1]);

    const badLimit = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?limit=0`,
      headers: bearer(owner.accessToken),
    });
    expect(badLimit.statusCode).toBe(400);
    const badCursor = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?cursor=garbage!!!`,
      headers: bearer(owner.accessToken),
    });
    expect(badCursor.statusCode).toBe(400);
  });

  it("filters by status and free text", async () => {
    await createIssue(owner, { title: "Alpha bug", status: "open" });
    await createIssue(owner, { title: "Beta feature", status: "done" });
    const byStatus = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?status=done`,
      headers: bearer(owner.accessToken),
    });
    expect((byStatus.json() as { items: unknown[] }).items).toHaveLength(1);
    const byQ = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?q=alpha`,
      headers: bearer(owner.accessToken),
    });
    expect((byQ.json() as { items: Array<{ title: string }> }).items[0]?.title).toBe("Alpha bug");
  });

  it("20 concurrent creates get unique per-project numbers 1..20", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        ctx.app.inject({
          method: "POST",
          url: `/api/v1/projects/${projectId}/issues`,
          headers: bearer(owner.accessToken),
          payload: { title: `Concurrent ${i}` },
        }),
      ),
    );
    for (const res of results) expect(res.statusCode).toBe(201);
    const numbers = results.map((r) => (r.json() as { number: number }).number).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });
});
