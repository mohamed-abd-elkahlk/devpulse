import { createPrismaClient } from "./storage/db.js";
import { createClient } from "redis";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { RedisPublisher } from "./events/publisher.js";
import { createLogger } from "./lib/logger.js";
import { S3ObjectStorage } from "./storage/objectStorage.js";
import { RedisRateLimiter } from "./lib/rateLimit.js";
import { RedisCache } from "./lib/cache.js";
import { processAllDueRecurringRules } from "./lib/recurring.js";
import { processDueWebhookDeliveries } from "./lib/webhooks.js";
import { processDueDigests } from "./lib/digest.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ service: "core-api", level: config.logLevel });
  const prisma = createPrismaClient(config.databaseUrl);

  const redis = createClient({ url: config.redisUrl });
  redis.on("error", (err: Error) => {
    logger.error("redis_error", { message: err.message });
  });
  try {
    await redis.connect();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("redis_connect_failed", { message });
  }

  const app = buildApp({
    checks: {
      checkPostgres: async () => {
        await prisma.$queryRaw`SELECT 1`;
        return true;
      },
      checkRedis: async () => redis.isReady && (await redis.ping()) === "PONG",
    },
    prisma,
    config,
    publisher: new RedisPublisher(redis),
    cache: new RedisCache(redis),
    // MinIO/S3 attachment storage; null config = endpoints fail closed (500).
    storage: config.storage ? new S3ObjectStorage(config.storage) : undefined,
    // Shared across instances via Redis (same client as the event publisher).
    rateLimiter: new RedisRateLimiter(redis),
    rateLimitEnabled: config.rateLimitEnabled,
  });
  if (!config.rateLimitEnabled) {
    logger.warn("rate_limits_disabled", {
      message: "RATE_LIMIT_ENABLED=false — auth/inbound rate limits are OFF (load-test stacks only)",
    });
  }

  // Recurring-issue scheduler (Step 7g): in-process 60s sweep; slot
  // uniqueness in the DB makes restarts/multi-instance safe.
  const recurringTimer = setInterval(() => {
    void processAllDueRecurringRules(prisma).catch((err) => {
      logger.error("recurring_sweep_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
    });
  }, 60_000);
  recurringTimer.unref();
  const webhookTimer = setInterval(() => {
    void processDueWebhookDeliveries(prisma).catch((err) => {
      logger.error("webhook_sweep_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
    });
  }, 10_000);
  webhookTimer.unref();
  const digestTimer = setInterval(() => {
    void processDueDigests(prisma).catch((err) => {
      logger.error("digest_sweep_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
    });
  }, 15 * 60_000);
  digestTimer.unref();

  const shutdown = async (signal: string): Promise<void> => {
    clearInterval(recurringTimer);
    clearInterval(webhookTimer);
    clearInterval(digestTimer);
    logger.info("shutdown", { signal });
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    await app.close().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    await redis.close().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  await app.listen({ port: config.port, host: config.host });
  logger.info("listening", { port: config.port });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  createLogger({ service: "core-api" }).error("boot_failed", { message });
  process.exit(1);
});
