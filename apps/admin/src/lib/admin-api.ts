"use client";

/**
 * Browser client for the admin BFF only. It never sees internal tokens or
 * upstream URLs — those live exclusively in src/lib/server/*. Mutations send
 * the CSRF header the BFF requires (a custom header also forces a CORS
 * preflight cross-origin, which is part of the defence).
 */
export interface JobView {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  max_attempts: number;
  run_at: string;
  locked_at: string | null;
  locked_by: string | null;
  last_error: string | null;
  dedupe_key: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EventView {
  id: string;
  deliveryId: string;
  eventType: string;
  payload: Record<string, unknown>;
  status: string;
  reason: string | null;
  error: string | null;
  receivedAt: string;
}

export interface Stats {
  counts: Record<string, number>;
  throughput: Array<{ minute: string; succeeded: number; failed: number }>;
}

export interface HealthReport {
  services: Array<{ name: string; live: boolean; ready: boolean }>;
}

export type { PlatformAdminRole } from "@devpulse/shared-types";
import type { PlatformAdminRole } from "@devpulse/shared-types";

export interface PlatformAdminView {
  id: string;
  username: string;
  displayName: string | null;
  role: PlatformAdminRole;
  disabledAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

class AdminApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: { method?: string; body?: unknown; csrf?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.csrf) headers["x-admin-csrf"] = "devpulse-admin";
  const res = await fetch(path, {
    method: init.method ?? "GET",
    headers,
    credentials: "same-origin",
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
  if (!res.ok) {
    const err = body?.error as { message?: string } | undefined;
    throw new AdminApiError(res.status, err?.message ?? `Request failed (${res.status})`);
  }
  return body as T;
}

export const adminApi = {
  session: () =>
    request<{ user: string; role: PlatformAdminRole; adminId: string | null }>("/api/admin/session"),
  login: (username: string, password: string) =>
    request<{ user: string; role: PlatformAdminRole }>("/api/admin/login", {
      method: "POST",
      body: { username, password },
    }),
  listAdmins: () => request<{ items: PlatformAdminView[] }>("/api/admin/admins"),
  createAdmin: (input: {
    username: string;
    password: string;
    role: PlatformAdminRole;
    displayName?: string | null;
  }) => request<PlatformAdminView>("/api/admin/admins", { method: "POST", body: input, csrf: true }),
  updateAdmin: (
    id: string,
    input: Partial<{
      role: PlatformAdminRole;
      disabled: boolean;
      displayName: string | null;
      password: string;
    }>,
  ) => request<PlatformAdminView>(`/api/admin/admins/${id}`, { method: "PATCH", body: input, csrf: true }),
  logout: () => request<void>("/api/admin/logout", { method: "POST" }),
  health: () => request<HealthReport>("/api/admin/health"),
  stats: () => request<Stats>("/api/admin/stats"),
  jobs: (params: { status?: string; type?: string; cursor?: string }) => {
    const qs = new URLSearchParams();
    if (params.status) qs.set("status", params.status);
    if (params.type) qs.set("type", params.type);
    if (params.cursor) qs.set("cursor", params.cursor);
    return request<Paginated<JobView>>(`/api/admin/jobs${qs.toString() ? `?${qs}` : ""}`);
  },
  retryJob: (id: string) =>
    request<JobView>(`/api/admin/jobs/${id}/retry`, { method: "POST", csrf: true }),
  events: (cursor?: string) =>
    request<Paginated<EventView>>(`/api/admin/events${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`),
  reprocessEvent: (id: string) =>
    request<{ status: string }>(`/api/admin/events/${id}/reprocess`, { method: "POST", csrf: true }),
};

export { AdminApiError };
