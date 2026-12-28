import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ??
  "postgres://devpulse:change-me-dev-only@localhost:5432/devpulse_test";
// argon2id hash of "admin-e2e-pass" (test-only credential, generated for this suite)
const E2E_ADMIN_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$ox9Je/bihM4vvcUVnRKGYA$DhMm8w36oa8/7IvcsVzfP6gQAe4Mw1Z8MoPakf1fLv8";

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.mjs",
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: "line",
  use: { baseURL: "http://localhost:3001" },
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
      command:
        "pnpm --filter @devpulse/webhook-api run build && node services/webhook-api/dist/server.js",
      cwd: repoRoot,
      url: "http://localhost:4300/healthz",
      reuseExistingServer: false,
      timeout: 240_000,
      env: {
        DATABASE_URL: testDatabaseUrl,
        GITHUB_WEBHOOK_SECRET: "e2e-whsec-1234567890",
        ADMIN_INTERNAL_TOKEN: "e2e-admin-token-123456",
        WEBHOOK_INTERNAL_TOKEN: "e2e-webhook-token",
        CORE_API_URL: "http://localhost:4000",
        WEBHOOK_PORT: "4300",
      },
    },
    {
      command: "cargo run --manifest-path services/job-queue/Cargo.toml",
      cwd: repoRoot,
      url: "http://localhost:4100/healthz",
      reuseExistingServer: false,
      timeout: 300_000,
      env: {
        DATABASE_URL: testDatabaseUrl,
        ADMIN_INTERNAL_TOKEN: "e2e-admin-token-123456",
        JOBQUEUE_PORT: "4100",
      },
    },
    {
      command: "pnpm --filter @devpulse/admin run build && pnpm --filter @devpulse/admin run start",
      cwd: repoRoot,
      url: "http://localhost:3001/login",
      reuseExistingServer: false,
      timeout: 300_000,
      env: {
        ADMIN_USERNAME: "admin",
        ADMIN_PASSWORD_HASH: E2E_ADMIN_HASH,
        ADMIN_SESSION_SECRET: "e2e-session-secret-at-least-32-chars!!",
        ADMIN_INTERNAL_TOKEN: "e2e-admin-token-123456",
        JOBQUEUE_URL: "http://localhost:4100",
        WEBHOOK_URL: "http://localhost:4300",
        CORE_API_URL: "http://localhost:4000",
      },
    },
  ],
});
