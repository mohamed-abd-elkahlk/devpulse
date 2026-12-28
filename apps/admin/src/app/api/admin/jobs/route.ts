import "server-only";
import { proxyJson, requestIdFrom, requireSession } from "@/lib/server/proxy";

export const runtime = "nodejs";

export async function GET(req: Request): Promise<Response> {
  const session = requireSession(req);
  if (!session.ok) return session.response;
  const search = new URL(req.url).search;
  return proxyJson(session.env, session.env.jobqueueUrl, `/jobs${search}`, { requestId: requestIdFrom(req) });
}
