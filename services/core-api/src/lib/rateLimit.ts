export interface RateLimiterLike {
  check(key: string, limit: number, windowMs: number): Promise<boolean> | boolean;
}

/**
 * Fixed-window in-memory limiter (per-process). Accurate enough for a
 * single-instance deployment; limits reset on restart and don't coordinate
 * across instances. Multi-instance deployments use RedisRateLimiter below.
 */
export class RateLimiter implements RateLimiterLike {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Returns true if allowed (and records the hit). */
  check(key: string, limit: number, windowMs: number): boolean {
    const now = this.now();
    const existing = this.windows.get(key);
    if (!existing || existing.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (existing.count >= limit) return false;
    existing.count += 1;
    return true;
  }
}

export interface RedisIncrClient {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

/**
 * Shared fixed-window limiter backed by Redis INCR+EXPIRE, so limits hold
 * across every core-api instance. On Redis errors it degrades to per-instance
 * in-memory limits (never unlimited): an outage weakens cross-instance
 * sharing, not enforcement — brute-force bounds still hold on every instance.
 */
export class RedisRateLimiter implements RateLimiterLike {
  private readonly fallback = new RateLimiter();

  constructor(private readonly client: RedisIncrClient) {}

  async check(key: string, limit: number, windowMs: number): Promise<boolean> {
    try {
      const count = await this.client.incr(key);
      if (count === 1) {
        await this.client.expire(key, Math.max(1, Math.ceil(windowMs / 1000)));
      }
      return count <= limit;
    } catch {
      return this.fallback.check(key, limit, windowMs);
    }
  }
}
