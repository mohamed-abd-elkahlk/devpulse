import "server-only";
import { getAdminEnv, type AdminEnv } from "./env.js";
import { SESSION_COOKIE, verifySession, type PlatformAdminRole } from "./session.js";
import { PLATFORM_ADMIN_ROLE_RANK } from "@devpulse/shared-types";
import { logger, requestIdFrom } from "./logger.js";

export { requestIdFrom };

export const CSRF_HEADER = "x-admin-csrf";
export const CSRF_VALUE = "devpulse-admin";

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

export function errorResponse(status: number, code: string, message: string): Response {
  return jsonResponse(status, { error: { code, message } });
}

function parseCookies(header: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!header) return map;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
  }
  return map;
}

export type SessionResult =
  | { ok: true; env: AdminEnv; username: string; adminId: string | null; role: PlatformAdminRole }
  | { ok: false; response: Response };

const ROLE_RANK = PLATFORM_ADMIN_ROLE_RANK;

/** Verify the admin session cookie. EVERY BFF handler calls this.
 *  DB-backed identities carry adminId+role in the signed claims; legacy env
 *  bootstrap tokens (sub == ADMIN_USERNAME, no adminId) map to platform_admin
 *  so pre-2b sessions keep working until expiry. A DB identity disabled
 *  mid-session keeps its role until expiry (documented limitation). */
export function requireSession(req: Request): SessionResult {
  const env = getAdminEnv();
  if (!env) {
    return { ok: false, response: errorResponse(500, "INTERNAL", "Admin is not configured") };
  }
  const token = parseCookies(req.headers.get("cookie")).get(SESSION_COOKIE);
  const claims = verifySession(token, env.sessionSecret);
  if (!claims) {
    return { ok: false, response: errorResponse(401, "UNAUTHORIZED", "Admin session required") };
  }
  if (claims.adminId) {
    if (!claims.role) {
      return { ok: false, response: errorResponse(401, "UNAUTHORIZED", "Admin session required") };
    }
    return { ok: true, env, username: claims.sub, adminId: claims.adminId, role: claims.role };
  }
  if (env.username && claims.sub === env.username) {
    return { ok: true, env, username: claims.sub, adminId: null, role: "platform_admin" };
  }
  return { ok: false, response: errorResponse(401, "UNAUTHORIZED", "Admin session required") };
}

/** Role gate (slice 2b): mutations need operator+, admin management needs
 *  platform_admin. Returns a 403 Response when the role is insufficient. */
export function requireRole(
  session: Extract<SessionResult, { ok: true }>,
  minimum: PlatformAdminRole,
): Response | null {
  if (ROLE_RANK[session.role] < ROLE_RANK[minimum]) {
    return errorResponse(403, "FORBIDDEN", `Requires ${minimum} role`);
  }
  return null;
}

/** Best-effort audit write to core-api (2s timeout, errors swallowed): the
 *  upstream mutation already happened, so an audit outage must not turn a
 *  successful retry into a reported failure. The row is the audit trail for
 *  admin actions (CONTRACTS §6). */
export async function recordAdminAudit(
  session: Extract<SessionResult, { ok: true }>,
  action: string,
  targetType: string,
  targetId: string,
  metadata: Record<string, string | number | boolean | null>,
  requestId?: string,
): Promise<void> {
  try {
    await fetch(`${session.env.coreApiUrl}/internal/v1/platform-admins/audit`, {
      method: "POST",
      headers: {
        "x-internal-token": session.env.internalToken,
        "content-type": "application/json",
        accept: "application/json",
        ...(requestId ? { "x-request-id": requestId } : {}),
      },
      body: JSON.stringify({
        actorAdminId: session.adminId,
        actorUsername: session.username,
        action,
        targetType,
        targetId,
        metadata,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(2_000),
    });
  } catch {
    // best-effort by design (see above)
  }
}

/**
 * CSRF for mutating BFF routes: a custom header (non-simple request, forces
 * a preflight cross-origin) PLUS a same-origin Origin check.
 */
export function requireCsrf(req: Request): Response | null {
  if (req.headers.get(CSRF_HEADER) !== CSRF_VALUE) {
    return errorResponse(403, "FORBIDDEN", "Missing CSRF header");
  }
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (origin && host) {
    try {
      if (new URL(origin).host !== host) {
        return errorResponse(403, "FORBIDDEN", "Bad origin");
      }
    } catch {
      return errorResponse(403, "FORBIDDEN", "Bad origin");
    }
  }
  return null;
}

export async function proxyJson(
  env: AdminEnv,
  baseUrl: string,
  path: string,
  init: { method?: string; body?: unknown; requestId?: string } = {},
): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers: {
        "x-internal-token": env.internalToken,
        accept: "application/json",
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        // Entry-point correlation: trace this BFF request into the upstream service.
        ...(init.requestId ? { "x-request-id": init.requestId } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
    });
  } catch (err) {
    logger.error({
      event: "upstream_unavailable",
      path,
      ...(init.requestId ? { request_id: init.requestId } : {}),
      message: err instanceof Error ? err.message : String(err),
    });
    return errorResponse(502, "INTERNAL", "Upstream unavailable");
  }
  if (upstream.status >= 500) {
    logger.error({
      event: "upstream_error",
      path,
      status: upstream.status,
      ...(init.requestId ? { request_id: init.requestId } : {}),
    });
  }
  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...(init.requestId ? { "x-request-id": init.requestId } : {}),
    },
  });
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "direct";
}
