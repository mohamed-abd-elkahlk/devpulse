import { createHmac } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client.js";
import { Prisma } from "../generated/prisma/client.js";
import { createLogger } from "./logger.js";

/**
 * Outgoing webhook delivery (Step 7h). Events are enqueued inside the
 * originating mutation's transaction (delivery rows, like jobs/notifications);
 * a 10s sweep in server.ts delivers them with HMAC-SHA256 signatures and
 * exponential backoff (dead after 5 attempts). Delivery runs in core-api
 * (not job-queue) so HTTPS targets work with the platform fetch and no new
 * inter-service token is needed; the sweep is reentrancy-guarded and rows
 * are claimed atomically, so multi-instance overlap cannot double-send a
 * row (a racing claim simply loses).
 */

const logger = createLogger({ service: "core-api" });
const MAX_ATTEMPTS = 5;

export async function enqueueWebhookDeliveries(
  tx: Prisma.TransactionClient,
  projectId: string,
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const subs = await tx.webhookSubscription.findMany({
    where: { projectId, enabled: true },
    select: { id: true, events: true },
  });
  for (const sub of subs) {
    const events = (sub.events as string[] | null) ?? [];
    if (!events.includes(eventType)) continue;
    await tx.webhookDelivery.create({
      data: { subscriptionId: sub.id, projectId, eventType, payload: payload as Prisma.InputJsonValue },
    });
  }
}

function isBlockedUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return true;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return true;
  const host = url.hostname.toLowerCase();
  if (host === "169.254.169.254" || host === "metadata.google.internal") return true;
  const production = process.env.NODE_ENV === "production";
  if (!production) return false;
  if (host === "localhost" || host.endsWith(".local")) return true;
  const ipv4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

let sweepInFlight = false;

export async function processDueWebhookDeliveries(
  prisma: PrismaClient,
  now: Date = new Date(),
  fetchFn: typeof fetch = fetch,
): Promise<number> {
  if (sweepInFlight) return 0;
  sweepInFlight = true;
  try {
    const due = await prisma.webhookDelivery.findMany({
      where: { status: "queued", nextAttemptAt: { lte: now } },
      orderBy: [{ nextAttemptAt: "asc" }],
      take: 50,
    });
    let processed = 0;
    for (const delivery of due) {
      const claimed = await prisma.webhookDelivery.updateMany({
        where: { id: delivery.id, status: "queued" },
        data: { status: "delivering" },
      });
      if (claimed.count === 0) continue;
      processed++;
      const sub = await prisma.webhookSubscription.findUnique({
        where: { id: delivery.subscriptionId },
        select: { url: true, secret: true, enabled: true },
      });
      const fail = async (error: string, statusCode?: number) => {
        const attempts = delivery.attempts + 1;
        const dead = attempts >= MAX_ATTEMPTS;
        await prisma.webhookDelivery.update({
          where: { id: delivery.id },
          data: {
            status: dead ? "dead" : "queued",
            attempts,
            statusCode: statusCode ?? null,
            error: error.slice(0, 500),
            nextAttemptAt: new Date(now.getTime() + Math.min(30_000 * 2 ** attempts, 15 * 60_000)),
          },
        });
      };
      if (!sub || !sub.enabled) {
        await prisma.webhookDelivery.update({
          where: { id: delivery.id },
          data: { status: "dead", error: "subscription gone or disabled" },
        });
        continue;
      }
      if (isBlockedUrl(sub.url)) {
        await prisma.webhookDelivery.update({
          where: { id: delivery.id },
          data: { status: "dead", error: "blocked_url" },
        });
        continue;
      }
      const body = JSON.stringify(delivery.payload);
      const signature = createHmac("sha256", sub.secret).update(body).digest("hex");
      try {
        const res = await fetchFn(sub.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-devpulse-event": delivery.eventType,
            "x-devpulse-delivery": delivery.id,
            "x-devpulse-signature": `sha256=${signature}`,
          },
          body,
          signal: AbortSignal.timeout(10_000),
        });
        if (res.status >= 200 && res.status < 300) {
          await prisma.webhookDelivery.update({
            where: { id: delivery.id },
            data: { status: "succeeded", attempts: delivery.attempts + 1, statusCode: res.status, error: null },
          });
        } else {
          await fail(`HTTP ${res.status}`, res.status);
        }
      } catch (err) {
        await fail(err instanceof Error ? err.message : String(err));
      }
    }
    return processed;
  } catch (err) {
    logger.error("webhook_sweep_failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return 0;
  } finally {
    sweepInFlight = false;
  }
}
