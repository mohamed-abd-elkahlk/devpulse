import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Pool } from "pg";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../..");
const coreRoot = join(repoRoot, "services/core-api");

function e2eDatabaseUrl() {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const base = process.env.DATABASE_URL;
  if (base) return base.replace(/\/[^/?]+(\?.*)?$/, "/devpulse_test$1");
  return "postgres://devpulse:change-me-dev-only@localhost:5432/devpulse_test";
}

export default async function globalSetup() {
  const databaseUrl = e2eDatabaseUrl();
  await execFileAsync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: coreRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await pool.query("DROP TABLE IF EXISTS jobs CASCADE; DROP TYPE IF EXISTS job_status CASCADE;");
    const jobsMigrations = join(repoRoot, "services/job-queue/migrations");
    for (const file of (await readdir(jobsMigrations)).filter((f) => f.endsWith(".sql")).sort()) {
      await pool.query(await readFile(join(jobsMigrations, file), "utf8"));
    }
    await pool.query("DROP TABLE IF EXISTS github_events CASCADE");
    const webhookMigrations = join(repoRoot, "services/webhook-api/db/migrations");
    for (const file of (await readdir(webhookMigrations)).filter((f) => f.endsWith(".sql")).sort()) {
      await pool.query(await readFile(join(webhookMigrations, file), "utf8"));
    }
    await pool.query(
      "TRUNCATE comments, issues, project_members, refresh_tokens, projects, users, github_events RESTART IDENTITY CASCADE",
    );
  } finally {
    await pool.end();
  }
}
