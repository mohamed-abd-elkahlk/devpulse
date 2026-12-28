import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __getAccessToken,
  __resetAuthState,
  __setAccessToken,
  api,
  apiRequest,
  refreshSession,
} from "../src/lib/api.js";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  __resetAuthState();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("single-flight refresh", () => {
  it("concurrent 401s trigger exactly one refresh, then retry each request once", async () => {
    __setAccessToken("stale-token");
    let refreshCalls = 0;
    const seenAuth: Array<string | undefined> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        if (url.endsWith("/auth/refresh")) {
          refreshCalls += 1;
          return jsonResponse(200, {
            user: { id: "u1", email: "a@example.com", name: "A" },
            accessToken: "fresh-token",
          });
        }
        seenAuth.push(headers.get("authorization") ?? undefined);
        if (headers.get("authorization") === "Bearer stale-token") {
          return jsonResponse(401, { error: { code: "UNAUTHORIZED", message: "expired" } });
        }
        return jsonResponse(200, { ok: true });
      }),
    );

    const [a, b, c] = await Promise.all([
      apiRequest("/api/v1/me"),
      apiRequest("/api/v1/projects"),
      apiRequest("/api/v1/me"),
    ]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(c).toEqual({ ok: true });
    expect(refreshCalls).toBe(1);
    expect(__getAccessToken()).toBe("fresh-token");
    // 3 stale attempts, then 3 retries carrying the fresh token
    expect(seenAuth.filter((t) => t === "Bearer stale-token")).toHaveLength(3);
    expect(seenAuth.filter((t) => t === "Bearer fresh-token")).toHaveLength(3);
  });

  it("clears the token and surfaces 401 when refresh fails", async () => {
    __setAccessToken("stale-token");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(401, { error: { code: "UNAUTHORIZED", message: "no" } })),
    );
    await expect(apiRequest("/api/v1/me")).rejects.toMatchObject({ status: 401 });
    expect(__getAccessToken()).toBeNull();
  });

  it("never persists tokens to localStorage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/auth/refresh")) {
          return jsonResponse(200, {
            user: { id: "u1", email: "a@example.com", name: "A" },
            accessToken: "memory-only-token",
          });
        }
        return jsonResponse(200, { ok: true });
      }),
    );
    await refreshSession();
    expect(__getAccessToken()).toBe("memory-only-token");
    expect(localStorage.length).toBe(0);
  });

  it("retries only once: a second 401 after refresh clears the token and throws", async () => {
    __setAccessToken("stale-token");
    let refreshCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/auth/refresh")) {
          refreshCalls += 1;
          return jsonResponse(200, {
            user: { id: "u1", email: "a@example.com", name: "A" },
            accessToken: "still-bad-token",
          });
        }
        return jsonResponse(401, { error: { code: "UNAUTHORIZED", message: "expired" } });
      }),
    );
    await expect(apiRequest("/api/v1/me")).rejects.toMatchObject({ status: 401 });
    expect(refreshCalls).toBe(1);
    expect(__getAccessToken()).toBeNull();
  });

  it("does not attempt refresh on non-401 errors", async () => {
    __setAccessToken("good-token");
    let refreshCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/auth/refresh")) refreshCalls += 1;
        return jsonResponse(404, { error: { code: "NOT_FOUND", message: "gone" } });
      }),
    );
    await expect(apiRequest("/api/v1/projects/nope")).rejects.toMatchObject({ status: 404 });
    expect(refreshCalls).toBe(0);
    expect(__getAccessToken()).toBe("good-token");
  });

  it("register passes inviteToken through in the request body", async () => {
    let seenBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse(201, {
          user: { id: "u9", email: "new@example.com", name: "New" },
          accessToken: "tok-9",
        });
      }),
    );
    await api.register({
      email: "new@example.com",
      name: "New",
      password: "correct-horse-battery",
      inviteToken: "invite-abc-123",
    });
    expect(seenBody).toMatchObject({ email: "new@example.com", inviteToken: "invite-abc-123" });
    expect(__getAccessToken()).toBe("tok-9");
  });

  it("maps contract error bodies to a typed ApiClientError", async () => {
    __setAccessToken("good-token");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(404, { error: { code: "NOT_FOUND", message: "Project not found" } }),
      ),
    );
    await expect(apiRequest("/api/v1/projects/nope")).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
      message: "Project not found",
    });
  });
});
