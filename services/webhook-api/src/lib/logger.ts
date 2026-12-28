import pino from "pino";

/**
 * Structured logging (CONTRACTS §0/§5): Pino JSON (Fastify's built-in
 * logger underneath) with ISO timestamps, `LOG_LEVEL` filtering, and
 * secret redaction at any depth — same shape as core-api's logger so the
 * central log files (and log-service indexer) parse every service
 * identically. Correlation ids (`request_id`, `delivery_id`) pass through.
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

/** Shared Pino options for Fastify's `logger:` plus the createLogger requests below. */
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
  const stream = opts.write
    ? { write: (line: string) => opts.write!(line.trimEnd()) }
    : process.stderr;
  const instance = pino({ ...pinoOptions(opts.level), base: { service: opts.service } }, stream);
  const log = (level: LogLevel) => (event: string, fields: Record<string, unknown> = {}) => {
    instance[level]({ ...(redact(fields) as Record<string, unknown>), event }, event);
  };
  return { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") };
}
