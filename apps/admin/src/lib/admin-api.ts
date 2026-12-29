"use client";

/**
 * Browser client for the admin BFF only. It never sees internal tokens or
 * upstream URLs — those live exclusively in src/lib/server/*. Mutations send
 * the CSRF header the BFF requires (a custom header also forces a CORS
 * preflight cross-origin, which is part of the defence).
 *
 * Types live in @/types/admin-api and constants in @/constants/admin-api;
 * types are re-exported here so existing imports keep working.
 */
import axios from "axios";
import { ADMIN_CSRF_HEADER, ADMIN_CSRF_VALUE } from "@/constants/admin-api";
import type {
  EventView,
  HealthReport,
  JobView,
  Paginated,
  PlatformAdminView,
  Stats,
} from "@/types/admin-api";

export type {
  EventView,
  HealthReport,
  JobView,
  Paginated,
  PlatformAdminView,
  Stats,
} from "@/types/admin-api";
export type { PlatformAdminRole } from "@devpulse/shared-types";
import type { PlatformAdminRole } from "@devpulse/shared-types";

/** Same-origin BFF client (relative paths). validateStatus keeps the manual
 *  status→AdminApiError mapping identical to the previous fetch transport. */
const http = axios.create({ withCredentials: true, validateStatus: () => true });

class AdminApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function bodyOf(data: unknown): Record<string, unknown> | undefined {
  if (typeof data !== "string") return data as Record<string, unknown> | undefined;
  return data ? (JSON.parse(data) as Record<string, unknown>) : undefined;
}

async function request<T>(path: string, init: { method?: string; body?: unknown; csrf?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (init.csrf) headers[ADMIN_CSRF_HEADER] = ADMIN_CSRF_VALUE;
  const res = await http.request({
    url: path,
    method: init.method ?? "GET",
    data: init.body,
    headers,
  });
  const body = bodyOf(res.data);
  if (res.status < 200 || res.status >= 300) {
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
