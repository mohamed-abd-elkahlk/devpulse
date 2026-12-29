import type { FastifyInstance } from "fastify";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { createClient } from "redis";

/** Structural slice of the redis clients used here (avoids generic-param mismatch). */
export interface TestRedis {
  connect(): Promise<unknown>;
  close(): Promise<void>;
  flushDb(): Promise<string>;
  subscribe(channel: string, listener: (message: string) => void): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
}
import { buildApp } from "../src/app.js";
import { loadConfig, type Config } from "../src/config.js";
import {
  RedisPublisher,
  type DomainEvent,
  type EventPublisher,
} from "../src/events/publisher.js";
import { createPrismaClient } from "../src/storage/db.js";
import { RedisCache } from "../src/lib/cache.js";
import type { RateLimiterLike } from "../src/lib/rateLimit.js";
import type { ObjectStorage } from "../src/storage/objectStorage.js";
import { testDatabaseUrl } from "./globalSetup.js";

export const TEST_TOKENS = {
  jwtSecret: "test-jwt-secret-at-least-32-chars!!",
  wsInternalToken: "test-ws-token",
  webhookInternalToken: "test-webhook-token",
  adminInternalToken: "test-admin-token",
};

export function testConfig(overrides: Record<string, string | undefined> = {}): Config {
  return loadConfig({
    // Keep injected-request Pino logs out of test output (overridable).
    LOG_LEVEL: "error",
    DATABASE_URL: testDatabaseUrl(),
    REDIS_URL: process.env.REDIS_URL ?? "redis://localhost:6379",
    JWT_SECRET: TEST_TOKENS.jwtSecret,
    WS_INTERNAL_TOKEN: TEST_TOKENS.wsInternalToken,
    WEBHOOK_INTERNAL_TOKEN: TEST_TOKENS.webhookInternalToken,
    WEB_ORIGIN: "http://localhost:3000",
    ...overrides,
  });
}

export async function resetDb(prisma: PrismaClient): Promise<void> {
  // DELETE … CASCADE instead of TRUNCATE: on this Postgres, TRUNCATE waits
  // ~0.8–4.5s per call (checkpoint/WAL window) while cascade deletes of
  // test-sized data are ~1ms. Order matters only for orphan roots without
  // FKs pointing at them (workspaces, jobs); everything else cascades.
  await prisma.$executeRawUnsafe("DELETE FROM projects CASCADE");
  await prisma.$executeRawUnsafe("DELETE FROM workspaces CASCADE");
  await prisma.$executeRawUnsafe("DELETE FROM users CASCADE");
  await prisma.$executeRawUnsafe("DELETE FROM timesheet_weeks");
  await prisma.$executeRawUnsafe("DELETE FROM worklogs");
  await prisma.$executeRawUnsafe("DELETE FROM jobs");
  // Root tables with no FK into projects/users/workspaces (platform-admin
  // identities + their audit trail are standalone by design).
  await prisma.$executeRawUnsafe("DELETE FROM admin_audit_events");
  await prisma.$executeRawUnsafe("DELETE FROM api_tokens");
  await prisma.$executeRawUnsafe("DELETE FROM platform_admins");
}

export interface TestApp {
  app: FastifyInstance;
  prisma: PrismaClient;
  publisherClient: TestRedis;
  events: DomainEvent[];
  subscriber: TestRedis;
  waitForEvent: (type: string) => Promise<DomainEvent>;
  close: () => Promise<void>;
}

export async function makeTestApp(options?: {
  publisher?: EventPublisher;
  rateLimitEnabled?: boolean;
  rateLimiter?: RateLimiterLike;
  onRoute?: (route: { method: string; url: string }) => void;
  envOverrides?: Record<string, string | undefined>;
  storage?: ObjectStorage;
}): Promise<TestApp> {
  // Explicit test datasource: PrismaClient otherwise falls back to DATABASE_URL
  // from the environment, which would point the suite at the DEV database.
  const prisma = createPrismaClient(testDatabaseUrl());
  const publisherClient = createClient({
    url: process.env.REDIS_URL ?? "redis://localhost:6379",
  });
  await publisherClient.connect();
  await publisherClient.flushDb();

  const events: DomainEvent[] = [];
  const subscriber = createClient({
    url: process.env.REDIS_URL ?? "redis://localhost:6379",
  });
  await subscriber.connect();
  await subscriber.subscribe("devpulse.events", (message: string) => {
    events.push(JSON.parse(message) as DomainEvent);
  });

  const app = buildApp({
    checks: { checkPostgres: async () => true, checkRedis: async () => true },
    prisma,
    config: testConfig(options?.envOverrides),
    publisher: options?.publisher ?? new RedisPublisher(publisherClient),
    cache: new RedisCache(publisherClient),
    rateLimitEnabled: options?.rateLimitEnabled ?? false,
    rateLimiter: options?.rateLimiter,
    onRoute: options?.onRoute,
    storage: options?.storage,
  });

  const waitForEvent = async (type: string): Promise<DomainEvent> => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const found = events.find((e) => e.type === type);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`Timed out waiting for event ${type}; got ${JSON.stringify(events)}`);
  };

  return {
    app,
    prisma,
    publisherClient: publisherClient as unknown as TestRedis,
    events,
    subscriber: subscriber as unknown as TestRedis,
    waitForEvent,
    async close() {
      await app.close();
      await prisma.$disconnect();
      await subscriber.unsubscribe("devpulse.events").catch(() => undefined);
      await subscriber.close().catch(() => undefined);
      await publisherClient.close().catch(() => undefined);
    },
  };
}

export function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const setCookie = res.headers["set-cookie"];
  const values = Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const value of values) {
    if (typeof value === "string" && value.startsWith("dp_refresh=")) {
      return value.slice("dp_refresh=".length).split(";")[0] as string;
    }
  }
  throw new Error(`No dp_refresh cookie in ${JSON.stringify(setCookie)}`);
}

export interface RegisteredUser {
  id: string;
  email: string;
  accessToken: string;
  refreshCookie: string;
}

const PASSWORD = "correct-horse-battery";

export async function registerUser(
  app: FastifyInstance,
  email: string,
  name = "Test User",
): Promise<RegisteredUser> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    payload: { email, name, password: PASSWORD },
  });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const body = res.json() as { user: { id: string; email: string }; accessToken: string };
  return {
    id: body.user.id,
    email: body.user.email,
    accessToken: body.accessToken,
    refreshCookie: cookieFrom(res),
  };
}

export const bearer = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});

export async function makeProject(
  app: FastifyInstance,
  owner: RegisteredUser,
  opts?: { name?: string; githubRepoFullName?: string | null },
): Promise<{ id: string }> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/projects",
    headers: bearer(owner.accessToken),
    payload: {
      name: opts?.name ?? "Proj",
      ...(opts?.githubRepoFullName !== undefined
        ? { githubRepoFullName: opts.githubRepoFullName }
        : {}),
    },
  });
  if (res.statusCode !== 201) throw new Error(`create project failed: ${res.statusCode} ${res.body}`);
  return res.json() as { id: string };
}

export async function addMember(
  app: FastifyInstance,
  owner: RegisteredUser,
  projectId: string,
  email: string,
): Promise<void> {
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/members`,
    headers: bearer(owner.accessToken),
    payload: { email },
  });
  if (res.statusCode !== 201) throw new Error(`add member failed: ${res.statusCode} ${res.body}`);
}
