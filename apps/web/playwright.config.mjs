import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ??
  "postgres://devpulse:change-me-dev-only@localhost:5432/devpulse_test";

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.mjs",
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: "line",
  use: { baseURL: "http://localhost:3000" },
  webServer: [
    {
      command:
        "pnpm --filter @devpulse/core-api run build && node services/core-api/dist/server.js",
      cwd: repoRoot,
      url: "http://localhost:4000/healthz",
      reuseExistingServer: false,
      timeout: 240_000,
      env: {
        DATABASE_URL: testDatabaseUrl,
        REDIS_URL: process.env.REDIS_URL ?? "redis://localhost:6379",
        JWT_SECRET: "e2e-jwt-secret-at-least-32-chars!!!!!",
        WS_INTERNAL_TOKEN: "e2e-ws-token-1234567890",
        WEBHOOK_INTERNAL_TOKEN: "e2e-webhook-token",
        CORE_API_PORT: "4000",
      },
    },
    {
      // Production build+start: no per-route dev compilation during the journey.
      // NEXT_PUBLIC_* is inlined at build time, so it must be in env here.
      command: "pnpm --filter @devpulse/web run build && pnpm --filter @devpulse/web run start",
      cwd: repoRoot,
      url: "http://localhost:3000",
      reuseExistingServer: false,
      timeout: 300_000,
      env: {
        NEXT_PUBLIC_API_URL: "http://localhost:4000",
        NEXT_PUBLIC_WS_URL: "ws://localhost:4200",
      },
    },
    {
      command: "cargo run --manifest-path services/ws-service/Cargo.toml",
      cwd: repoRoot,
      url: "http://localhost:4200/healthz",
      reuseExistingServer: false,
      timeout: 300_000,
      env: {
        REDIS_URL: process.env.REDIS_URL ?? "redis://localhost:6379",
        JWT_SECRET: "e2e-jwt-secret-at-least-32-chars!!!!!",
        WS_INTERNAL_TOKEN: "e2e-ws-token-1234567890",
        CORE_API_URL: "http://localhost:4000",
        WEB_ORIGIN: "http://localhost:3000",
        WS_PORT: "4200",
      },
    },
  ],
});
