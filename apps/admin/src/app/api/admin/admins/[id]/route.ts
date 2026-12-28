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

const patchSchema = z
  .object({
    role: z.enum(["viewer", "operator", "platform_admin"]).optional(),
    disabled: z.boolean().optional(),
    displayName: z.string().max(100).nullable().optional(),
    password: z.string().min(12).max(128).optional(),
  })
  .strict()
  .refine(
    (b) =>
      b.role !== undefined ||
      b.disabled !== undefined ||
      b.displayName !== undefined ||
      b.password !== undefined,
    { message: "Nothing to update" },
  );

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = requireSession(req);
  if (!session.ok) return session.response;
  const role = requireRole(session, "platform_admin");
  if (role) return role;
  const csrf = requireCsrf(req);
  if (csrf) return csrf;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return errorResponse(400, "VALIDATION_ERROR", "Invalid admin payload");
  }
  const { id } = await params;
  // Audit row is written in core-api's patch transaction.
  return proxyJson(
    session.env,
    session.env.coreApiUrl,
    `/internal/v1/platform-admins/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      requestId: requestIdFrom(req),
      body: {
        actor: { adminId: session.adminId, username: session.username },
        ...parsed.data,
      },
    },
  );
}
