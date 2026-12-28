import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Pool } from "pg";

export type GithubEventStatus = "received" | "processed" | "failed";

export interface GithubEvent {
  id: string;
  delivery_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  raw_body: string;
  status: GithubEventStatus;
  reason: string | null;
  error: string | null;
  request_id: string | null;
  received_at: Date;
}

const COLUMNS =
  "id, delivery_id, event_type, payload, raw_body, status, reason, error, request_id, received_at";

/** Apply numbered SQL migrations in filename order (idempotent IF NOT EXISTS DDL). */
export async function applyMigrations(pool: Pool, migrationsDir: string): Promise<void> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    await pool.query(await readFile(join(migrationsDir, file), "utf8"));
  }
}

/** Insert a verified event. Returns the row, or null when delivery_id already exists. */
export async function insertEvent(
  pool: Pool,
  input: {
    deliveryId: string;
    eventType: string;
    payload: Record<string, unknown>;
    rawBody: string;
    requestId?: string;
  },
): Promise<GithubEvent | null> {
  const res = await pool.query<GithubEvent>(
    `INSERT INTO github_events (delivery_id, event_type, payload, raw_body, request_id)
     VALUES ($1, $2, $3::jsonb, $4, $5)
     ON CONFLICT (delivery_id) DO NOTHING
     RETURNING ${COLUMNS}`,
    [input.deliveryId, input.eventType, JSON.stringify(input.payload), input.rawBody, input.requestId ?? null],
  );
  return res.rows[0] ?? null;
}

export async function getByDelivery(
  pool: Pool,
  deliveryId: string,
): Promise<GithubEvent | null> {
  const res = await pool.query<GithubEvent>(
    `SELECT ${COLUMNS} FROM github_events WHERE delivery_id = $1`,
    [deliveryId],
  );
  return res.rows[0] ?? null;
}

export async function getById(pool: Pool, id: string): Promise<GithubEvent | null> {
  const res = await pool.query<GithubEvent>(
    `SELECT ${COLUMNS} FROM github_events WHERE id = $1`,
    [id],
  );
  return res.rows[0] ?? null;
}

export async function updateStatus(
  pool: Pool,
  id: string,
  status: GithubEventStatus,
  reason: string | null,
  error: string | null,
): Promise<void> {
  await pool.query(
    "UPDATE github_events SET status = $2, reason = $3, error = $4 WHERE id = $1",
    [id, status, reason, error ? error.slice(0, 500) : null],
  );
}

export async function listEvents(
  pool: Pool,
  opts: { limit: number; cursor?: { receivedAt: Date; id: string } },
): Promise<GithubEvent[]> {
  const res = await pool.query<GithubEvent>(
    `SELECT ${COLUMNS} FROM github_events
     WHERE ($1::timestamptz IS NULL OR (received_at, id) < ($1::timestamptz, $2::uuid))
     ORDER BY received_at DESC, id DESC
     LIMIT $3`,
    [opts.cursor?.receivedAt ?? null, opts.cursor?.id ?? null, opts.limit + 1],
  );
  return res.rows;
}

export function serializeEvent(row: GithubEvent) {
  return {
    id: row.id,
    deliveryId: row.delivery_id,
    eventType: row.event_type,
    payload: row.payload,
    status: row.status,
    reason: row.reason,
    error: row.error,
    requestId: row.request_id,
    receivedAt: row.received_at.toISOString(),
  };
}
