import "server-only";
import { SESSION_COOKIE } from "@/lib/server/session";

export const runtime = "nodejs";

export async function POST(): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: {
      "cache-control": "no-store",
      "set-cookie": `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0`,
    },
  });
}
