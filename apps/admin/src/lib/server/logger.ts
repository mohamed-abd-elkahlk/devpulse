import "server-only";
import { randomUUID } from "node:crypto";
import pino from "pino";

/**
 * Server-side logging for the admin BFF (Next.js): Pino JSON to stdout
 * (dev.mjs tees it into logs/admin.log for log-service). Browser log
 * collection is intentionally out of scope — correlation from the browser
 * arrives as the `x-request-id` header and is forwarded upstream.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: "admin" },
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

/** Child logger bound to one BFF request's correlation id. */
export function requestLogger(req: Request) {
  return logger.child({ request_id: requestIdFrom(req) });
}
