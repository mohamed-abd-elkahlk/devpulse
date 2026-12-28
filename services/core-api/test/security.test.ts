import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { bearer, makeTestApp, registerUser, resetDb } from "./helpers.js";

describe("API security surface", () => {
  it("sets hardening headers on responses (incl. health-only mode)", async () => {
    const app = buildApp({
      checks: { checkPostgres: async () => true, checkRedis: async () => true },
    });
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    await app.close();
  });

  it("sets Cache-Control: no-store on API responses", async () => {
    const ctx = await makeTestApp();
    try {
      const res = await ctx.app.inject({ method: "GET", url: "/api/v1/me" });
      expect(res.statusCode).toBe(401);
      expect(res.headers["cache-control"]).toBe("no-store");
    } finally {
      await ctx.close();
    }
  });

  it("malformed (non-uuid) ids are 404, not 500", async () => {
    const ctx = await makeTestApp();
    try {
      await resetDb(ctx.prisma);
      const user = await registerUser(ctx.app, "sec@example.com", "Sec");
      const res = await ctx.app.inject({
        method: "GET",
        url: "/api/v1/projects/not-a-uuid",
        headers: bearer(user.accessToken),
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await ctx.close();
    }
  });

  it("oversize JSON bodies are 400 VALIDATION_ERROR, not 500", async () => {
    const ctx = await makeTestApp();
    try {
      const res = await ctx.app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { "content-type": "application/json" },
        payload: JSON.stringify({ email: `${"a".repeat(1_100_000)}@example.com`, password: "x".repeat(20) }),
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
    } finally {
      await ctx.close();
    }
  });
});
