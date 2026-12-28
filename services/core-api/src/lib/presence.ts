/** Presence window: a user is "online" when lastSeenAt is within this age.
 *  Web heartbeats every 30s while a project room is open; ws-service drops
 *  dead sockets after a 60s pong timeout — 90s covers both with slack. */
export const PRESENCE_WINDOW_MS = 90_000;

export function isOnline(lastSeenAt: Date | string | null | undefined, now: Date = new Date()): boolean {
  if (!lastSeenAt) return false;
  const seen = lastSeenAt instanceof Date ? lastSeenAt : new Date(lastSeenAt);
  const age = now.getTime() - seen.getTime();
  return age >= 0 && age <= PRESENCE_WINDOW_MS;
}

export function serializePresence(
  row: { userId: string; status: string; lastSeenAt: Date | string | null },
  now: Date = new Date(),
) {
  return {
    userId: row.userId,
    online: isOnline(row.lastSeenAt, now),
    status: row.status,
    lastSeenAt:
      row.lastSeenAt instanceof Date
        ? row.lastSeenAt.toISOString()
        : row.lastSeenAt ?? null,
  };
}
