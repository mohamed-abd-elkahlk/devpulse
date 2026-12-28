import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

interface ActivityItem {
  id: string;
  type: string;
  actorId: string | null;
  subjectType: string | null;
  subjectId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  actor: { id: string; email: string; name: string } | null;
}

describe("project activity log (storage + logging layer)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let projectId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    projectId = (await makeProject(ctx.app, owner)).id;
  });

  afterEach(async () => {
    await ctx.close();
  });

  async function activity(user: RegisteredUser, qs = ""): Promise<{ items: ActivityItem[]; nextCursor: string | null }> {
    const res = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/activity${qs}`,
      headers: bearer(user.accessToken),
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { items: ActivityItem[]; nextCursor: string | null };
  }

  it("records project creation and member additions with the actor", async () => {
    const mate = await registerUser(ctx.app, "mate@example.com", "Mate");
    await addMember(ctx.app, owner, projectId, mate.email);

    const { items } = await activity(owner);
    const types = items.map((i) => i.type);
    expect(types).toContain("project.created");
    expect(types).toContain("member.added");
    const added = items.find((i) => i.type === "member.added");
    expect(added?.actorId).toBe(owner.id);
    expect(added?.metadata).toMatchObject({ userId: mate.id, role: "member" });
    expect(added?.actor?.email).toBe(owner.email);
  });

  it("records invitations without storing the invited email in metadata", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/invitations`,
      headers: bearer(owner.accessToken),
      payload: { email: "newbie@example.com", role: "member" },
    });
    expect(res.statusCode).toBe(201);
    const invitationId = (res.json() as { invitation: { id: string } }).invitation.id;

    const { items } = await activity(owner);
    const invite = items.find((i) => i.type === "invitation.created");
    expect(invite?.subjectType).toBe("invitation");
    expect(invite?.subjectId).toBe(invitationId);
    expect(invite?.metadata).toMatchObject({ role: "member" });
    expect(JSON.stringify(invite?.metadata)).not.toContain("newbie@example.com");
  });

  it("records the issue + comment lifecycle, and survives issue deletion", async () => {
    const create = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "Bug", description: "" },
    });
    expect(create.statusCode).toBe(201);
    const issue = create.json() as { id: string; number: number };

    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
      payload: { status: "done" },
    });
    expect(patch.statusCode).toBe(200);

    const commentRes = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: bearer(owner.accessToken),
      payload: { body: "looking into it" },
    });
    expect(commentRes.statusCode).toBe(201);
    const comment = commentRes.json() as { id: string };

    await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issue.id}/comments/${comment.id}`,
      headers: bearer(owner.accessToken),
    });
    await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
    });

    const { items } = await activity(owner);
    const byType = (t: string) => items.find((i) => i.type === t);
    expect(byType("issue.created")?.metadata).toMatchObject({ issueNumber: issue.number });
    expect(byType("issue.updated")?.metadata).toMatchObject({ changedFields: ["status"] });
    expect(byType("comment.created")?.subjectId).toBe(comment.id);
    expect(byType("comment.deleted")).toBeTruthy();
    expect(byType("issue.deleted")?.subjectId).toBe(issue.id);
  });

  it("records GitHub syncs with a null (system) actor", async () => {
    const ghProject = (
      await makeProject(ctx.app, owner, { name: "GH", githubRepoFullName: "octo/repo" })
    ).id;
    const res = await ctx.app.inject({
      method: "POST",
      url: "/internal/v1/github/issues-sync",
      headers: { "x-internal-token": TEST_TOKENS.webhookInternalToken },
      payload: {
        repoFullName: "octo/repo",
        externalId: "ext-activity-1",
        githubNumber: 7,
        title: "Synced bug",
        body: "from github",
        state: "open",
        action: "opened",
        externalUrl: "https://github.com/octo/repo/issues/7",
        senderLogin: "octo",
        occurredAt: new Date().toISOString(),
      },
    });
    expect(res.statusCode).toBe(201);

    const list = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${ghProject}/activity`,
      headers: bearer(owner.accessToken),
    });
    const body = list.json() as { items: ActivityItem[] };
    const synced = body.items.find((i) => i.type === "issue.created");
    expect(synced?.actorId).toBeNull();
    expect(synced?.metadata).toMatchObject({ issueNumber: expect.any(Number), externalSource: "github" });
  });

  it("is member-only: non-members get 404, members can read", async () => {
    const outsider = await registerUser(ctx.app, "outsider@example.com", "Out");
    const denied = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/activity`,
      headers: bearer(outsider.accessToken),
    });
    expect(denied.statusCode).toBe(404);

    const mate = await registerUser(ctx.app, "reader@example.com", "Reader");
    await addMember(ctx.app, owner, projectId, mate.email);
    const { items } = await activity(mate);
    expect(items.length).toBeGreaterThan(0);
  });

  it("paginates newest-first with cursor and terminates cleanly", async () => {
    for (const title of ["One", "Two", "Three"]) {
      await ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/issues`,
        headers: bearer(owner.accessToken),
        payload: { title, description: "" },
      });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await activity(owner, `?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(4); // project.created + 3 × issue.created
  });
});
