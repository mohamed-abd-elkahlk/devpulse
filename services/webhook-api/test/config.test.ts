import { describe, expect, it } from "vitest";
import { loadConfig, parseBoolEnv, parseReadyzChecks } from "../src/config.js";

const validEnv = {
  DATABASE_URL: "postgres://devpulse:devpulse@localhost:5432/devpulse",
  GITHUB_WEBHOOK_SECRET: "wh-secret",
  ADMIN_INTERNAL_TOKEN: "admin-token",
  WEBHOOK_INTERNAL_TOKEN: "webhook-token",
};

describe("loadConfig", () => {
  it("names every missing required variable", () => {
    expect(() => loadConfig({})).toThrowError(/GITHUB_WEBHOOK_SECRET/);
    expect(() => loadConfig({ ...validEnv, ADMIN_INTERNAL_TOKEN: " " })).toThrowError(
      /ADMIN_INTERNAL_TOKEN/,
    );
  });

  it("defaults to port 4300 on loopback", () => {
    const config = loadConfig(validEnv);
    expect(config.port).toBe(4300);
    expect(config.host).toBe("127.0.0.1");
  });

  it("parses READYZ_CHECKS (default all, none, subset, invalid)", () => {
    expect(loadConfig(validEnv).readyzChecks).toEqual(["postgres"]);
    expect(loadConfig({ ...validEnv, READYZ_CHECKS: "none" }).readyzChecks).toEqual([]);
    expect(() => loadConfig({ ...validEnv, READYZ_CHECKS: "redis" })).toThrow(/Invalid READYZ_CHECKS/);
    expect(parseReadyzChecks("postgres", ["postgres"])).toEqual(["postgres"]);
  });

  it("parses RATE_LIMIT_ENABLED (default on, false disables, garbage fails)", () => {
    expect(parseBoolEnv(undefined, "RATE_LIMIT_ENABLED")).toBe(true);
    expect(loadConfig({ ...validEnv, RATE_LIMIT_ENABLED: "false" }).rateLimitEnabled).toBe(false);
    expect(loadConfig(validEnv).rateLimitEnabled).toBe(true);
    expect(() => loadConfig({ ...validEnv, RATE_LIMIT_ENABLED: "maybe" })).toThrow(/Invalid RATE_LIMIT_ENABLED/);
  });

  it("production guards reject placeholder secrets", () => {
    const strong = {
      ...validEnv,
      NODE_ENV: "production",
      GITHUB_WEBHOOK_SECRET: "a-very-long-random-secret-value",
      ADMIN_INTERNAL_TOKEN: "another-long-random-token-value",
      WEBHOOK_INTERNAL_TOKEN: "yet-another-long-token-value",
      DATABASE_URL: "postgres://devpulse:a-real-long-password-123@localhost:5432/devpulse",
    };
    expect(loadConfig(strong).readyzChecks).toEqual(["postgres"]);
    expect(() => loadConfig({ ...strong, GITHUB_WEBHOOK_SECRET: "change-me" })).toThrow(
      /GITHUB_WEBHOOK_SECRET/,
    );
    expect(() =>
      loadConfig({
        ...strong,
        DATABASE_URL: "postgres://devpulse:devpulse@localhost:5432/devpulse",
      }),
    ).toThrow(/DATABASE_URL/);
  });
});
