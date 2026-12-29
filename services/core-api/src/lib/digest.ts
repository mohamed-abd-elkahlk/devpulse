import type { PrismaClient } from "../generated/prisma/client.js";
import { enqueueSendEmail } from "./jobs.js";
import { createLogger } from "./logger.js";
import { parsePrefs } from "./notifyPrefs.js";
import { slotKeyFor, zonedParts } from "./timezone.js";

/**
 * Digest mail sweep (Step 7l): users with prefs.digest = daily|weekly get
 * one summary email per local day / ISO week at/after 08:00 their timezone,
 * covering unread inbox notifications since their last digest. The sweep is
 * idempotent per slot (lastDigestAt + dedupe key), reentrancy-guarded, and
 * runs every 15 minutes from server.ts. Quiet hours do not delay digests
 * (the 08:00 local send time is the user's chosen slot; opt out via prefs).
 */

const logger = createLogger({ service: "core-api" });
const DIGEST_HOUR = 8;

let sweepInFlight = false;

export async function processDueDigests(prisma: PrismaClient, now: Date = new Date()): Promise<number> {
  if (sweepInFlight) return 0;
  sweepInFlight = true;
  try {
    const users = await prisma.user.findMany({
      select: { id: true, email: true, timezone: true, notificationPrefs: true, lastDigestAt: true },
    });
    let sent = 0;
    for (const user of users) {
      const prefs = parsePrefs(user.notificationPrefs);
      const freq = prefs.digest ?? "off";
      if (freq !== "daily" && freq !== "weekly") continue;
      const local = zonedParts(now, user.timezone);
      if (local.hour < DIGEST_HOUR) continue;
      const slot = freq === "daily" ? slotKeyFor(now, user.timezone) : mondaySlot(now, user.timezone);
      const lastSlot = user.lastDigestAt ? slotKeyFor(user.lastDigestAt, user.timezone) : null;
      const lastWeekSlot = user.lastDigestAt ? mondaySlot(user.lastDigestAt, user.timezone) : null;
      if (freq === "daily" && lastSlot === slot) continue;
      if (freq === "weekly" && (local.weekday !== "Mon" || lastWeekSlot === slot)) continue;

      const unread = await prisma.notification.findMany({
        where: {
          userId: user.id,
          readAt: null,
          ...(user.lastDigestAt ? { createdAt: { gt: user.lastDigestAt } } : {}),
        },
        orderBy: [{ createdAt: "desc" }],
        take: 10,
        select: { message: true },
      });
      const since = user.lastDigestAt ?? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      const totalUnread = await prisma.notification.count({
        where: { userId: user.id, readAt: null, createdAt: { gt: since } },
      });
      await prisma.$transaction(async (tx) => {
        if (totalUnread > 0) {
          await enqueueSendEmail(tx, {
            to: user.email,
            subject: `Your DevPulse ${freq} digest: ${totalUnread} unread`,
            body: [
              `You have ${totalUnread} unread notification(s):`,
              ...unread.map((n) => `- ${n.message}`),
              totalUnread > unread.length ? `- …and ${totalUnread - unread.length} more` : "",
            ]
              .filter(Boolean)
              .join("\n"),
            dedupeKey: `send_email:digest:${user.id}:${slot}`,
          });
        }
        await tx.user.update({ where: { id: user.id }, data: { lastDigestAt: now } });
      });
      if (totalUnread > 0) sent++;
    }
    return sent;
  } catch (err) {
    logger.error("digest_sweep_failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return 0;
  } finally {
    sweepInFlight = false;
  }
}

/** Monday-of-week slot key (YYYY-MM-DD in the user's timezone). */
function mondaySlot(date: Date, timezone: string): string {
  const p = zonedParts(date, timezone);
  const dayOffset = { Sun: 6, Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5 }[p.weekday] ?? 0;
  const monday = new Date(Date.UTC(p.year, p.month - 1, p.day - dayOffset));
  const y = monday.getUTCFullYear();
  const m = String(monday.getUTCMonth() + 1).padStart(2, "0");
  const d = String(monday.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
