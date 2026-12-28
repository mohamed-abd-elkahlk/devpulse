import "server-only";
import { z } from "zod";
import {
  errorResponse,
  proxyJson,
  requestIdFrom,
  requireCsrf,
  requireRole,
  requireSession,
} from "@/lib/server/proxy";

export const runtime = "nodejs";

const createSchema = z
  .object({
    username: z
      .string()
      .min(3)
      .max(50)
      .regex(/^[a-z0-9._-]+$/),
    password: z.string().min(12).max(128),
    role: z.enum(["viewer", "operator", "platform_admin"]).default("viewer"),
    displayName: z.string().max(100).nullable().optional(),
  })
  .strict();

export async function GET(req: Request): Promise<Response> {
  const session = requireSession(req);
  if (!session.ok) return session.response;
  const role = requireRole(session, "platform_admin");
  if (role) return role;
  return proxyJson(session.env, session.env.coreApiUrl, "/internal/v1/platform-admins", { requestId: requestIdFrom(req) });
}

export async function POST(req: Request): Promise<Response> {
  const session = requireSession(req);
  if (!session.ok) return session.response;
  const role = requireRole(session, "platform_admin");
  if (role) return role;
  const csrf = requireCsrf(req);
  if (csrf) return csrf;
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return errorResponse(400, "VALIDATION_ERROR", "Invalid admin payload");
  }
  // Audit row is written in core-api's create transaction.
  return proxyJson(session.env, session.env.coreApiUrl, "/internal/v1/platform-admins", {
    method: "POST",
    requestId: requestIdFrom(req),
    body: {
      actor: { adminId: session.adminId, username: session.username },
      ...parsed.data,
    },
  });
}
