import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RedisCache } from "../src/lib/cache.js";
import { bearer, makeTestApp, registerUser, resetDb, type TestApp } from "./helpers.js";

let ctx: TestApp;

beforeAll(async () => {
  ctx = await makeTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  await ctx.publisherClient.flushDb();
  ctx.events.length = 0;
});

describe("RedisCache fail-open", () => {
  it("never throws when Redis errors (get miss, set/del swallowed)", async () => {
    const broken = {
      get: async () => {
        throw new Error("redis down");
      },
      set: async () => {
        throw new Error("redis down");
      },
      del: async () => {
        throw new Error("redis down");
      },
    };
    const cache = new RedisCache(broken);
    await expect(cache.get("k")).resolves.toBeNull();
    await expect(cache.set("k", { a: 1 }, 60)).resolves.toBeUndefined();
    await expect(cache.del("k")).resolves.toBeUndefined();
  });
});

describe("route response caching", () => {
  it("project GET is cached and PATCH invalidates it", async () => {
    const owner = await registerUser(ctx.app, "cache-owner@example.com");
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: bearer(owner.accessToken),
      payload: { name: "Cache Project" },
    });
    expect(created.statusCode).toBe(201);
    const projectId = created.json().id as string;

    const first = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}`,
      headers: bearer(owner.accessToken),
    });
    expect(first.json().name).toBe("Cache Project");

    // Bypass the API: the cached response must still serve the old name.
    await ctx.prisma.project.update({ where: { id: projectId }, data: { name: "DB Only Name" } });
    const cached = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}`,
      headers: bearer(owner.accessToken),
    });
    expect(cached.json().name).toBe("Cache Project");

    const patched = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}`,
      headers: bearer(owner.accessToken),
      payload: { name: "Patched Name" },
    });
    expect(patched.statusCode).toBe(200);

    const after = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}`,
      headers: bearer(owner.accessToken),
    });
    expect(after.json().name).toBe("Patched Name");
  });

  it("members list is cached and member mutations invalidate it", async () => {
    const owner = await registerUser(ctx.app, "cache-owner2@example.com");
    const second = await registerUser(ctx.app, "cache-member@example.com");
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: bearer(owner.accessToken),
      payload: { name: "Members Cache Project" },
    });
    const projectId = created.json().id as string;

    const first = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
    });
    expect(first.json().items).toHaveLength(1);

    // Direct DB membership: still invisible until invalidation/TTL.
    await ctx.prisma.projectMember.create({
      data: { projectId, userId: second.id, role: "viewer" },
    });
    const cached = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
    });
    expect(cached.json().items).toHaveLength(1);

    const patched = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/members/${second.id}`,
      headers: bearer(owner.accessToken),
      payload: { role: "commenter" },
    });
    expect(patched.statusCode).toBe(200);

    const after = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
    });
    expect(after.json().items).toHaveLength(2);
    expect(after.json().items.find((m: { userId: string }) => m.userId === second.id).role).toBe("commenter");
  });

  it("reports overview is cached for 30s (TTL-only)", async () => {
    const owner = await registerUser(ctx.app, "cache-reports@example.com");
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: bearer(owner.accessToken),
      payload: { name: "Reports Cache Project" },
    });
    const projectId = created.json().id as string;

    const first = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/reports/overview`,
      headers: bearer(owner.accessToken),
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().total).toBe(0);

    await ctx.prisma.issue.create({
      data: { projectId, number: 1, title: "Direct issue", status: "open", priority: "none" },
    });
    const cached = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/reports/overview`,
      headers: bearer(owner.accessToken),
    });
    expect(cached.json().total).toBe(0);
  });
});
