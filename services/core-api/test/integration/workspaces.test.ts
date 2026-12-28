import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bearer,
  makeTestApp,
  registerUser,
  resetDb,
  type RegisteredUser,
  type TestApp,
} from "../helpers.js";

describe("workspaces + per-project visibility", () => {
  let ctx: TestApp;
  let owner: RegisteredUser; // workspace owner
  let member: RegisteredUser; // plain workspace member
  let outsider: RegisteredUser;
  let workspaceId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    outsider = await registerUser(ctx.app, "outsider@example.com", "Outsider");

    const ws = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: bearer(owner.accessToken),
      payload: { name: "Core Team" },
    });
    expect(ws.statusCode).toBe(201);
    expect(ws.json()).toMatchObject({ name: "Core Team", role: "owner", memberCount: 1 });
    workspaceId = (ws.json() as { id: string }).id;
  });

  afterEach(async () => {
    await ctx.close();
  });

  const addWsMember = (actor: RegisteredUser, email: string, role?: string) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/members`,
      headers: bearer(actor.accessToken),
      payload: role ? { email, role } : { email },
    });

  const createProject = (
    actor: RegisteredUser,
    body: Record<string, unknown>,
  ) =>
    ctx.app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: bearer(actor.accessToken),
      payload: body,
    });

  const getProject = (actor: RegisteredUser, id: string) =>
    ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${id}`,
      headers: bearer(actor.accessToken),
    });

  it("workspace membership: assigned roles, grant hierarchy, non-enumeration", async () => {
    // Owner adds member with the default (assigned) role.
    const added = await addWsMember(owner, member.email);
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ userId: member.id, role: "member" });

    // Member cannot manage workspace members at all.
    expect((await addWsMember(member, outsider.email)).statusCode).toBe(403);

    // Promote member to admin; admin cannot grant owner, owner can assign.
    const promoted = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/members/${member.id}`,
      headers: bearer(owner.accessToken),
      payload: { role: "admin" },
    });
    expect(promoted.statusCode).toBe(200);
    expect((await addWsMember(member, outsider.email, "owner")).statusCode).toBe(403);
    expect((await addWsMember(member, outsider.email, "member")).statusCode).toBe(201);

    // Unknown email 404; duplicate 409; non-member actor 404 on the workspace.
    expect((await addWsMember(owner, "ghost@example.com")).statusCode).toBe(404);
    expect((await addWsMember(owner, member.email)).statusCode).toBe(409);
    const stranger = await registerUser(ctx.app, "stranger@example.com", "Stranger");
    const outsiderView = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}`,
      headers: bearer(stranger.accessToken),
    });
    expect(outsiderView.statusCode).toBe(404);

    // List shows my role + counts.
    const mine = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/workspaces",
      headers: bearer(member.accessToken),
    });
    expect(mine.json()).toMatchObject({
      items: [expect.objectContaining({ id: workspaceId, role: "admin", memberCount: 3 })],
    });
  });

  it("last workspace owner cannot be demoted or removed; owners cannot be removed", async () => {
    await addWsMember(owner, member.email);
    const demote = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/members/${owner.id}`,
      headers: bearer(owner.accessToken),
      payload: { role: "member" },
    });
    expect(demote.statusCode).toBe(409);
    const remove = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/members/${owner.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(remove.statusCode).toBe(409);
  });

  it("private project: workspace membership alone grants nothing (404 everywhere)", async () => {
    await addWsMember(owner, member.email);
    const proj = await createProject(owner, { name: "Secret", workspaceId });
    expect(proj.statusCode).toBe(201);
    const id = (proj.json() as { id: string }).id;
    expect((await getProject(member, id)).statusCode).toBe(404);

    const list = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: bearer(member.accessToken),
    });
    expect((list.json() as { items: Array<{ id: string }> }).items).toHaveLength(0);
  });

  it("workspace-visible project: baseline role flows through issues logic", async () => {
    await addWsMember(owner, member.email);
    const proj = await createProject(owner, {
      name: "Shared",
      workspaceId,
      visibility: "workspace",
      // creator-assigned default role:
      workspaceDefaultRole: "member",
    });
    expect(proj.statusCode).toBe(201);
    const id = (proj.json() as { id: string }).id;
    expect(proj.json()).toMatchObject({ visibility: "workspace", workspaceDefaultRole: "member" });

    // Baseline member can read + create issues, not patch project settings.
    expect((await getProject(member, id)).statusCode).toBe(200);
    const issue = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${id}/issues`,
      headers: bearer(member.accessToken),
      payload: { title: "From baseline" },
    });
    expect(issue.statusCode).toBe(201);
    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${id}`,
      headers: bearer(member.accessToken),
      payload: { name: "Hijack" },
    });
    expect(patch.statusCode).toBe(403);

    // Project list + workspace projects include it for the baseline member.
    const list = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: bearer(member.accessToken),
    });
    expect((list.json() as { items: Array<{ id: string }> }).items.map((p) => p.id)).toEqual([id]);
    const wsProjects = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/projects`,
      headers: bearer(member.accessToken),
    });
    expect((wsProjects.json() as { items: Array<{ id: string }> }).items.map((p) => p.id)).toEqual([id]);

    // Members list unions baseline members with source=workspace.
    const members = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${id}/members`,
      headers: bearer(owner.accessToken),
    });
    const items = (members.json() as {
      items: Array<{ userId: string; role: string; source: string }>;
    }).items;
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: owner.id, role: "owner", source: "direct" }),
        expect.objectContaining({ userId: member.id, role: "member", source: "workspace" }),
      ]),
    );
  });

  it("assigned stricter default (commenter) caps baseline; explicit role overrides", async () => {
    await addWsMember(owner, member.email);
    const proj = await createProject(owner, {
      name: "Discuss",
      workspaceId,
      visibility: "workspace",
      workspaceDefaultRole: "commenter",
    });
    const id = (proj.json() as { id: string }).id;

    // Commenter baseline: read + comment, cannot create issues.
    const create = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${id}/issues`,
      headers: bearer(member.accessToken),
      payload: { title: "Nope" },
    });
    expect(create.statusCode).toBe(403);

    // Owner grants an explicit member role: explicit wins over baseline.
    const grant = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${id}/members`,
      headers: bearer(owner.accessToken),
      payload: { email: member.email, role: "member" },
    });
    expect(grant.statusCode).toBe(201);
    const retry = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${id}/issues`,
      headers: bearer(member.accessToken),
      payload: { title: "Now explicit" },
    });
    expect(retry.statusCode).toBe(201);
  });

  it("workspace owner floor: maintainer on visible projects even with viewer default", async () => {
    // member2 owns a project in the workspace; owner(fixture) is workspace owner
    // but NOT a project member. Default role viewer; workspace-owner floor
    // (maintainer) must still let them patch project settings.
    const proj = await createProject(member, {
      name: "MemberProj",
      workspaceId,
      visibility: "workspace",
      workspaceDefaultRole: "viewer",
    });
    // member fixture is not a workspace member yet -> 404 at creation.
    expect(proj.statusCode).toBe(404);

    await addWsMember(owner, member.email);
    const created = await createProject(member, {
      name: "MemberProj",
      workspaceId,
      visibility: "workspace",
      workspaceDefaultRole: "viewer",
    });
    expect(created.statusCode).toBe(201);
    const id = (created.json() as { id: string }).id;
    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${id}`,
      headers: bearer(owner.accessToken),
      payload: { name: "Renamed by ws owner" },
    });
    expect(patch.statusCode).toBe(200);
  });

  it("visibility toggle: only project/workspace owner; non-workspace project 409", async () => {
    await addWsMember(owner, member.email);
    const proj = await createProject(owner, { name: "Toggle", workspaceId });
    const id = (proj.json() as { id: string }).id;

    // Baseline-less member gets 404 (private + no explicit role) — toggle denied.
    const asMember = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${id}`,
      headers: bearer(member.accessToken),
      payload: { visibility: "workspace" },
    });
    expect(asMember.statusCode).toBe(404);

    const asOwner = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${id}`,
      headers: bearer(owner.accessToken),
      payload: { visibility: "workspace", workspaceDefaultRole: "viewer" },
    });
    expect(asOwner.statusCode).toBe(200);
    expect(asOwner.json()).toMatchObject({ visibility: "workspace", workspaceDefaultRole: "viewer" });
    expect((await getProject(member, id)).statusCode).toBe(200);

    // Project without a workspace cannot become workspace-visible.
    const solo = await createProject(owner, { name: "Solo" });
    const soloId = (solo.json() as { id: string }).id;
    const bad = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${soloId}`,
      headers: bearer(owner.accessToken),
      payload: { visibility: "workspace" },
    });
    expect(bad.statusCode).toBe(409);

    // workspaceDefaultRole=owner is rejected by validation.
    const evil = await createProject(owner, {
      name: "Evil",
      workspaceId,
      visibility: "workspace",
      workspaceDefaultRole: "owner",
    });
    expect(evil.statusCode).toBe(400);
  });

  it("creating a project in a workspace I am not in is 404 (no enumeration)", async () => {
    const res = await createProject(outsider, { name: "Sneaky", workspaceId });
    expect(res.statusCode).toBe(404);
    const ghost = await createProject(outsider, {
      name: "Ghost",
      workspaceId: "00000000-0000-0000-0000-000000000000",
    });
    expect(ghost.statusCode).toBe(404);
  });

  it("workspace rename requires admin+; member 403", async () => {
    await addWsMember(owner, member.email);
    const asMember = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}`,
      headers: bearer(member.accessToken),
      payload: { name: "Nope" },
    });
    expect(asMember.statusCode).toBe(403);
    const asOwner = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}`,
      headers: bearer(owner.accessToken),
      payload: { name: "Core Team 2" },
    });
    expect(asOwner.statusCode).toBe(200);
    expect(asOwner.json()).toMatchObject({ name: "Core Team 2", role: "owner" });
  });
});
