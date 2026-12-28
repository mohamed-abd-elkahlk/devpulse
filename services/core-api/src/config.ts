export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  wsInternalToken: string;
  webhookInternalToken: string;
  /** Admin BFF -> core-api platform-admin auth/audit. Optional: unset fails
   *  those internal routes closed (401) while core still boots. */
  adminInternalToken: string;
  webOrigin: string;
  logLevel: string;
  /** Optional OAuth providers (Step 7i); a provider with either half unset
   *  is disabled (start/callback fail closed). */
  oauth: {
    github?: { clientId: string; clientSecret: string };
    google?: { clientId: string; clientSecret: string };
  };
  /** Public base URL of this API for OAuth redirect URIs. */
  corePublicUrl: string;
  /** Optional: only used by the owner "send test event" endpoint (Settings UI). */
  webhookApiUrl: string;
  githubWebhookSecret: string | null;
  /** Object storage (MinIO dev / S3 prod) for attachments; null = attachments
   *  endpoints fail closed with 500 instead of booting half-configured. */
  storage: StorageSettings | null;
  maxAttachmentBytes: number;
  /** Which dependency checks gate /readyz (READYZ_CHECKS env; default all). */
  readyzChecks: string[];
  /** Auth/inbound rate limits (RATE_LIMIT_ENABLED env; default on).
   *  Disable only for load tests against a throwaway stack — never on a
   *  publicly reachable deployment. */
  rateLimitEnabled: boolean;
}

/** Parse a boolean env var: unset/empty = default; true/1/on/yes, false/0/off/no; else fail fast. */
export function parseBoolEnv(
  raw: string | undefined,
  envName: string,
  defaultValue = true,
): boolean {
  if (raw === undefined || raw.trim() === "") return defaultValue;
  const v = raw.trim().toLowerCase();
  if (["true", "1", "on", "yes"].includes(v)) return true;
  if (["false", "0", "off", "no"].includes(v)) return false;
  throw new Error(`Invalid ${envName}: ${raw} (expected true/false)`);
}

/**
 * Parse a READYZ_CHECKS-style env value: comma list drawn from `allowed`,
 * or the literal `none` for no checks. Unset/empty = all allowed checks.
 * Invalid tokens fail fast at boot so a typo can't silently disable probes.
 */
export function parseReadyzChecks(
  raw: string | undefined,
  allowed: readonly string[],
  envName = "READYZ_CHECKS",
): string[] {
  if (raw === undefined || raw.trim() === "") return [...allowed];
  const tokens = raw.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 1 && tokens[0] === "none") return [];
  const invalid = tokens.filter((t) => !allowed.includes(t));
  if (invalid.length > 0) {
    throw new Error(
      `Invalid ${envName} value(s): ${invalid.join(", ")} (allowed: ${allowed.join(", ")}, none)`,
    );
  }
  return [...new Set(tokens)];
}

/** Placeholder/short secret detector for production guards. */
export function isPlaceholderSecret(value: string): boolean {
  return value.length < 16 || /change-me/i.test(value);
}

export interface StorageSettings {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

const REQUIRED = [
  "DATABASE_URL",
  "REDIS_URL",
  "JWT_SECRET",
  "WS_INTERNAL_TOKEN",
  "WEBHOOK_INTERNAL_TOKEN",
] as const;

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): Config {
  const missing = REQUIRED.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`,
    );
  }
  const portRaw = env.CORE_API_PORT ?? env.PORT ?? "4000";
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid CORE_API_PORT: ${portRaw}`);
  }
  const maxAttachmentRaw = env.MAX_ATTACHMENT_BYTES ?? "10485760";
  const maxAttachmentBytes = Number(maxAttachmentRaw);
  if (!Number.isInteger(maxAttachmentBytes) || maxAttachmentBytes < 1) {
    throw new Error(`Invalid MAX_ATTACHMENT_BYTES: ${maxAttachmentRaw}`);
  }
  const readyzChecks = parseReadyzChecks(env.READYZ_CHECKS, ["postgres", "redis"]);
  const webOrigin = env.WEB_ORIGIN ?? "http://localhost:3000";
  // Production guards: refuse to boot with placeholder secrets or an http
  // origin (dev defaults from .env.example must never silently ship).
  if (env.NODE_ENV === "production") {
    for (const [name, value] of [
      ["JWT_SECRET", env.JWT_SECRET as string],
      ["WS_INTERNAL_TOKEN", env.WS_INTERNAL_TOKEN as string],
      ["WEBHOOK_INTERNAL_TOKEN", env.WEBHOOK_INTERNAL_TOKEN as string],
    ] as const) {
      if (isPlaceholderSecret(value)) {
        throw new Error(`${name} is a placeholder or too short for production (use openssl rand -hex 32)`);
      }
    }
    if (env.ADMIN_INTERNAL_TOKEN?.trim() && isPlaceholderSecret(env.ADMIN_INTERNAL_TOKEN.trim())) {
      throw new Error("ADMIN_INTERNAL_TOKEN is a placeholder or too short for production");
    }
    if (!webOrigin.startsWith("https://")) {
      throw new Error("WEB_ORIGIN must be an https:// URL in production");
    }
    if (/:(?:devpulse|change-me[^@]*)@/.test(env.DATABASE_URL as string)) {
      throw new Error("DATABASE_URL still contains a placeholder password for production");
    }
  }
  const storageEndpoint = env.STORAGE_ENDPOINT?.trim();
  const storageAccessKey = env.STORAGE_ACCESS_KEY?.trim();
  const storageSecretKey = env.STORAGE_SECRET_KEY?.trim();
  const storage: StorageSettings | null =
    storageEndpoint && storageAccessKey && storageSecretKey
      ? {
          endpoint: storageEndpoint,
          region: env.STORAGE_REGION?.trim() || "us-east-1",
          bucket: env.STORAGE_BUCKET?.trim() || "devpulse-attachments",
          accessKeyId: storageAccessKey,
          secretAccessKey: storageSecretKey,
          forcePathStyle: env.STORAGE_FORCE_PATH_STYLE?.trim().toLowerCase() !== "false",
        }
      : null;
  return {
    port,
    host: env.HOST ?? "127.0.0.1",
    databaseUrl: env.DATABASE_URL as string,
    redisUrl: env.REDIS_URL as string,
    jwtSecret: env.JWT_SECRET as string,
    wsInternalToken: env.WS_INTERNAL_TOKEN as string,
    webhookInternalToken: env.WEBHOOK_INTERNAL_TOKEN as string,
    adminInternalToken: env.ADMIN_INTERNAL_TOKEN?.trim() ?? "",
    webOrigin,
    logLevel: env.LOG_LEVEL ?? "info",
    oauth: {
      github:
        env.GITHUB_OAUTH_CLIENT_ID?.trim() && env.GITHUB_OAUTH_CLIENT_SECRET?.trim()
          ? { clientId: env.GITHUB_OAUTH_CLIENT_ID.trim(), clientSecret: env.GITHUB_OAUTH_CLIENT_SECRET.trim() }
          : undefined,
      google:
        env.GOOGLE_OAUTH_CLIENT_ID?.trim() && env.GOOGLE_OAUTH_CLIENT_SECRET?.trim()
          ? { clientId: env.GOOGLE_OAUTH_CLIENT_ID.trim(), clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET.trim() }
          : undefined,
    },
    corePublicUrl: (env.CORE_PUBLIC_URL?.trim() || "http://localhost:4000").replace(/\/+$/, ""),
    webhookApiUrl: env.WEBHOOK_API_URL ?? "http://localhost:4300",
    githubWebhookSecret: env.GITHUB_WEBHOOK_SECRET?.trim() ? env.GITHUB_WEBHOOK_SECRET : null,
    storage,
    maxAttachmentBytes,
    readyzChecks,
    rateLimitEnabled: parseBoolEnv(env.RATE_LIMIT_ENABLED, "RATE_LIMIT_ENABLED", true),
  };
}
