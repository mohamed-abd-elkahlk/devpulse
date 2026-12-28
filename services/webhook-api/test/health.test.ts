import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

describe("health endpoints", () => {
  it("GET /healthz is ok without touching the database", async () => {
    const app = buildApp({ checks: { checkPostgres: async () => false } });
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    await app.close();
  });

  it("GET /readyz reflects postgres reachability", async () => {
    const down = buildApp({ checks: { checkPostgres: async () => false } });
    const downRes = await down.inject({ method: "GET", url: "/readyz" });
    expect(downRes.statusCode).toBe(503);
    expect(downRes.json()).toEqual({ status: "error", checks: { postgres: false } });
    await down.close();

    const up = buildApp({ checks: { checkPostgres: async () => true } });
    const upRes = await up.inject({ method: "GET", url: "/readyz" });
    expect(upRes.statusCode).toBe(200);
    expect(upRes.json()).toEqual({ status: "ok", checks: { postgres: true } });
    await up.close();
  });
});
