import "server-only";
import {
  proxyJson,
  recordAdminAudit,
  requestIdFrom,
  requireCsrf,
  requireRole,
  requireSession,
} from "@/lib/server/proxy";

export const runtime = "nodejs";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = requireSession(req);
  if (!session.ok) return session.response;
  const role = requireRole(session, "operator");
  if (role) return role;
  const csrf = requireCsrf(req);
  if (csrf) return csrf;
  const { id } = await params;
  const requestId = requestIdFrom(req);
  const response = await proxyJson(
    session.env,
    session.env.webhookUrl,
    `/events/${encodeURIComponent(id)}/reprocess`,
    { method: "POST", requestId },
  );
  await recordAdminAudit(session, "event.reprocess", "webhook_event", id, {
    outcome: response.status < 300 ? "ok" : "error",
    status: response.status,
  }, requestId);
  return response;
}
