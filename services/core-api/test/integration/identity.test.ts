import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bearer,
  makeTestApp,
  registerUser,
  resetDb,
  type RegisteredUser,
  type TestApp,
} from "../helpers.js";

const hash = (v: string) => createHash("sha256").update(v).digest("hex");

describe("email OTP (Step 7i)", () => {
  let ctx: TestApp;
  let user: RegisteredUser;

  beforeEach(async () => {
    ctx = await makeTestApp({ rateLimitEnabled: true });
    await resetDb(ctx.prisma);
    user = await registerUser(ctx.app, "otp@example.com", "Otp User");
  });

  afterEach(async () => {
    await ctx.close();
    vi.unstubAllGlobals();
  });

  const requestOtp = (email: string) =>
    ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/otp/request",
      headers: { origin: "http://localhost:3000" },
      payload: { email },
    });

  it("full flow: request emails a code, wrong code counts attempt, correct code logs in once", async () => {
    expect((await requestOtp("otp@example.com")).json()).toEqual({ sent: true });
    const rows = (await ctx.prisma.$queryRawUnsafe(
      "SELECT payload FROM jobs WHERE type = 'send_email' ORDER BY created_at DESC LIMIT 1",
    )) as Array<{ payload: { body: string } }>;
    expect(rows).toHaveLength(1);
    const code = rows[0]!.payload.body.match(/\b(\d{6})\b/)?.[1];
    expect(code).toBeTruthy();

    const wrong = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/otp/verify",
      payload: { email: "otp@example.com", code: code === "000000" ? "111111" : "000000" },
    });
    expect(wrong.statusCode).toBe(401);

    const good = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/otp/verify",
      payload: { email: "otp@example.com", code },
    });
    expect(good.statusCode).toBe(200);
    expect(good.json()).toMatchObject({ user: { id: user.id } });
    expect((good.json() as { accessToken: string }).accessToken).toBeTruthy();

    // Reuse of the consumed code fails.
    const reuse = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/otp/verify",
      payload: { email: "otp@example.com", code },
    });
    expect(reuse.statusCode).toBe(401);
  });

  it("unknown email gets the same uniform response and no code row", async () => {
    expect((await requestOtp("ghost@example.com")).json()).toEqual({ sent: true });
    const count = await ctx.prisma.emailOtp.count({ where: { email: "ghost@example.com" } });
    expect(count).toBe(0);
  });

  it("rate limits repeated requests (429 after 5/min)", async () => {
    let lastStatus = 0;
    for (let i = 0; i < 6; i++) {
      lastStatus = (await requestOtp("otp@example.com")).statusCode;
    }
    expect(lastStatus).toBe(429);
  });
});

describe("OAuth GitHub (Step 7i, stubbed provider)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let profile: { id: number; name: string; email: string | null };

  beforeEach(async () => {
    ctx = await makeTestApp({
      envOverrides: {
        GITHUB_OAUTH_CLIENT_ID: "gh-client",
        GITHUB_OAUTH_CLIENT_SECRET: "gh-secret",
        GOOGLE_OAUTH_CLIENT_ID: "g-client",
        GOOGLE_OAUTH_CLIENT_SECRET: "g-secret",
        CORE_PUBLIC_URL: "http://localhost:4000",
      },
    });
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    profile = { id: 777, name: "Octo Cat", email: "octo@example.com" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = String(input);
        if (url.includes("github.com/login/oauth/access_token")) {
          return new Response(JSON.stringify({ access_token: "gh-tok" }), { status: 200 });
        }
        if (url.includes("api.github.com/user/emails")) {
          return new Response(
            JSON.stringify([{ email: profile.email, primary: true, verified: true }]),
            { status: 200 },
          );
        }
        if (url.includes("api.github.com/user")) {
          return new Response(JSON.stringify({ id: profile.id, name: profile.name, email: null }), {
            status: 200,
          });
        }
        if (url.includes("oauth2.googleapis.com/token")) {
          return new Response(JSON.stringify({ access_token: "g-tok" }), { status: 200 });
        }
        if (url.includes("openidconnect.googleapis.com/v1/userinfo")) {
          return new Response(
            JSON.stringify({ sub: "g-123", email: profile.email, email_verified: true, name: profile.name }),
            { status: 200 },
          );
        }
        return new Response("unexpected fetch: " + url, { status: 500 });
      }),
    );
  });

  afterEach(async () => {
    await ctx.close();
    vi.unstubAllGlobals();
  });

  const seedState = async (provider: string, state: string, inviteToken?: string) => {
    await ctx.prisma.oAuthState.create({
      data: {
        stateHash: hash(state),
        provider,
        inviteToken: inviteToken ?? null,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      },
    });
  };

  const callback = (provider: string, state: string) =>
    ctx.app.inject({
      method: "GET",
      url: `/api/v1/auth/oauth/${provider}/callback?code=x&state=${state}`,
    });

  it("new GitHub user is created, session cookie set, state is single-use", async () => {
    await seedState("github", "state-1");
    const res = await callback("github", "state-1");
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("http://localhost:3000/");
    expect(res.headers["set-cookie"]).toContain("dp_refresh=");

    const me = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: (res.headers["set-cookie"] as string).split(";")[0]! },
    });
    // Access token comes from refresh flow in the browser; here verify the
    // OAuth-created user exists with the provider profile email/name.
    const created = await ctx.prisma.user.findUnique({ where: { email: "octo@example.com" } });
    expect(created).toMatchObject({ name: "Octo Cat" });
    expect(me.statusCode).toBe(401); // refresh cookie alone is not an access token

    const again = await callback("github", "state-1");
    expect(again.headers.location).toContain("error=oauth_failed");
    expect(me.statusCode).toBe(401);
  });

  it("existing user with matching verified email gets linked, not duplicated", async () => {
    const existing = await registerUser(ctx.app, "octo@example.com", "Pre Existing");
    await seedState("github", "state-2");
    const res = await callback("github", "state-2");
    expect(res.headers.location).toBe("http://localhost:3000/");
    const identity = await ctx.prisma.oAuthIdentity.findUnique({
      where: { provider_providerUserId: { provider: "github", providerUserId: "777" } },
    });
    expect(identity?.userId).toBe(existing.id);
    expect(await ctx.prisma.user.count({ where: { email: "octo@example.com" } })).toBe(1);
  });

  it("Google OIDC userinfo path creates the user too", async () => {
    await seedState("google", "state-g");
    const res = await callback("google", "state-g");
    expect(res.headers.location).toBe("http://localhost:3000/");
    const identity = await ctx.prisma.oAuthIdentity.findUnique({
      where: { provider_providerUserId: { provider: "google", providerUserId: "g-123" } },
    });
    expect(identity).toBeTruthy();
  });

  it("invite token carried through state joins the invited project", async () => {
    const project = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: bearer(owner.accessToken),
      payload: { name: "InviteProj" },
    });
    const projectId = (project.json() as { id: string }).id;
    profile = { id: 888, name: "New Joiner", email: "joiner@example.com" };
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/invitations`,
      headers: bearer(owner.accessToken),
      payload: { email: "joiner@example.com", role: "member" },
    });
    const rows = (await ctx.prisma.$queryRawUnsafe(
      "SELECT payload FROM jobs WHERE type = 'send_email' ORDER BY created_at DESC LIMIT 1",
    )) as Array<{ payload: { body: string } }>;
    const inviteToken = rows[0]!.payload.body.match(/invite=([A-Za-z0-9_-]+)/)?.[1];
    expect(inviteToken).toBeTruthy();

    await seedState("github", "state-invite", inviteToken);
    const res = await callback("github", "state-invite");
    expect(res.headers.location).toBe("http://localhost:3000/");
    const joined = await ctx.prisma.user.findUnique({ where: { email: "joiner@example.com" } });
    const membership = await ctx.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: joined!.id } },
    });
    expect(membership?.role).toBe("member");
  });

  it("start redirects to provider; unconfigured provider fails closed", async () => {
    const start = await ctx.app.inject({ method: "GET", url: "/api/v1/auth/oauth/github/start" });
    expect(start.statusCode).toBe(302);
    expect(start.headers.location).toContain("github.com/login/oauth/authorize");
    expect(start.headers.location).toContain("state=");
  });

  it("unconfigured provider (default app) redirects with oauth_unavailable", async () => {
    await ctx.close();
    ctx = await makeTestApp();
    const start = await ctx.app.inject({ method: "GET", url: "/api/v1/auth/oauth/github/start" });
    expect(start.headers.location).toContain("error=oauth_unavailable");
  });
});
