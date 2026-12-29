import type { AxiosAdapter, InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __getAccessToken,
  __resetAuthState,
  __setAccessToken,
  api,
  apiRequest,
  http,
  refreshSession,
} from "@/lib/api";

function header(config: InternalAxiosRequestConfig, name: string): string | undefined {
  const value = config.headers?.get?.(name);
  return typeof value === "string" ? value : undefined;
}

function stubHttp(
  handler: (config: InternalAxiosRequestConfig) => { status: number; body: unknown },
): void {
  const adapter: AxiosAdapter = async (config) => {
    const { status, body } = handler(config);
    return { data: body, status, statusText: "", headers: {}, config };
  };
  http.defaults.adapter = adapter;
}

beforeEach(() => {
  __resetAuthState();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  http.defaults.adapter = undefined;
});

describe("single-flight refresh", () => {
  it("concurrent 401s trigger exactly one refresh, then retry each request once", async () => {
    __setAccessToken("stale-token");
    let refreshCalls = 0;
    const seenAuth: Array<string | undefined> = [];

    stubHttp((config) => {
      const url = config.url ?? "";
      if (url.endsWith("/auth/refresh")) {
        refreshCalls += 1;
        return {
          status: 200,
          body: {
            user: { id: "u1", email: "a@example.com", name: "A" },
            accessToken: "fresh-token",
          },
        };
      }
      const authorization = header(config, "authorization");
      seenAuth.push(authorization);
      if (authorization === "Bearer stale-token") {
        return { status: 401, body: { error: { code: "UNAUTHORIZED", message: "expired" } } };
      }
      return { status: 200, body: { ok: true } };
    });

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
    stubHttp(() => ({
      status: 401,
      body: { error: { code: "UNAUTHORIZED", message: "no" } },
    }));
    await expect(apiRequest("/api/v1/me")).rejects.toMatchObject({ status: 401 });
    expect(__getAccessToken()).toBeNull();
  });

  it("never persists tokens to localStorage", async () => {
    stubHttp((config) => {
      if ((config.url ?? "").endsWith("/auth/refresh")) {
        return {
          status: 200,
          body: {
            user: { id: "u1", email: "a@example.com", name: "A" },
            accessToken: "memory-only-token",
          },
        };
      }
      return { status: 200, body: { ok: true } };
    });
    await refreshSession();
    expect(__getAccessToken()).toBe("memory-only-token");
    expect(localStorage.length).toBe(0);
  });

  it("retries only once: a second 401 after refresh clears the token and throws", async () => {
    __setAccessToken("stale-token");
    let refreshCalls = 0;
    stubHttp((config) => {
      if ((config.url ?? "").endsWith("/auth/refresh")) {
        refreshCalls += 1;
        return {
          status: 200,
          body: {
            user: { id: "u1", email: "a@example.com", name: "A" },
            accessToken: "still-bad-token",
          },
        };
      }
      return { status: 401, body: { error: { code: "UNAUTHORIZED", message: "expired" } } };
    });
    await expect(apiRequest("/api/v1/me")).rejects.toMatchObject({ status: 401 });
    expect(refreshCalls).toBe(1);
    expect(__getAccessToken()).toBeNull();
  });

  it("does not attempt refresh on non-401 errors", async () => {
    __setAccessToken("good-token");
    let refreshCalls = 0;
    stubHttp((config) => {
      if ((config.url ?? "").endsWith("/auth/refresh")) refreshCalls += 1;
      return { status: 404, body: { error: { code: "NOT_FOUND", message: "gone" } } };
    });
    await expect(apiRequest("/api/v1/projects/nope")).rejects.toMatchObject({ status: 404 });
    expect(refreshCalls).toBe(0);
    expect(__getAccessToken()).toBe("good-token");
  });

  it("register passes inviteToken through in the request body", async () => {
    let seenBody: Record<string, unknown> | null = null;
    stubHttp((config) => {
      seenBody =
        typeof config.data === "string"
          ? (JSON.parse(config.data) as Record<string, unknown>)
          : (config.data as Record<string, unknown>);
      return {
        status: 201,
        body: {
          user: { id: "u9", email: "new@example.com", name: "New" },
          accessToken: "tok-9",
        },
      };
    });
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
    stubHttp(() => ({
      status: 404,
      body: { error: { code: "NOT_FOUND", message: "Project not found" } },
    }));
    await expect(apiRequest("/api/v1/projects/nope")).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
      message: "Project not found",
    });
  });
});
