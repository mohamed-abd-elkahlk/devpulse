import "server-only";
import { proxyJson, requestIdFrom, requireSession } from "@/lib/server/proxy";

export const runtime = "nodejs";

export async function GET(req: Request): Promise<Response> {
  const session = requireSession(req);
  if (!session.ok) return session.response;
  return proxyJson(session.env, session.env.jobqueueUrl, "/stats", { requestId: requestIdFrom(req) });
}
