import "server-only";
import { jsonResponse, requireSession } from "@/lib/server/proxy";

export const runtime = "nodejs";

export async function GET(req: Request): Promise<Response> {
  const session = requireSession(req);
  if (!session.ok) return session.response;
  return jsonResponse(200, {
    user: session.username,
    role: session.role,
    adminId: session.adminId,
  });
}
