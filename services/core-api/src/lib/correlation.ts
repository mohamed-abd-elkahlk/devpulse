import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/**
 * Request correlation (CONTRACTS §0/§7): one request id per inbound HTTP
 * request, propagated to every log line (via the logger), every published
 * WS event, every enqueued job payload, and every outbound service call in
 * this process. Entry point is Fastify's genReqId (inbound `x-request-id`
 * header honoured when well-formed); the id is bound to the async context
 * with AsyncLocalStorage in an onRequest hook so downstream code — loggers,
 * publishers, job producers — picks it up without threading parameters.
 */

const storage = new AsyncLocalStorage<string>();

const VALID_ID = /^[A-Za-z0-9._-]{8,128}$/;

export function validRequestId(raw: unknown): string | undefined {
  return typeof raw === "string" && VALID_ID.test(raw) ? raw : undefined;
}

/** Inbound header when well-formed, otherwise a fresh UUID. */
export function resolveRequestId(rawHeader: unknown): string {
  return validRequestId(rawHeader) ?? randomUUID();
}

export function enterRequestId(id: string): void {
  storage.enterWith(id);
}

export function getRequestId(): string | undefined {
  return storage.getStore();
}

/** `{ request_id }` spread fragment for log fields / job payloads (empty outside a request). */
export function requestIdField(): { request_id: string } | Record<string, never> {
  const id = storage.getStore();
  return id ? { request_id: id } : {};
}
