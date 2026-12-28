import pino, { type Logger as PinoLogger } from "pino";
import { getRequestId } from "./correlation.js";

/**
 * Logging layer (CONTRACTS §0): Pino JSON to stderr, one object per call,
 * `LOG_LEVEL` filtering, and redaction of secret-shaped fields at any depth
 * — so no call site can accidentally log credentials/tokens/signatures.
 * The `createLogger` event-first interface is unchanged for call sites;
 * under the hood it is a Pino instance (the same instance Fastify uses for
 * request logs via `loggerInstance`). Correlation ids (`request_id` from
 * the async request context, `job_id`, `delivery_id`) pass through.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVELS: LogLevel[] = ["debug", "info", "warn", "error"];

const SECRET_KEY =
  /(authorization|cookie|token|password|secret|signature|ticket|credential|api[_-]?key)/i;

export function redact(value: unknown, depth = 0): unknown {
  if (value instanceof Error) return { message: value.message };
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value !== null && typeof value === "object") {
    if (depth > 8) return "[truncated]";
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function resolveLevel(level?: string): LogLevel {
  const raw = (level ?? process.env.LOG_LEVEL ?? "info").toLowerCase();
  return (LEVELS as string[]).includes(raw) ? (raw as LogLevel) : "info";
}

/** Shared Pino options: ISO time (log-service parses it), deep redaction second layer. */
export function pinoOptions(level?: string) {
  return {
    level: resolveLevel(level),
    base: undefined as Record<string, unknown> | undefined,
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
    redact: {
      paths: [
        "authorization",
        "cookie",
        "*.authorization",
        "*.cookie",
        "*.password",
        "*.token",
        "*.secret",
        "*.signature",
        "*.ticket",
        "*.credential",
        "*.apiKey",
        "*.api_key",
        "req.headers.authorization",
        "req.headers.cookie",
      ],
      censor: "[redacted]",
    },
    serializers: {
      err: pino.stdSerializers.err,
      req: (req: { id?: string; method?: string; url?: string }) => ({
        id: req.id,
        method: req.method,
        url: typeof req.url === "string" ? req.url.split("?")[0] : undefined,
      }),
    },
  };
}

/**
 * The service's Pino instance (bound `service` field, stderr destination).
 * Fastify takes this as `loggerInstance` so HTTP request logs and app logs
 * share one format/redaction setup.
 */
export function createServiceLogger(service: string, level?: string): PinoLogger {
  return pino({ ...pinoOptions(level), base: { service } }, process.stderr);
}

export interface Logger {
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

export function createLogger(opts: {
  service: string;
  level?: string;
  write?: (line: string) => void;
}): Logger {
  const instance = opts.write
    ? pino({ ...pinoOptions(opts.level), base: { service: opts.service } }, {
        write: (line: string) => opts.write!(line.trimEnd()),
      })
    : createServiceLogger(opts.service, opts.level);
  const log = (level: LogLevel) => (event: string, fields: Record<string, unknown> = {}) => {
    const obj: Record<string, unknown> = {
      ...(redact(fields) as Record<string, unknown>),
      event,
    };
    if (obj.request_id === undefined) {
      const rid = getRequestId();
      if (rid) obj.request_id = rid;
    }
    instance[level](obj, event);
  };
  return { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") };
}
