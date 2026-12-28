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
let projectId: string;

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
  owner = await registerUser(ctx.app, "invite-owner@example.com");
  projectId = (await makeProject(ctx.app, owner, { name: "Invite Project" })).id;
});

async function invite(email: string, as: RegisteredUser = owner) {
  return ctx.app.inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/invitations`,
    headers: bearer(as.accessToken),
    payload: { email },
  });
}

async function tokenFromEmailJob(): Promise<string> {
  const jobs = await ctx.prisma.$queryRaw<Array<{ payload: { body: string } }>>`
    SELECT payload FROM jobs WHERE type = 'send_email' ORDER BY created_at DESC LIMIT 1`;
  const body = jobs[0]?.payload.body ?? "";
  const match = body.match(/invite=([A-Za-z0-9_-]+)/);
  if (!match?.[1]) throw new Error(`No invite token in job body: ${body}`);
  return match[1];
}

describe("project invitations", () => {
  it("invites a new email: pending row (hash only), send_email job with link, owner-only list", async () => {
    const res = await invite("NewPerson@Example.com");
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      status: string;
      invitation: { id: string; email: string; role: string };
    };
    expect(body.status).toBe("invited");
    expect(body.invitation.email).toBe("newperson@example.com");
    expect(res.body).not.toContain("tokenHash");

    const row = await ctx.prisma.invitation.findUniqueOrThrow({
      where: { id: body.invitation.id },
    });
    expect(row.acceptedAt).toBeNull();
    const token = await tokenFromEmailJob();
    expect(row.tokenHash).not.toBe(token);
    expect(row.tokenHash).toHaveLength(64);

    const jobs = await ctx.prisma.$queryRaw<Array<{ payload: { to: string; subject: string; body: string } }>>`
      SELECT payload FROM jobs WHERE type = 'send_email'`;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.payload.to).toBe("newperson@example.com");
    expect(jobs[0]?.payload.subject).toContain("Invite Project");
    expect(jobs[0]?.payload.body).toContain(token);

    const list = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/invitations`,
      headers: bearer(owner.accessToken),
    });
    expect(list.statusCode).toBe(200);
    const items = (list.json() as { items: Array<Record<string, unknown>> }).items;
    expect(items).toHaveLength(1);
    expect(items[0]?.email).toBe("newperson@example.com");
    expect(items[0]?.tokenHash).toBeUndefined();
  });

  it("registering with the token joins the project in the same flow; token is single-use", async () => {
    await invite("joiner@example.com");
    const token = await tokenFromEmailJob();

    const joined = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        email: "joiner@example.com",
        name: "Joiner",
        password: "correct-horse-battery",
        inviteToken: token,
      },
    });
    expect(joined.statusCode).toBe(201);
    const userId = (joined.json() as { user: { id: string } }).user.id;

    const member = await ctx.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId } },
    });
    expect(member?.role).toBe("member");
    const invitation = await ctx.prisma.invitation.findFirstOrThrow({
      where: { projectId, email: "joiner@example.com" },
    });
    expect(invitation.acceptedAt).not.toBeNull();

    const reused = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        email: "someone-else@example.com",
        name: "Late",
        password: "correct-horse-battery",
        inviteToken: token,
      },
    });
    expect(reused.statusCode).toBe(401);
    expect(
      await ctx.prisma.user.findUnique({ where: { email: "someone-else@example.com" } }),
    ).toBeNull();
  });

  it("rejects a token presented for the wrong email and creates no user", async () => {
    await invite("right@example.com");
    const token = await tokenFromEmailJob();
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        email: "wrong@example.com",
        name: "Wrong",
        password: "correct-horse-battery",
        inviteToken: token,
      },
    });
    expect(res.statusCode).toBe(401);
    expect(await ctx.prisma.user.findUnique({ where: { email: "wrong@example.com" } })).toBeNull();
    const invitation = await ctx.prisma.invitation.findFirstOrThrow({ where: { projectId } });
    expect(invitation.acceptedAt).toBeNull();
  });

  it("existing DevPulse users are added immediately with no invitation row", async () => {
    const mate = await registerUser(ctx.app, "already@example.com");
    const res = await invite(mate.email);
    expect(res.statusCode).toBe(201);
    const body = res.json() as { status: string; member: { userId: string } };
    expect(body.status).toBe("member_added");
    expect(body.member.userId).toBe(mate.id);
    expect(await ctx.prisma.invitation.count({ where: { projectId } })).toBe(0);

    const again = await invite(mate.email);
    expect(again.statusCode).toBe(409);
  });

  it("only the owner can invite/list/revoke (member 403, outsider 404)", async () => {
    const mate = await registerUser(ctx.app, "member-inv@example.com");
    await addMember(ctx.app, owner, projectId, mate.email);
    const outsider = await registerUser(ctx.app, "outsider-inv@example.com");

    expect((await invite("x@example.com", mate)).statusCode).toBe(403);
    expect((await invite("x@example.com", outsider)).statusCode).toBe(404);

    const listAsMember = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/invitations`,
      headers: bearer(mate.accessToken),
    });
    expect(listAsMember.statusCode).toBe(403);
  });

  it("revoking an invitation blocks registration with its token", async () => {
    const res = await invite("revoked@example.com");
    const invitationId = (res.json() as { invitation: { id: string } }).invitation.id;
    const token = await tokenFromEmailJob();

    const revoke = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/invitations/${invitationId}`,
      headers: bearer(owner.accessToken),
    });
    expect(revoke.statusCode).toBe(204);

    const register = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        email: "revoked@example.com",
        name: "Revoked",
        password: "correct-horse-battery",
        inviteToken: token,
      },
    });
    expect(register.statusCode).toBe(401);
  });

  it("a logged-in user can accept an invitation for their own email", async () => {
    await invite("late-joiner@example.com");
    const token = await tokenFromEmailJob();
    const late = await registerUser(ctx.app, "late-joiner@example.com");

    const accept = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/invitations/accept",
      headers: bearer(late.accessToken),
      payload: { token },
    });
    expect(accept.statusCode).toBe(200);
    expect(
      await ctx.prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId, userId: late.id } },
      }),
    ).not.toBeNull();
  });
});
