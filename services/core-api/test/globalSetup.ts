import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Pool } from "pg";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));

export function testDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const base = process.env.DATABASE_URL;
  if (base) return base.replace(/\/[^/?]+(\?.*)?$/, "/devpulse_test$1");
  return "postgres://devpulse:devpulse@localhost:5432/devpulse_test";
}

export default async function globalSetup(): Promise<void> {
  const databaseUrl = testDatabaseUrl();
  const serviceRoot = join(here, "..");
  await execFileAsync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: serviceRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });

  // jobs table is owned by job-queue sqlx migrations — apply them verbatim.
  const migrationsDir = join(serviceRoot, "..", "job-queue", "migrations");
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    // Re-runnable against an already-migrated test DB (raw SQL has no sqlx ledger here).
    await pool.query("DROP TABLE IF EXISTS jobs CASCADE; DROP TYPE IF EXISTS job_status CASCADE;");
    for (const file of files) {
      const sql = await readFile(join(migrationsDir, file), "utf8");
      await pool.query(sql);
    }
  } finally {
    await pool.end();
  }
}
