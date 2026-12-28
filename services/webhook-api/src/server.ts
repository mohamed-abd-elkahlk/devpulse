import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createLogger } from "./lib/logger.js";
import { applyMigrations } from "./lib/store.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ service: "webhook-api", level: config.logLevel });
  const pool = new Pool({ connectionString: config.databaseUrl });
  const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");
  await applyMigrations(pool, migrationsDir);

  const app = buildApp({
    checks: {
      checkPostgres: async () => {
        await pool.query("SELECT 1");
        return true;
      },
    },
    pool,
    config,
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info("shutdown", { signal });
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    await app.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  await app.listen({ port: config.port, host: config.host });
  logger.info("listening", { port: config.port });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  createLogger({ service: "webhook-api" }).error("boot_failed", { message });
  process.exit(1);
});
