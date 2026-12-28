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

describe("member profiles + directory workload", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let projectId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
  });

  afterEach(async () => {
    await ctx.close();
  });

  const patchProfile = (user: RegisteredUser, payload: { [key: string]: string | null }) =>
    ctx.app.inject({
      method: "PATCH",
      url: "/api/v1/me/profile",
      headers: bearer(user.accessToken),
      payload,
    });

  it("updates own profile (name/title/timezone/status) and /me reflects it", async () => {
    const res = await patchProfile(member, {
      name: "Meme Ber",
      title: "Backend Engineer",
      timezone: "Africa/Cairo",
      status: "focus",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: member.id,
      name: "Meme Ber",
      title: "Backend Engineer",
      timezone: "Africa/Cairo",
      status: "focus",
    });

    const me = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: bearer(member.accessToken),
    });
    expect(me.json()).toMatchObject({ title: "Backend Engineer", status: "focus" });
  });

  it("defaults: title null, timezone UTC, status available", async () => {
    const me = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: bearer(owner.accessToken),
    });
    expect(me.json()).toMatchObject({ title: null, timezone: "UTC", status: "available" });
  });

  it("validates timezone, status enum, strict fields; clears title with null", async () => {
    expect((await patchProfile(member, { timezone: "Mars/Olympus" })).statusCode).toBe(400);
    expect((await patchProfile(member, { status: "sleeping" })).statusCode).toBe(400);
    expect((await patchProfile(member, { email: "new@example.com" })).statusCode).toBe(400);

    await patchProfile(member, { title: "Temp" });
    const cleared = await patchProfile(member, { title: null });
    expect(cleared.statusCode).toBe(200);
    expect((cleared.json() as { title: string | null }).title).toBeNull();
  });

  it("requires auth", async () => {
    const res = await ctx.app.inject({
      method: "PATCH",
      url: "/api/v1/me/profile",
      payload: { title: "Nope" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("members directory shows profile fields + open-issue workload per member", async () => {
    await patchProfile(member, { title: "SRE", timezone: "Europe/Berlin", status: "busy" });
    const mk = (title: string, status: string, assigneeId: string) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/issues`,
        headers: bearer(owner.accessToken),
        payload: { title, description: "", status, assigneeId },
      });
    expect((await mk("Open 1", "open", member.id)).statusCode).toBe(201);
    expect((await mk("Open 2", "in_progress", member.id)).statusCode).toBe(201);
    expect((await mk("Done", "done", member.id)).statusCode).toBe(201);

    const res = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
    });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as {
      items: Array<{
        userId: string;
        openIssuesAssigned: number;
        user: { title: string | null; timezone: string; status: string } | null;
      }>;
    }).items;
    const memberRow = items.find((i) => i.userId === member.id);
    expect(memberRow?.openIssuesAssigned).toBe(2);
    expect(memberRow?.user).toMatchObject({ title: "SRE", timezone: "Europe/Berlin", status: "busy" });
    const ownerRow = items.find((i) => i.userId === owner.id);
    expect(ownerRow?.openIssuesAssigned).toBe(0);
    expect(ownerRow?.user).toMatchObject({ timezone: "UTC", status: "available" });
  });
});
