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

describe("presence (online status)", () => {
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

  const heartbeat = (user: RegisteredUser) =>
    ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/presence",
      headers: bearer(user.accessToken),
      payload: {},
    });

  const presence = (user: RegisteredUser) =>
    ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/presence`,
      headers: bearer(user.accessToken),
    });

  it("heartbeat marks own user online; /me and members carry online + lastSeenAt", async () => {
    const res = await heartbeat(member);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ userId: member.id, online: true, status: "available" });
    expect((res.json() as { lastSeenAt: string }).lastSeenAt).toBeTruthy();

    const me = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: bearer(member.accessToken),
    });
    expect(me.json()).toMatchObject({ online: true });
    expect((me.json() as { lastSeenAt: string | null }).lastSeenAt).not.toBeNull();

    // Never-seen owner reads offline with null lastSeenAt.
    const members = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
    });
    const items = (members.json() as {
      items: Array<{ userId: string; user: { online: boolean; lastSeenAt: string | null } | null }>;
    }).items;
    expect(items.find((i) => i.userId === member.id)?.user?.online).toBe(true);
    expect(items.find((i) => i.userId === owner.id)?.user).toMatchObject({
      online: false,
      lastSeenAt: null,
    });
  });

  it("project presence lists members only; non-member gets 404, anonymous 401", async () => {
    await heartbeat(owner);
    const res = await presence(member);
    expect(res.statusCode).toBe(200);
    const items = (res.json() as {
      items: Array<{ userId: string; online: boolean; lastSeenAt: string | null }>;
    }).items;
    expect(items.map((i) => i.userId)).toEqual([owner.id, member.id]);
    expect(items.find((i) => i.userId === owner.id)?.online).toBe(true);
    expect(items.find((i) => i.userId === member.id)?.online).toBe(false);

    expect((await presence(outsider)).statusCode).toBe(404);
    const anon = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/presence`,
    });
    expect(anon.statusCode).toBe(401);
    expect((await heartbeat(outsider)).statusCode).toBe(200); // own heartbeat always allowed
  });

  it("stale lastSeenAt (outside the 90s window) reads offline", async () => {
    await heartbeat(member);
    await ctx.prisma.user.update({
      where: { id: member.id },
      data: { lastSeenAt: new Date(Date.now() - 5 * 60_000) },
    });
    const items = ((await presence(owner)).json() as {
      items: Array<{ userId: string; online: boolean }>;
    }).items;
    expect(items.find((i) => i.userId === member.id)?.online).toBe(false);
  });

  it("ws-ticket issuance touches presence", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: bearer(member.accessToken),
    });
    expect(res.statusCode).toBe(200);
    const me = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: bearer(member.accessToken),
    });
    expect(me.json()).toMatchObject({ online: true });
  });

  it("internal presence report: WS token gates connect/disconnect; wrong token 401", async () => {
    const report = (online: boolean, token: string) =>
      ctx.app.inject({
        method: "POST",
        url: "/internal/v1/presence",
        headers: { "x-internal-token": token },
        payload: { userId: member.id, online },
      });

    expect((await report(true, "wrong-token")).statusCode).toBe(401);
    expect((await report(true, TEST_TOKENS.wsInternalToken)).statusCode).toBe(200);
    expect((await presence(owner)).json()).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ userId: member.id, online: true }),
      ]),
    });

    const off = await report(false, TEST_TOKENS.wsInternalToken);
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ online: false, lastSeenAt: null });
    const items = ((await presence(owner)).json() as {
      items: Array<{ userId: string; online: boolean }>;
    }).items;
    expect(items.find((i) => i.userId === member.id)?.online).toBe(false);
  });

  it("rejects unknown heartbeat fields and does not touch manual status", async () => {
    const bad = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/presence",
      headers: bearer(member.accessToken),
      payload: { status: "busy" },
    });
    expect(bad.statusCode).toBe(400);

    await ctx.app.inject({
      method: "PATCH",
      url: "/api/v1/me/profile",
      headers: bearer(member.accessToken),
      payload: { status: "focus" },
    });
    const res = await heartbeat(member);
    expect(res.json()).toMatchObject({ online: true, status: "focus" });
  });
});
