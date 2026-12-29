import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { SESSION_COOKIE } from "@/constants/session";

export { SESSION_COOKIE };

/**
 * Why this works (admin session): the cookie carries an HMAC-signed token
 * (HS256-style `header.payload.signature`, verified in constant time after a
 * length guard — the same discipline as core-api's JWT, minus the claims
 * machinery a single-admin session doesn't need). It is rotated on every
 * login (fresh jti), HttpOnly + SameSite=Strict, and verified in EVERY BFF
 * handler (not just middleware), so a matcher misconfiguration can't become
 * an open proxy to internal APIs. Tamper/expiry tests pin the checks.
 */
const HEADER = { alg: "HS256", typ: "admin-session" } as const;
const TTL_SEC = 8 * 60 * 60;

import { PLATFORM_ADMIN_ROLES } from "@devpulse/shared-types";
import type { PlatformAdminRole } from "@devpulse/shared-types";

export { PLATFORM_ADMIN_ROLES };
export type { PlatformAdminRole } from "@devpulse/shared-types";

export interface SessionClaims {
  sub: string;
  jti: string;
  iat: number;
  exp: number;
  /** Platform-admin role (slice 2b). Absent on legacy/bootstrap tokens. */
  role?: PlatformAdminRole;
  /** PlatformAdmin.id for DB-backed identities; absent for env bootstrap. */
  adminId?: string;
}

export function signSession(
  username: string,
  secret: string,
  ttlSec = TTL_SEC,
  opts?: { role: PlatformAdminRole; adminId?: string },
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionClaims = {
    sub: username,
    jti: randomUUID(),
    iat: now,
    exp: now + ttlSec,
    ...(opts ? { role: opts.role } : {}),
    ...(opts?.adminId ? { adminId: opts.adminId } : {}),
  };
  const head = Buffer.from(JSON.stringify(HEADER)).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

export function verifySession(token: string | undefined, secret: string): SessionClaims | null {
  if (!token || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [head, body, sig] = parts as [string, string, string];
  let header: { alg?: unknown; typ?: unknown };
  try {
    header = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as typeof header;
  } catch {
    return null;
  }
  if (header.alg !== "HS256" || header.typ !== "admin-session") return null;
  const expected = createHmac("sha256", secret).update(`${head}.${body}`).digest();
  const actual = Buffer.from(sig, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  let claims: SessionClaims;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionClaims;
  } catch {
    return null;
  }
  if (!claims.sub || typeof claims.exp !== "number" || claims.exp <= Math.floor(Date.now() / 1000)) {
    return null;
  }
  if (claims.role !== undefined && !PLATFORM_ADMIN_ROLES.includes(claims.role)) return null;
  if (claims.adminId !== undefined && (typeof claims.adminId !== "string" || claims.adminId === "")) {
    return null;
  }
  return claims;
}
