import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./test/globalSetup.ts"],
    // Integration files share one test Postgres/Redis: run files sequentially
    // so per-file TRUNCATE/FLUSHDB resets cannot wipe a sibling file's fixtures.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Vitest 4+ no longer drops dist/ by default; compiled output must not re-run as tests.
    exclude: ["**/node_modules/**", "**/dist/**"],
  },
});
