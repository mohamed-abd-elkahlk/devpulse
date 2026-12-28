import "server-only";
import { timingSafeEqual } from "node:crypto";
import argon2 from "argon2";
import { z } from "zod";
import { getAdminEnv, type AdminEnv } from "@/lib/server/env";
import { clientIp, errorResponse, jsonResponse, requestIdFrom } from "@/lib/server/proxy";
import { loginLimiter } from "@/lib/server/rateLimit";
import {
  PLATFORM_ADMIN_ROLES,
  SESSION_COOKIE,
  signSession,
  type PlatformAdminRole,
} from "@/lib/server/session";

export const runtime = "nodejs";

const schema = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(128),
});

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

interface DbAdmin {
  id: string;
  username: string;
  role: PlatformAdminRole;
}

async function verifyDbAdmin(
  env: AdminEnv,
  username: string,
  password: string,
  requestId: string,
): Promise<DbAdmin | null> {
  const res = await fetch(`${env.coreApiUrl}/internal/v1/platform-admins/auth/verify`, {
    method: "POST",
    headers: {
      "x-internal-token": env.internalToken,
      "content-type": "application/json",
      accept: "application/json",
      "x-request-id": requestId,
    },
    body: JSON.stringify({ username, password }),
    cache: "no-store",
    signal: AbortSignal.timeout(3_000),
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const body = (await res.json().catch(() => null)) as { admin?: DbAdmin } | null;
  const admin = body?.admin;
  if (
    !admin ||
    typeof admin.id !== "string" ||
    typeof admin.username !== "string" ||
    !PLATFORM_ADMIN_ROLES.includes(admin.role)
  ) {
    return null;
  }
  return admin;
}

async function dbAdminCount(env: AdminEnv, requestId: string): Promise<number | null> {
  const res = await fetch(`${env.coreApiUrl}/internal/v1/platform-admins`, {
    headers: { "x-internal-token": env.internalToken, accept: "application/json", "x-request-id": requestId },
    cache: "no-store",
    signal: AbortSignal.timeout(3_000),
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const body = (await res.json().catch(() => null)) as { items?: unknown[] } | null;
  return Array.isArray(body?.items) ? body.items.length : null;
}

function sessionResponse(req: Request, username: string, role: PlatformAdminRole, adminId?: string): Response {
  const host = req.headers.get("host") ?? "";
  const secure =
    process.env.NODE_ENV === "production" &&
    !host.startsWith("localhost") &&
    !host.startsWith("127.0.0.1");
  const env = getAdminEnv();
  const token = signSession(username, env!.sessionSecret, undefined, { role, adminId });
  const response = jsonResponse(200, { user: username, role });
  response.headers.append(
    "set-cookie",
    `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=28800${secure ? "; Secure" : ""}`,
  );
  return response;
}

export async function POST(req: Request): Promise<Response> {
  if (!loginLimiter.check(`login:${clientIp(req)}`, 5, 60_000)) {
    return errorResponse(429, "RATE_LIMITED", "Too many login attempts");
  }
  const env = getAdminEnv();
  if (!env) return errorResponse(500, "INTERNAL", "Admin is not configured");

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(400, "VALIDATION_ERROR", "Username and password are required");
  }
  const { username, password } = parsed.data;
  const requestId = requestIdFrom(req);

  // 1) DB-backed platform admins (slice 2b) — the normal path.
  const dbAdmin = await verifyDbAdmin(env, username, password, requestId);
  if (dbAdmin) {
    return sessionResponse(req, dbAdmin.username, dbAdmin.role, dbAdmin.id);
  }

  // 2) Env bootstrap: only while zero DB admins exist (first-admin setup via
  //    seed or this login + Admins page). Once any DB admin exists the env
  //    credential stops working. If core is unreachable the count is unknown;
  //    the env credential is equally strong, so bootstrap still succeeds —
  //    a definitive list with admins present is what blocks it.
  if (env.username && env.passwordHash) {
    const passwordOk = await argon2.verify(env.passwordHash, password).catch(() => false);
    const usernameOk = safeEqual(username, env.username);
    if (usernameOk && passwordOk) {
      const count = await dbAdminCount(env, requestId);
      if (count === null || count === 0) {
        return sessionResponse(req, env.username, "platform_admin");
      }
    }
  }

  return errorResponse(401, "UNAUTHORIZED", "Invalid credentials");
}
