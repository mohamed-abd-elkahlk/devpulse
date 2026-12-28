import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

describe("health endpoints", () => {
  it("GET /healthz is ok without touching dependencies", async () => {
    const app = buildApp({
      checks: { checkPostgres: async () => false, checkRedis: async () => false },
    });
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    await app.close();
  });

  it("GET /readyz is 200 only when every dependency is reachable", async () => {
    const app = buildApp({
      checks: { checkPostgres: async () => true, checkRedis: async () => true },
    });
    const res = await app.inject({ method: "GET", url: "/readyz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", checks: { postgres: true, redis: true } });
    await app.close();
  });

  it("GET /readyz is 503 with per-dependency checks when one is down", async () => {
    const app = buildApp({
      checks: {
        checkPostgres: async () => true,
        checkRedis: async () => {
          throw new Error("down");
        },
      },
    });
    const res = await app.inject({ method: "GET", url: "/readyz" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: "error", checks: { postgres: true, redis: false } });
    await app.close();
  });

  afterAll(() => {
    // apps are closed in each test; this guards future top-level handles
  });
});
