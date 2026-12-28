import "server-only";

export interface AdminEnv {
  /** Bootstrap-only legacy single admin (env). Null once platform-admin
   *  identities exist in core-api; see login route. */
  username: string | null;
  passwordHash: string | null;
  sessionSecret: string;
  internalToken: string;
  jobqueueUrl: string;
  webhookUrl: string;
  coreApiUrl: string;
}

/**
 * Server-only config, read per-request (never NEXT_PUBLIC_*): the browser
 * bundle must contain neither the internal token nor upstream URLs.
 * Missing secrets fail closed: handlers surface a generic 500, never a
 * partially-configured open proxy.
 */
function isPlaceholderSecret(value: string): boolean {
  return value.length < 16 || /change-me/i.test(value);
}

export function getAdminEnv(): AdminEnv | null {
  const sessionSecret = process.env.ADMIN_SESSION_SECRET;
  const internalToken = process.env.ADMIN_INTERNAL_TOKEN;
  if (!sessionSecret || !internalToken) return null;
  // Production: placeholder secrets fail closed (same 500 path as missing config).
  if (
    process.env.NODE_ENV === "production" &&
    (isPlaceholderSecret(sessionSecret) || isPlaceholderSecret(internalToken))
  ) {
    return null;
  }
  return {
    username: process.env.ADMIN_USERNAME ?? null,
    passwordHash: process.env.ADMIN_PASSWORD_HASH ?? null,
    sessionSecret,
    internalToken,
    jobqueueUrl: process.env.JOBQUEUE_URL ?? "http://localhost:4100",
    webhookUrl: process.env.WEBHOOK_URL ?? "http://localhost:4300",
    coreApiUrl: process.env.CORE_API_URL ?? "http://localhost:4000",
  };
}
