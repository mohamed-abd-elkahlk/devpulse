import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bearer,
  makeProject,
  makeTestApp,
  registerUser,
  resetDb,
  type RegisteredUser,
  type TestApp,
} from "../helpers.js";

type Role = "owner" | "maintainer" | "member" | "commenter" | "viewer";

describe("project RBAC (roles + permission matrix)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let maintainer: RegisteredUser;
  let member: RegisteredUser;
  let commenter: RegisteredUser;
  let viewer: RegisteredUser;
  let projectId: string;
  let issueId: string;

  async function addWithRole(user: RegisteredUser, role: Role): Promise<void> {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
      payload: { email: user.email, role },
    });
    expect(res.statusCode).toBe(201);
  }

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    projectId = (await makeProject(ctx.app, owner)).id;
    maintainer = await registerUser(ctx.app, "maint@example.com", "Maint");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    commenter = await registerUser(ctx.app, "commenter@example.com", "Commenter");
    viewer = await registerUser(ctx.app, "viewer@example.com", "Viewer");
    await addWithRole(maintainer, "maintainer");
    await addWithRole(member, "member");
    await addWithRole(commenter, "commenter");
    await addWithRole(viewer, "viewer");
    const created = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(member.accessToken),
      payload: { title: "Reported by member", description: "" },
    });
    expect(created.statusCode).toBe(201);
    issueId = (created.json() as { id: string }).id;
  });

  afterEach(async () => {
    await ctx.close();
  });

  const as = (user: RegisteredUser) => bearer(user.accessToken);
  const get = (user: RegisteredUser, url: string) =>
    ctx.app.inject({ method: "GET", url, headers: as(user) });

  it("viewer is read-only: reads pass, every write is 403", async () => {
    expect((await get(viewer, `/api/v1/projects/${projectId}`)).statusCode).toBe(200);
    expect((await get(viewer, `/api/v1/projects/${projectId}/issues`)).statusCode).toBe(200);
    expect((await get(viewer, `/api/v1/issues/${issueId}/comments`)).statusCode).toBe(200);
    expect((await get(viewer, `/api/v1/projects/${projectId}/activity`)).statusCode).toBe(200);

    const postIssue = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: as(viewer),
      payload: { title: "Nope", description: "" },
    });
    expect(postIssue.statusCode).toBe(403);

    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issueId}`,
      headers: as(viewer),
      payload: { status: "done" },
    });
    expect(patch.statusCode).toBe(403);

    const comment = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issueId}/comments`,
      headers: as(viewer),
      payload: { body: "viewer cannot comment" },
    });
    expect(comment.statusCode).toBe(403);
  });

  it("commenter can comment (and delete own comment) but cannot touch issues", async () => {
    const comment = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issueId}/comments`,
      headers: as(commenter),
      payload: { body: "my two cents" },
    });
    expect(comment.statusCode).toBe(201);
    const commentId = (comment.json() as { id: string }).id;

    const postIssue = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: as(commenter),
      payload: { title: "Nope", description: "" },
    });
    expect(postIssue.statusCode).toBe(403);

    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issueId}`,
      headers: as(commenter),
      payload: { title: "Hijack" },
    });
    expect(patch.statusCode).toBe(403);

    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issueId}/comments/${commentId}`,
      headers: as(commenter),
    });
    expect(del.statusCode).toBe(204);
  });

  it("maintainer manages settings/invitations but cannot delete the project", async () => {
    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}`,
      headers: as(maintainer),
      payload: { name: "Renamed by maintainer" },
    });
    expect(patch.statusCode).toBe(200);

    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}`,
      headers: as(maintainer),
    });
    expect(del.statusCode).toBe(403);

    expect((await get(maintainer, `/api/v1/projects/${projectId}/invitations`)).statusCode).toBe(200);

    const memberPatch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}`,
      headers: as(member),
      payload: { name: "Member rename" },
    });
    expect(memberPatch.statusCode).toBe(403);
  });

  it("grant hierarchy: nobody grants a role at/above their own (owner excepted)", async () => {
    const invite = (role: string, email: string) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/invitations`,
        headers: as(maintainer),
        payload: { email, role },
      });
    expect((await invite("owner", "evil@example.com")).statusCode).toBe(403);
    expect((await invite("maintainer", "peer@example.com")).statusCode).toBe(403);
    expect((await invite("viewer", "look@example.com")).statusCode).toBe(201);

    const extra = await registerUser(ctx.app, "extra@example.com", "Extra");
    const add = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: as(maintainer),
      payload: { email: extra.email, role: "member" },
    });
    expect(add.statusCode).toBe(201);
  });

  it("role changes: owner promotes/demotes, maintainer only below their rank, last owner protected", async () => {
    const change = (actor: RegisteredUser, userId: string, role: string) =>
      ctx.app.inject({
        method: "PATCH",
        url: `/api/v1/projects/${projectId}/members/${userId}`,
        headers: as(actor),
        payload: { role },
      });

    // Maintainer cannot promote anyone to their own rank or above.
    expect((await change(maintainer, viewer.id, "member")).statusCode).toBe(200); // viewer -> member is below maintainer: allowed
    expect((await change(maintainer, member.id, "maintainer")).statusCode).toBe(403);

    // Owner promotes member -> maintainer; activity log records it.
    const promoted = await change(owner, member.id, "maintainer");
    expect(promoted.statusCode).toBe(200);
    expect((promoted.json() as { role: string }).role).toBe("maintainer");

    const act = await get(owner, `/api/v1/projects/${projectId}/activity?limit=100`);
    const items = (act.json() as { items: Array<{ type: string; metadata: Record<string, unknown> }> }).items;
    const roleChange = items.find((i) => i.type === "member.role_changed");
    expect(roleChange?.metadata).toMatchObject({ userId: member.id, fromRole: "member", toRole: "maintainer" });

    // The sole owner cannot demote themselves (last-owner protection).
    expect((await change(owner, owner.id, "member")).statusCode).toBe(409);
  });

  it("assignees must hold an issue-working role (member+)", async () => {
    const create = (assigneeId: string) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/issues`,
        headers: as(owner),
        payload: { title: "Assigned?", description: "", assigneeId },
      });
    expect((await create(viewer.id)).statusCode).toBe(400);
    expect((await create(commenter.id)).statusCode).toBe(400);
    expect((await create(maintainer.id)).statusCode).toBe(201);
  });

  it("issue deletion: reporter/assignee/owner/maintainer only", async () => {
    // A second plain member is neither reporter nor assignee.
    const other = await registerUser(ctx.app, "other@example.com", "Other");
    await addWithRole(other, "member");
    const denied = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issueId}`,
      headers: as(other),
    });
    expect(denied.statusCode).toBe(403);

    const byMaintainer = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issueId}`,
      headers: as(maintainer),
    });
    expect(byMaintainer.statusCode).toBe(204);
  });

  it("non-members still get 404 on role-gated routes", async () => {
    const outsider = await registerUser(ctx.app, "outsider@example.com", "Out");
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}`,
      headers: as(outsider),
      payload: { name: "Nope" },
    });
    expect(res.statusCode).toBe(404);
  });
});
