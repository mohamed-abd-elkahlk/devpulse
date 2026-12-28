import "server-only";
import { randomUUID } from "node:crypto";
import pino from "pino";

/**
 * Server-side logging for the web app (Next.js): Pino JSON to stdout
 * (dev.mjs tees it into logs/web.log for log-service). Browser-side code
 * never imports this module and we do not ship browser logs anywhere —
 * correlation from the browser arrives as the `x-request-id` header on
 * API calls (lib/api.ts) and per-frame `requestId` on WS messages.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: "web" },
  timestamp: () => `,"time":"${new Date().toISOString()}"`,
  redact: {
    paths: ["authorization", "cookie", "*.authorization", "*.cookie", "*.password", "*.token", "*.secret"],
    censor: "[redacted]",
  },
});

const VALID_ID = /^[A-Za-z0-9._-]{8,128}$/;

/** Inbound `x-request-id` when well-formed, otherwise a fresh UUID. */
export function requestIdFrom(req: Request): string {
  const header = req.headers.get("x-request-id");
  return header && VALID_ID.test(header) ? header : randomUUID();
}

/** Child logger bound to one server request's correlation id. */
export function requestLogger(req: Request) {
  return logger.child({ request_id: requestIdFrom(req) });
}
