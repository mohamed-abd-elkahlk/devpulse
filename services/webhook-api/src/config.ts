export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  githubWebhookSecret: string;
  forgeWebhookSecret: string;
  adminInternalToken: string;
  webhookInternalToken: string;
  coreApiUrl: string;
  githubBotLogin: string;
  logLevel: string;
  /** Which dependency checks gate /readyz (READYZ_CHECKS env; default all). */
  readyzChecks: string[];
  /** Inbound webhook rate limit (RATE_LIMIT_ENABLED env; default on).
   *  Disable only for load tests against a throwaway stack. */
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

/** Parse READYZ_CHECKS: comma list from `allowed`, or `none`; unset = all. Invalid tokens fail fast. */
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

export function isPlaceholderSecret(value: string): boolean {
  return value.length < 16 || /change-me/i.test(value);
}

const REQUIRED = [
  "DATABASE_URL",
  "GITHUB_WEBHOOK_SECRET",
  "ADMIN_INTERNAL_TOKEN",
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
  const portRaw = env.WEBHOOK_PORT ?? env.PORT ?? "4300";
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid WEBHOOK_PORT: ${portRaw}`);
  }
  const readyzChecks = parseReadyzChecks(env.READYZ_CHECKS, ["postgres"]);
  if (env.NODE_ENV === "production") {
    for (const [name, value] of [
      ["GITHUB_WEBHOOK_SECRET", env.GITHUB_WEBHOOK_SECRET as string],
      ["ADMIN_INTERNAL_TOKEN", env.ADMIN_INTERNAL_TOKEN as string],
      ["WEBHOOK_INTERNAL_TOKEN", env.WEBHOOK_INTERNAL_TOKEN as string],
    ] as const) {
      if (isPlaceholderSecret(value)) {
        throw new Error(`${name} is a placeholder or too short for production (use openssl rand -hex 32)`);
      }
    }
    if (env.FORGE_WEBHOOK_SECRET?.trim() && isPlaceholderSecret(env.FORGE_WEBHOOK_SECRET.trim())) {
      throw new Error("FORGE_WEBHOOK_SECRET is a placeholder or too short for production");
    }
    if (/:(?:devpulse|change-me[^@]*)@/.test(env.DATABASE_URL as string)) {
      throw new Error("DATABASE_URL still contains a placeholder password for production");
    }
  }
  return {
    port,
    host: env.HOST ?? "127.0.0.1",
    databaseUrl: env.DATABASE_URL as string,
    githubWebhookSecret: env.GITHUB_WEBHOOK_SECRET as string,
    // Forgejo/Gitea share the HMAC scheme; FORGE_WEBHOOK_SECRET overrides, else reuse the GitHub secret.
    forgeWebhookSecret: env.FORGE_WEBHOOK_SECRET?.trim() || (env.GITHUB_WEBHOOK_SECRET as string),
    adminInternalToken: env.ADMIN_INTERNAL_TOKEN as string,
    webhookInternalToken: env.WEBHOOK_INTERNAL_TOKEN as string,
    coreApiUrl: env.CORE_API_URL ?? "http://localhost:4000",
    githubBotLogin: env.GITHUB_BOT_LOGIN ?? "",
    logLevel: env.LOG_LEVEL ?? "info",
    readyzChecks,
    rateLimitEnabled: parseBoolEnv(env.RATE_LIMIT_ENABLED, "RATE_LIMIT_ENABLED", true),
  };
}
