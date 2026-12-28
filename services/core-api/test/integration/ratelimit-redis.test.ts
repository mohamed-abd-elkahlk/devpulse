import { describe, expect, it } from "vitest";
import { RedisRateLimiter, type RedisIncrClient } from "../../src/lib/rateLimit.js";
import { makeTestApp, resetDb } from "../helpers.js";

/** In-memory stand-in for Redis INCR/EXPIRE, shared by two "instances". */
class FakeRedis implements RedisIncrClient {
  private readonly counts = new Map<string, number>();
  readonly expiries = new Map<string, number>();

  async incr(key: string): Promise<number> {
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next;
  }

  async expire(key: string, seconds: number): Promise<unknown> {
    this.expiries.set(key, seconds);
    return 1;
  }
}

describe("RedisRateLimiter (shared across instances)", () => {
  it("limits across two app instances sharing one limiter backend", async () => {
    const shared = new RedisRateLimiter(new FakeRedis());
    const instanceA = await makeTestApp({ rateLimitEnabled: true, rateLimiter: shared });
    const instanceB = await makeTestApp({ rateLimitEnabled: true, rateLimiter: shared });
    try {
      await resetDb(instanceA.prisma);
      for (let i = 0; i < 5; i++) {
        const res = await instanceA.app.inject({
          method: "POST",
          url: "/api/v1/auth/register",
          payload: {
            email: `shared-rl-${i}@example.com`,
            name: "RL",
            password: "correct-horse-battery",
          },
        });
        expect(res.statusCode).toBe(201);
      }
      // A per-process limiter on instance B would allow this; the shared one must not.
      const sixth = await instanceB.app.inject({
        method: "POST",
        url: "/api/v1/auth/register",
        payload: {
          email: "shared-rl-6@example.com",
          name: "RL",
          password: "correct-horse-battery",
        },
      });
      expect(sixth.statusCode).toBe(429);
      expect(sixth.json().error.code).toBe("RATE_LIMITED");
    } finally {
      await instanceA.close();
      await instanceB.close();
    }
  });

  it("falls back to per-instance in-memory limits when the backend errors (never unlimited)", async () => {
    const broken: RedisIncrClient = {
      incr: async () => {
        throw new Error("redis down");
      },
      expire: async () => 0,
    };
    const limiter = new RedisRateLimiter(broken);
    for (let i = 0; i < 5; i++) {
      await expect(limiter.check("k", 5, 60_000)).resolves.toBe(true);
    }
    await expect(limiter.check("k", 5, 60_000)).resolves.toBe(false);
  });
});
