import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { isPlaceholderSecret, loadConfig, parseBoolEnv, parseReadyzChecks } from "../src/config.js";
import { testConfig } from "./helpers.js";

const BASE = {
  DATABASE_URL: "postgres://devpulse:a-real-long-password-123@localhost:5432/devpulse",
  REDIS_URL: "redis://localhost:6379",
  JWT_SECRET: "test-jwt-secret-at-least-32-chars!!",
  WS_INTERNAL_TOKEN: "test-ws-token-1234567890",
  WEBHOOK_INTERNAL_TOKEN: "test-webhook-token-1234567890",
};

describe("parseReadyzChecks", () => {
  it("defaults to all allowed, supports subset and none, rejects typos", () => {
    expect(parseReadyzChecks(undefined, ["postgres", "redis"])).toEqual(["postgres", "redis"]);
    expect(parseReadyzChecks("", ["postgres", "redis"])).toEqual(["postgres", "redis"]);
    expect(parseReadyzChecks("redis", ["postgres", "redis"])).toEqual(["redis"]);
    expect(parseReadyzChecks(" Postgres , redis ", ["postgres", "redis"])).toEqual(["postgres", "redis"]);
    expect(parseReadyzChecks("none", ["postgres", "redis"])).toEqual([]);
    expect(() => parseReadyzChecks("bogus", ["postgres", "redis"])).toThrow(/Invalid READYZ_CHECKS/);
  });
});

describe("parseBoolEnv / RATE_LIMIT_ENABLED", () => {
  it("defaults on, parses false variants, rejects garbage", () => {
    expect(parseBoolEnv(undefined, "RATE_LIMIT_ENABLED")).toBe(true);
    expect(parseBoolEnv("", "RATE_LIMIT_ENABLED")).toBe(true);
    expect(parseBoolEnv("false", "RATE_LIMIT_ENABLED")).toBe(false);
    expect(parseBoolEnv("0", "RATE_LIMIT_ENABLED")).toBe(false);
    expect(parseBoolEnv("OFF", "RATE_LIMIT_ENABLED")).toBe(false);
    expect(parseBoolEnv("yes", "RATE_LIMIT_ENABLED")).toBe(true);
    expect(() => parseBoolEnv("maybe", "RATE_LIMIT_ENABLED")).toThrow(/Invalid RATE_LIMIT_ENABLED/);
    expect(loadConfig({ ...BASE, RATE_LIMIT_ENABLED: "false" }).rateLimitEnabled).toBe(false);
    expect(loadConfig(BASE).rateLimitEnabled).toBe(true);
  });
});

describe("loadConfig production guards", () => {
  it("accepts strong secrets in production with https origin", () => {
    const cfg = loadConfig({
      ...BASE,
      NODE_ENV: "production",
      WEB_ORIGIN: "https://example.com",
      ADMIN_INTERNAL_TOKEN: "test-admin-token-123456789",
      READYZ_CHECKS: "redis",
    });
    expect(cfg.readyzChecks).toEqual(["redis"]);
    expect(cfg.webOrigin).toBe("https://example.com");
  });

  it("rejects placeholder secrets and http origins in production, allows them in dev", () => {
    expect(() =>
      loadConfig({ ...BASE, NODE_ENV: "production", JWT_SECRET: "change-me", WEB_ORIGIN: "https://example.com" }),
    ).toThrow(/JWT_SECRET/);
    expect(() =>
      loadConfig({ ...BASE, NODE_ENV: "production", WEB_ORIGIN: "http://localhost:3000" }),
    ).toThrow(/WEB_ORIGIN/);
    expect(() =>
      loadConfig({
        ...BASE,
        NODE_ENV: "production",
        JWT_SECRET: "change-me",
        DATABASE_URL: "postgres://devpulse:devpulse@localhost:5432/devpulse",
        WEB_ORIGIN: "https://example.com",
      }),
    ).toThrow(/JWT_SECRET|DATABASE_URL/);
    // Dev (no NODE_ENV=production) keeps working with test tokens.
    expect(loadConfig(BASE).jwtSecret).toBe(BASE.JWT_SECRET);
    expect(isPlaceholderSecret("change-me-1234567890")).toBe(true);
    expect(isPlaceholderSecret("a-very-long-random-secret-value")).toBe(false);
  });
});

describe("readyz check selection", () => {
  const appWith = (readyz: string) =>
    buildApp({
      checks: { checkPostgres: async () => false, checkRedis: async () => true },
      config: loadConfig({
        DATABASE_URL: BASE.DATABASE_URL,
        REDIS_URL: BASE.REDIS_URL,
        JWT_SECRET: BASE.JWT_SECRET,
        WS_INTERNAL_TOKEN: BASE.WS_INTERNAL_TOKEN,
        WEBHOOK_INTERNAL_TOKEN: BASE.WEBHOOK_INTERNAL_TOKEN,
        READYZ_CHECKS: readyz,
      }),
    });

  it("only gates on selected checks", async () => {
    const redisOnly = appWith("redis");
    const res = await redisOnly.inject({ method: "GET", url: "/readyz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", checks: { redis: true } });
    await redisOnly.close();

    const all = appWith("postgres,redis");
    const resAll = await all.inject({ method: "GET", url: "/readyz" });
    expect(resAll.statusCode).toBe(503);
    expect(resAll.json()).toEqual({ status: "error", checks: { postgres: false, redis: true } });
    await all.close();

    const none = appWith("none");
    const resNone = await none.inject({ method: "GET", url: "/readyz" });
    expect(resNone.statusCode).toBe(200);
    expect(resNone.json()).toEqual({ status: "ok", checks: {} });
    await none.close();
  });

  it("testConfig still loads (helpers regression)", () => {
    expect(testConfig().readyzChecks).toEqual(["postgres", "redis"]);
  });
});
