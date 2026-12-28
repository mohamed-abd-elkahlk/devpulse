import type { Db } from "./db.js";

/** Storage layer: presence reads/writes (lastSeenAt freshness = online). */

// Skip the write when a heartbeat landed <15s ago — bounds DB churn from
// 30s web pings against a chatty client without affecting the 90s window.
const TOUCH_MIN_INTERVAL_MS = 15_000;

export async function touchPresence(
  db: Db,
  userId: string,
  when: Date = new Date(),
): Promise<Date> {
  const current = await db.user.findUnique({
    where: { id: userId },
    select: { lastSeenAt: true },
  });
  if (
    current?.lastSeenAt &&
    when.getTime() - current.lastSeenAt.getTime() < TOUCH_MIN_INTERVAL_MS
  ) {
    return current.lastSeenAt;
  }
  await db.user.update({ where: { id: userId }, data: { lastSeenAt: when } });
  return when;
}

/** Explicit offline (ws-service last-connection close): clear freshness so the
 *  user reads offline immediately instead of decaying after the window. */
export async function clearPresence(db: Db, userId: string): Promise<void> {
  await db.user.update({ where: { id: userId }, data: { lastSeenAt: null } });
}

export interface ProjectPresenceRow {
  userId: string;
  status: string;
  lastSeenAt: Date | null;
}

/** Presence for project members only — callers must membership-gate first. */
export async function listProjectPresence(
  db: Db,
  projectId: string,
): Promise<ProjectPresenceRow[]> {
  const members = await db.projectMember.findMany({
    where: { projectId },
    orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
    select: {
      userId: true,
      user: { select: { status: true, lastSeenAt: true } },
    },
  });
  return members.map((m) => ({
    userId: m.userId,
    status: m.user?.status ?? "available",
    lastSeenAt: m.user?.lastSeenAt ?? null,
  }));
}
