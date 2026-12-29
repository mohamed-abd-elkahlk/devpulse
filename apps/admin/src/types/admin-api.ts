/** Admin BFF response shapes (mirror of lib/server/proxy.ts upstream views).
 *  Re-exported from lib/admin-api.ts so existing imports keep working. */
import type { PlatformAdminRole } from "@devpulse/shared-types";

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
