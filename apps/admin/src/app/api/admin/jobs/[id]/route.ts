import "server-only";
import { proxyJson, requestIdFrom, requireSession } from "@/lib/server/proxy";

export const runtime = "nodejs";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = requireSession(req);
  if (!session.ok) return session.response;
  const { id } = await params;
  return proxyJson(session.env, session.env.jobqueueUrl, `/jobs/${encodeURIComponent(id)}`, { requestId: requestIdFrom(req) });
}
