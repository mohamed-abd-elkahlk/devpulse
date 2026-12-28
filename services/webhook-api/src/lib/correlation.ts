import { randomUUID } from "node:crypto";

/**
 * Request correlation ids (CONTRACTS §5/§7): the inbound `x-request-id`
 * header is honoured when well-formed (8–128 chars, word-safe), otherwise
 * a fresh UUID is minted. The id is stored on the github_events row and
 * forwarded to core-api sync calls so one delivery traces across services
 * in the central logs (log-service).
 */

const VALID_ID = /^[A-Za-z0-9._-]{8,128}$/;

export function validRequestId(raw: unknown): string | undefined {
  return typeof raw === "string" && VALID_ID.test(raw) ? raw : undefined;
}

export function resolveRequestId(rawHeader: unknown): string {
  return validRequestId(rawHeader) ?? randomUUID();
}
