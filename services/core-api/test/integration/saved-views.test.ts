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

describe("saved views (Step 7a)", () => {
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

  const create = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/views`,
      headers: bearer(user.accessToken),
      payload: body,
    });

  const list = (user: RegisteredUser) =>
    ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/views`,
      headers: bearer(user.accessToken),
    });

  it("create + list own views; private views invisible to other members", async () => {
    const res = await create(owner, {
      name: "My open bugs",
      query: { status: "open", priority: "high" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      name: "My open bugs",
      shared: false,
      userId: owner.id,
      query: { status: "open", priority: "high" },
    });
    expect((await list(owner)).json()).toMatchObject({
      items: [expect.objectContaining({ name: "My open bugs" })],
    });
    expect((await list(member)).json()).toEqual({ items: [] });
  });

  it("shared views are visible to other members; unsharing hides them", async () => {
    const created = (await create(owner, { name: "Team board", shared: true })).json() as {
      id: string;
    };
    expect((await list(member)).json()).toMatchObject({
      items: [expect.objectContaining({ id: created.id, shared: true })],
    });

    const unshare = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/views/${created.id}`,
      headers: bearer(owner.accessToken),
      payload: { shared: false },
    });
    expect(unshare.statusCode).toBe(200);
    expect((await list(member)).json()).toEqual({ items: [] });
  });

  it("only the owner can patch/delete (others get 404, incl. shared-view holders)", async () => {
    const created = (await create(owner, { name: "Shared", shared: true })).json() as {
      id: string;
    };
    const patchAsMember = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/views/${created.id}`,
      headers: bearer(member.accessToken),
      payload: { name: "Hijacked" },
    });
    expect(patchAsMember.statusCode).toBe(404);
    const deleteAsMember = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/views/${created.id}`,
      headers: bearer(member.accessToken),
    });
    expect(deleteAsMember.statusCode).toBe(404);

    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/views/${created.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(del.statusCode).toBe(204);
    expect((await list(owner)).json()).toEqual({ items: [] });
  });

  it("patch updates name/query/shared for the owner", async () => {
    const created = (await create(member, { name: "Old" })).json() as { id: string };
    const patched = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/views/${created.id}`,
      headers: bearer(member.accessToken),
      payload: { name: "New", query: { assigneeId: member.id }, shared: true },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({
      name: "New",
      shared: true,
      query: { assigneeId: member.id },
    });
  });

  it("validates query schema strictly (unknown keys, bad enums, bad uuids → 400)", async () => {
    expect(
      (await create(owner, { name: "X", query: { status: "sleeping" } })).statusCode,
    ).toBe(400);
    expect(
      (await create(owner, { name: "X", query: { cursor: "abc" } })).statusCode,
    ).toBe(400);
    expect(
      (await create(owner, { name: "X", query: { labelId: "not-a-uuid" } })).statusCode,
    ).toBe(400);
    expect((await create(owner, { name: "X", bogus: true })).statusCode).toBe(400);
    expect((await create(owner, { query: {} })).statusCode).toBe(400); // name required
    expect((await create(owner, { name: "Empty ok", query: {} })).statusCode).toBe(201);
  });

  it("non-members get 404; anonymous gets 401", async () => {
    expect((await list(outsider)).statusCode).toBe(404);
    expect((await create(outsider, { name: "X" })).statusCode).toBe(404);
    const anon = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/views`,
    });
    expect(anon.statusCode).toBe(401);
  });
});
