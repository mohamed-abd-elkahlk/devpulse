import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bearer, cookieFrom, makeTestApp, registerUser, resetDb, type TestApp } from "../helpers.js";

let ctx: TestApp;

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
});

describe("auth flows", () => {
  it("register → /me → login, and rejects bad credentials uniformly", async () => {
    const user = await registerUser(ctx.app, "a@example.com");
    const me = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: bearer(user.accessToken),
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ email: "a@example.com" });

    const wrongPassword = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: "a@example.com", password: "wrong-password-1" },
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongPassword.json().error.message).toBe("Invalid credentials");

    const unknownUser = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: "ghost@example.com", password: "wrong-password-1" },
    });
    expect(unknownUser.statusCode).toBe(401);
    expect(unknownUser.json().error.message).toBe("Invalid credentials");
  });

  it("validates password bounds and duplicate emails with contract errors", async () => {
    const short = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: "b@example.com", name: "B", password: "short" },
    });
    expect(short.statusCode).toBe(400);
    expect(short.json().error.code).toBe("VALIDATION_ERROR");
    expect(Array.isArray(short.json().error.details)).toBe(true);

    await registerUser(ctx.app, "b@example.com");
    const dup = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: "b@example.com", name: "B2", password: "correct-horse-battery" },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe("CONFLICT");
  });

  it("rotates refresh tokens; immediate reuse is a race, stale reuse revokes the family", async () => {
    const user = await registerUser(ctx.app, "c@example.com");
    const firstRefresh = user.refreshCookie;

    const rotated = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `dp_refresh=${firstRefresh}` },
    });
    expect(rotated.statusCode).toBe(200);
    const secondRefresh = cookieFrom(rotated);
    expect(secondRefresh).not.toBe(firstRefresh);

    // Reuse within the 10s grace: treated as a concurrent-refresh race.
    const race = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `dp_refresh=${firstRefresh}` },
    });
    expect(race.statusCode).toBe(200);

    // Theft signal: consumed long ago → family revoked, successor also dead.
    await ctx.prisma.refreshToken.updateMany({
      where: { consumedAt: { not: null } },
      data: { consumedAt: new Date(Date.now() - 11_000) },
    });
    const theft = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `dp_refresh=${firstRefresh}` },
    });
    expect(theft.statusCode).toBe(401);

    const successor = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `dp_refresh=${secondRefresh}` },
    });
    expect(successor.statusCode).toBe(401);
  });

  it("logout revokes the family", async () => {
    const user = await registerUser(ctx.app, "d@example.com");
    const out = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { cookie: `dp_refresh=${user.refreshCookie}` },
    });
    expect(out.statusCode).toBe(204);
    const reuse = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `dp_refresh=${user.refreshCookie}` },
    });
    expect(reuse.statusCode).toBe(401);
  });

  it("issues short-lived ws tickets that cannot be used as access tokens", async () => {
    const user = await registerUser(ctx.app, "e@example.com");
    const ticketRes = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: bearer(user.accessToken),
    });
    expect(ticketRes.statusCode).toBe(200);
    const { ticket } = ticketRes.json() as { ticket: string };
    const asAccess = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: bearer(ticket),
    });
    expect(asAccess.statusCode).toBe(401);
  });

  it("rejects requests without a bearer token", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/v1/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
  });
});

describe("rate limiting (enabled app)", () => {
  it("429s the 6th register from one IP within a minute", async () => {
    const limited = await makeTestApp({ rateLimitEnabled: true });
    try {
      for (let i = 0; i < 5; i++) {
        await resetDb(limited.prisma);
        const res = await limited.app.inject({
          method: "POST",
          url: "/api/v1/auth/register",
          payload: {
            email: `rl${i}@example.com`,
            name: "RL",
            password: "correct-horse-battery",
          },
        });
        expect(res.statusCode).toBe(201);
      }
      const sixth = await limited.app.inject({
        method: "POST",
        url: "/api/v1/auth/register",
        payload: { email: "rl6@example.com", name: "RL", password: "correct-horse-battery" },
      });
      expect(sixth.statusCode).toBe(429);
      expect(sixth.json().error.code).toBe("RATE_LIMITED");
    } finally {
      await limited.close();
    }
  });
});
