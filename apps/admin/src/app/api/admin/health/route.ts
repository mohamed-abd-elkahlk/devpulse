import "server-only";
import { jsonResponse, requestIdFrom, requireSession } from "@/lib/server/proxy";

export const runtime = "nodejs";

async function probe(baseUrl: string, requestId: string): Promise<{ live: boolean; ready: boolean }> {
  const check = async (path: string): Promise<boolean> => {
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        headers: { "x-request-id": requestId },
        signal: AbortSignal.timeout(2000),
        cache: "no-store",
      });
      return res.ok;
    } catch {
      return false;
    }
  };
  const [live, ready] = await Promise.all([check("/healthz"), check("/readyz")]);
  return { live, ready };
}

export async function GET(req: Request): Promise<Response> {
  const session = requireSession(req);
  if (!session.ok) return session.response;
  const targets: Array<[string, string]> = [
    ["core-api", session.env.coreApiUrl],
    ["job-queue", session.env.jobqueueUrl],
    ["webhook-api", session.env.webhookUrl],
  ];
  const requestId = requestIdFrom(req);
  const services = await Promise.all(
    targets.map(async ([name, url]) => ({ name, ...(await probe(url, requestId)) })),
  );
  return jsonResponse(200, { services });
}
