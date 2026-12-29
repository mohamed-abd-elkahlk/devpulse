/**
 * Redis read-through cache for hot, safely-stale read paths (project
 * detail, members list, reports overview). Fail-open by contract: any
 * Redis error or miss falls back to Postgres and never fails a request.
 * Authorization is never cached — membership checks always hit the DB;
 * only already-authorized response payloads are stored.
 */
export interface CacheRedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { EX?: number }): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export class RedisCache {
  constructor(private readonly redis: CacheRedisClient) {}

  async get<T>(key: string): Promise<T | null> {
    try {
      const raw = await this.redis.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    try {
      await this.redis.set(key, JSON.stringify(value), { EX: ttlSeconds });
    } catch {
      // fail-open: cache write failures never affect the response
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await this.redis.del(...keys);
    } catch {
      // fail-open: stale entry expires by TTL
    }
  }
}

export function cacheKey(...parts: Array<string | number>): string {
  return `cache:v1:${parts.join(":")}`;
}
