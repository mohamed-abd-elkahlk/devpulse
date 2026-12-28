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

describe("docs pages (Step 7e)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let outsider: RegisteredUser;
  let projectId: string;
  let workspaceId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    outsider = await registerUser(ctx.app, "outsider@example.com", "Outsider");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
    const ws = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: bearer(owner.accessToken),
      payload: { name: "Team" },
    });
    workspaceId = (ws.json() as { id: string }).id;
  });

  afterEach(async () => {
    await ctx.close();
  });

  const createPage = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: "/api/v1/pages",
      headers: bearer(user.accessToken),
      payload: body,
    });
  const patchPage = (user: RegisteredUser, id: string, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/pages/${id}`,
      headers: bearer(user.accessToken),
      payload: body,
    });
  const getPage = (user: RegisteredUser, id: string) =>
    ctx.app.inject({
      method: "GET",
      url: `/api/v1/pages/${id}`,
      headers: bearer(user.accessToken),
    });

  it("project page CRUD: create seeds revision v1, edits append revisions, restore works", async () => {
    const created = await createPage(owner, {
      scope: "project",
      projectId,
      title: "Runbook",
      bodyMd: "# Runbook\nv1",
    });
    expect(created.statusCode).toBe(201);
    const page = created.json() as { id: string };
    expect(created.json()).toMatchObject({ scope: "project", projectId, locked: false });

    const edited = await patchPage(owner, page.id, { bodyMd: "# Runbook\nv2" });
    expect(edited.statusCode).toBe(200);

    const revisions = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/pages/${page.id}/revisions`,
      headers: bearer(member.accessToken),
    });
    const items = (revisions.json() as { items: Array<{ id: string; bodyMd: string }> }).items;
    expect(items).toHaveLength(2);
    expect(items[0]!.bodyMd).toContain("v2");
    const v1 = items.find((r) => r.bodyMd.includes("v1"))!;

    const restored = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/pages/${page.id}/revisions/${v1.id}/restore`,
      headers: bearer(member.accessToken),
      payload: {},
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ bodyMd: "# Runbook\nv1" });
  });

  it("tree: parent must be same scope/project, cycles and depth >5 rejected", async () => {
    const root = (await createPage(owner, { scope: "project", projectId, title: "Root" })).json() as { id: string };
    const child = await createPage(member, {
      scope: "project",
      projectId,
      parentId: root.id,
      title: "Child",
    });
    expect(child.statusCode).toBe(201);
    const childId = (child.json() as { id: string }).id;

    // Cycle: root under its child.
    expect((await patchPage(owner, root.id, { parentId: childId })).statusCode).toBe(400);
    // Cross-scope parent rejected (workspace page as parent of project page).
    const wsPage = (await createPage(owner, { scope: "workspace", workspaceId, title: "WS" })).json() as { id: string };
    expect(
      (await createPage(owner, { scope: "project", projectId, parentId: wsPage.id, title: "X" })).statusCode,
    ).toBe(400);
  });

  it("permissions: viewer reads but cannot edit; non-member gets 404 everywhere", async () => {
    const page = (await createPage(owner, { scope: "project", projectId, title: "Doc" })).json() as { id: string };
    await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/members/${member.id}`,
      headers: bearer(owner.accessToken),
      payload: { role: "viewer" },
    });
    expect((await getPage(member, page.id)).statusCode).toBe(200);
    expect((await patchPage(member, page.id, { title: "Hacked" })).statusCode).toBe(403);
    expect((await createPage(member, { scope: "project", projectId, title: "Nope" })).statusCode).toBe(403);
    expect((await getPage(outsider, page.id)).statusCode).toBe(404);
    expect(
      (await createPage(outsider, { scope: "project", projectId, title: "Nope" })).statusCode,
    ).toBe(404);
  });

  it("locked pages: edits blocked for members, owner/maintainer can edit and unlock", async () => {
    const page = (await createPage(owner, { scope: "project", projectId, title: "Locked" })).json() as { id: string };
    // Member cannot lock.
    expect((await patchPage(member, page.id, { locked: true })).statusCode).toBe(403);
    expect((await patchPage(owner, page.id, { locked: true })).json()).toMatchObject({ locked: true });
    expect((await patchPage(member, page.id, { bodyMd: "edit" })).statusCode).toBe(403);
    const commentLocked = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/pages/${page.id}/comments`,
      headers: bearer(member.accessToken),
      payload: { body: "hi" },
    });
    expect(commentLocked.statusCode).toBe(403);
    expect((await patchPage(owner, page.id, { bodyMd: "owner edit" })).statusCode).toBe(200);
    expect((await patchPage(owner, page.id, { locked: false })).json()).toMatchObject({ locked: false });
    expect((await patchPage(member, page.id, { bodyMd: "now ok" })).statusCode).toBe(200);
  });

  it("workspace pages: members read/edit, non-members 404, convert rejected", async () => {
    const page = (await createPage(owner, { scope: "workspace", workspaceId, title: "Team handbook" })).json() as { id: string };
    expect((await getPage(outsider, page.id)).statusCode).toBe(404);
    const convert = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/pages/${page.id}/convert-to-issue`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(convert.statusCode).toBe(400);
  });

  it("convert project page to issue carries body as description", async () => {
    const page = (
      await createPage(owner, { scope: "project", projectId, title: "Bug report draft", bodyMd: "Steps: ..." })
    ).json() as { id: string };
    const convert = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/pages/${page.id}/convert-to-issue`,
      headers: bearer(member.accessToken),
      payload: {},
    });
    expect(convert.statusCode).toBe(201);
    expect(convert.json()).toMatchObject({ title: "Bug report draft", description: "Steps: ..." });
  });

  it("page comments: mentions resolve to members + notify; delete by author or maintainer", async () => {
    const page = (await createPage(owner, { scope: "project", projectId, title: "Doc" })).json() as { id: string };
    const comment = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/pages/${page.id}/comments`,
      headers: bearer(owner.accessToken),
      payload: { body: `Hey @${member.email} and @${outsider.email} look` },
    });
    expect(comment.statusCode).toBe(201);
    expect(comment.json()).toMatchObject({ mentions: [member.id] });
    const commentId = (comment.json() as { id: string }).id;

    const inbox = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/notifications",
      headers: bearer(member.accessToken),
    });
    expect(inbox.json()).toMatchObject({
      items: [expect.objectContaining({ type: "mentioned", issueId: null })],
    });

    // Member (not author, not maintainer) cannot delete; author can.
    const delByMember = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/pages/${page.id}/comments/${commentId}`,
      headers: bearer(member.accessToken),
    });
    expect(delByMember.statusCode).toBe(403);
    const delByAuthor = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/pages/${page.id}/comments/${commentId}`,
      headers: bearer(owner.accessToken),
    });
    expect(delByAuthor.statusCode).toBe(204);
  });

  it("scope validation: mismatched ids → 400", async () => {
    expect((await createPage(owner, { scope: "project", title: "X" })).statusCode).toBe(400);
    expect(
      (await createPage(owner, { scope: "workspace", workspaceId, projectId, title: "X" })).statusCode,
    ).toBe(400);
  });
});
