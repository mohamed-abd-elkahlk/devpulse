// @vitest-environment node
import { createHmac } from "node:crypto";
import argon2 from "argon2";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as jobsGet } from "../src/app/api/admin/jobs/route.js";
import { POST as retryPost } from "../src/app/api/admin/jobs/[id]/retry/route.js";
import { GET as statsGet } from "../src/app/api/admin/stats/route.js";
import { GET as eventsGet } from "../src/app/api/admin/events/route.js";
import { GET as healthGet } from "../src/app/api/admin/health/route.js";
import { POST as logoutPost } from "../src/app/api/admin/logout/route.js";
import { POST as loginPost } from "../src/app/api/admin/login/route.js";
import { GET as adminsGet } from "../src/app/api/admin/admins/route.js";
import { signSession } from "../src/lib/server/session.js";

const BASE = "http://localhost:3001";
let upstreamCalls: Array<{ url: string; init?: RequestInit }> = [];

function stubUpstream(): void {
  upstreamCalls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      upstreamCalls.push({ url, init });
      if (url.includes("/internal/v1/platform-admins/auth/verify")) {
        return new Response(
          JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Invalid credentials" } }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/internal/v1/platform-admins/audit")) {
        return new Response(JSON.stringify({ id: "audit-1" }), { status: 201 });
      }
      if (url.endsWith("/internal/v1/platform-admins")) {
        // Zero DB admins -> env bootstrap login stays available (slice 2b).
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      const body = url.includes("/stats")
        ? { counts: { dead: 1 }, throughput: [] }
        : url.includes("/events")
          ? { items: [], nextCursor: null }
          : url.includes("/healthz") || url.includes("/readyz")
            ? { status: "ok" }
            : { items: [{ id: "job-1" }], nextCursor: null };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
}

async function login(ip = "1.1.1.1"): Promise<string> {
  const res = await loginPost(
    new Request(`${BASE}/api/admin/login`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ username: "admin", password: "admin-pass-12345" }),
    }),
  );
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  return setCookie.split(";")[0] ?? "";
}

beforeAll(async () => {
  process.env.ADMIN_USERNAME = "admin";
  process.env.ADMIN_PASSWORD_HASH = await argon2.hash("admin-pass-12345");
  process.env.ADMIN_SESSION_SECRET = "test-session-secret-at-least-32-chars!!";
  process.env.ADMIN_INTERNAL_TOKEN = "test-admin-token";
  process.env.JOBQUEUE_URL = "http://jobqueue.test";
  process.env.WEBHOOK_URL = "http://webhook.test";
  process.env.CORE_API_URL = "http://core.test";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("BFF auth boundary", () => {
  it("rejects unauthenticated jobs/stats/events/health with 401 and never calls upstream", async () => {
    stubUpstream();
    for (const handler of [jobsGet, statsGet, eventsGet, healthGet]) {
      const res = await handler(new Request(`${BASE}/api/admin/x`));
      expect(res.status).toBe(401);
    }
    expect(upstreamCalls).toHaveLength(0);
  });

  it("rejects a tampered session cookie", async () => {
    stubUpstream();
    const res = await jobsGet(
      new Request(`${BASE}/api/admin/jobs`, {
        headers: { cookie: "dp_admin=forged.token.sig" },
      }),
    );
    expect(res.status).toBe(401);
    expect(upstreamCalls).toHaveLength(0);
  });

  it("rejects a correctly-signed session token with the wrong typ header", async () => {
    stubUpstream();
    const head = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(
      JSON.stringify({
        sub: "admin",
        jti: "forged-typ",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    ).toString("base64url");
    const sig = createHmac("sha256", process.env.ADMIN_SESSION_SECRET as string)
      .update(`${head}.${body}`)
      .digest("base64url");
    const res = await jobsGet(
      new Request(`${BASE}/api/admin/jobs`, {
        headers: { cookie: `dp_admin=${head}.${body}.${sig}` },
      }),
    );
    expect(res.status).toBe(401);
    expect(upstreamCalls).toHaveLength(0);
  });

  // Argon2 verifies are CPU-heavy; under parallel CI load (pnpm -r across
  // four suites) they exceed the default 5s test timeout. Budget generously.
  it("login rejects wrong credentials and accepts the right ones (HttpOnly cookie)", { timeout: 30_000 }, async () => {
    stubUpstream();
    const wrong = await loginPost(
      new Request(`${BASE}/api/admin/login`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "2.2.2.2" },
        body: JSON.stringify({ username: "admin", password: "wrong-password" }),
      }),
    );
    expect(wrong.status).toBe(401);

    const cookie = await login("3.3.3.3");
    expect(cookie).toContain("dp_admin=");
  });

  it("rate-limits login attempts per IP", { timeout: 30_000 }, async () => {
    stubUpstream();
    for (let i = 0; i < 5; i++) {
      const res = await loginPost(
        new Request(`${BASE}/api/admin/login`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9" },
          body: JSON.stringify({ username: "admin", password: "nope-nope-nope" }),
        }),
      );
      expect(res.status).toBe(401);
    }
    const sixth = await loginPost(
      new Request(`${BASE}/api/admin/login`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9" },
        body: JSON.stringify({ username: "admin", password: "admin-pass-12345" }),
      }),
    );
    expect(sixth.status).toBe(429);
  });
});

describe("BFF proxying", () => {
  it("proxies jobs with the server-side token and no-store, never exposing it to the client", async () => {
    stubUpstream();
    const cookie = await login("4.4.4.4");
    upstreamCalls = [];
    const res = await jobsGet(
      new Request(`${BASE}/api/admin/jobs?status=dead`, { headers: { cookie } }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(upstreamCalls[0]?.url).toBe("http://jobqueue.test/jobs?status=dead");
    const headers = upstreamCalls[0]?.init?.headers as Record<string, string>;
    expect(headers["x-internal-token"]).toBe("test-admin-token");
    const text = await res.text();
    expect(text).not.toContain("test-admin-token");
  });

  it("mutations require CSRF header + same-origin, then proxy POST", async () => {
    stubUpstream();
    const cookie = await login("5.5.5.5");
    const params = Promise.resolve({ id: "job-1" });

    const noCsrf = await retryPost(
      new Request(`${BASE}/api/admin/jobs/job-1/retry`, { method: "POST", headers: { cookie } }),
      { params },
    );
    expect(noCsrf.status).toBe(403);

    upstreamCalls = [];
    const ok = await retryPost(
      new Request(`${BASE}/api/admin/jobs/job-1/retry`, {
        method: "POST",
        headers: {
          cookie,
          "x-admin-csrf": "devpulse-admin",
          origin: "http://localhost:3001",
          host: "localhost:3001",
        },
      }),
      { params },
    );
    expect(ok.status).toBe(200);
    expect(upstreamCalls[0]?.url).toBe("http://jobqueue.test/jobs/job-1/retry");
    expect(upstreamCalls[0]?.init?.method).toBe("POST");
  });

  it("login validation: missing fields are 400", async () => {
    stubUpstream();
    const res = await loginPost(
      new Request(`${BASE}/api/admin/login`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "7.7.7.7" },
        body: JSON.stringify({ username: "admin" }),
      }),
    );
    expect(res.status).toBe(400);
  });

  it("logout clears the session cookie", async () => {
    const res = await logoutPost();
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toContain("dp_admin=;");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("CSRF check rejects a cross-origin Origin even with the header", async () => {
    stubUpstream();
    const cookie = await login("8.8.8.8");
    const res = await retryPost(
      new Request(`${BASE}/api/admin/jobs/job-1/retry`, {
        method: "POST",
        headers: {
          cookie,
          "x-admin-csrf": "devpulse-admin",
          origin: "http://evil.example.com",
          host: "localhost:3001",
        },
      }),
      { params: Promise.resolve({ id: "job-1" }) },
    );
    expect(res.status).toBe(403);
  });

  it("health reports live/ready=false when an upstream is down", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );
    const cookie = await login("9.9.9.10");
    upstreamCalls = [];
    const res = await healthGet(new Request(`${BASE}/api/admin/health`, { headers: { cookie } }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      services: Array<{ name: string; live: boolean; ready: boolean }>;
    };
    expect(body.services.every((s) => !s.live && !s.ready)).toBe(true);
  });

  it("health aggregates live+ready for all three backends", async () => {
    stubUpstream();
    const cookie = await login("6.6.6.6");
    const res = await healthGet(
      new Request(`${BASE}/api/admin/health`, { headers: { cookie } }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      services: Array<{ name: string; live: boolean; ready: boolean }>;
    };
    expect(body.services.map((s) => s.name)).toEqual(["core-api", "job-queue", "webhook-api"]);
    expect(body.services.every((s) => s.live && s.ready)).toBe(true);
  });
});

describe("platform-admin roles (slice 2b)", () => {
  const SECRET = "test-session-secret-at-least-32-chars!!";
  const cookieFor = (role: "viewer" | "operator" | "platform_admin") =>
    `dp_admin=${signSession("someone", SECRET, undefined, { role, adminId: "adm-1" })}`;
  const csrfHeaders = (cookie: string) => ({
    cookie,
    "x-admin-csrf": "devpulse-admin",
    origin: "http://localhost:3001",
    host: "localhost:3001",
  });

  it("viewer can read but cannot retry (403, no upstream mutation call)", async () => {
    stubUpstream();
    const cookie = cookieFor("viewer");
    const read = await jobsGet(new Request(`${BASE}/api/admin/jobs`, { headers: { cookie } }));
    expect(read.status).toBe(200);

    upstreamCalls = [];
    const res = await retryPost(
      new Request(`${BASE}/api/admin/jobs/job-1/retry`, { method: "POST", headers: csrfHeaders(cookie) }),
      { params: Promise.resolve({ id: "job-1" }) },
    );
    expect(res.status).toBe(403);
    expect(upstreamCalls.some((c) => c.url.includes("/retry"))).toBe(false);
  });

  it("operator can retry and the action is audited to core-api", async () => {
    stubUpstream();
    const cookie = cookieFor("operator");
    upstreamCalls = [];
    const res = await retryPost(
      new Request(`${BASE}/api/admin/jobs/job-1/retry`, { method: "POST", headers: csrfHeaders(cookie) }),
      { params: Promise.resolve({ id: "job-1" }) },
    );
    expect(res.status).toBe(200);
    const audit = upstreamCalls.find((c) => c.url.includes("/platform-admins/audit"));
    expect(audit).toBeTruthy();
    const body = JSON.parse(String(audit?.init?.body)) as {
      actorAdminId: string;
      actorUsername: string;
      action: string;
      targetId: string;
    };
    expect(body).toMatchObject({
      actorAdminId: "adm-1",
      actorUsername: "someone",
      action: "job.retry",
      targetId: "job-1",
    });
  });

  it("admins list requires platform_admin", async () => {
    stubUpstream();
    const op = await adminsGet(
      new Request(`${BASE}/api/admin/admins`, { headers: { cookie: cookieFor("operator") } }),
    );
    expect(op.status).toBe(403);
    const root = await adminsGet(
      new Request(`${BASE}/api/admin/admins`, { headers: { cookie: cookieFor("platform_admin") } }),
    );
    expect(root.status).toBe(200);
  });

  it("DB-backed login (core verify 200) issues a role-bearing session", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/auth/verify")) {
          return new Response(
            JSON.stringify({ admin: { id: "adm-9", username: "olga", role: "operator" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }),
    );
    const res = await loginPost(
      new Request(`${BASE}/api/admin/login`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.9" },
        body: JSON.stringify({ username: "olga", password: "whatever-12345" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ user: "olga", role: "operator" });
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    upstreamCalls = [];
    stubUpstream();
    const retry = await retryPost(
      new Request(`${BASE}/api/admin/jobs/job-1/retry`, { method: "POST", headers: csrfHeaders(cookie) }),
      { params: Promise.resolve({ id: "job-1" }) },
    );
    expect(retry.status).toBe(200);
  });
});
