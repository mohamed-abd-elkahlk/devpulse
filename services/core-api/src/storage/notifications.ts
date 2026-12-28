import type { Db } from "./db.js";
import { parsePrefs, prefsAllow } from "../lib/notifyPrefs.js";

/**
 * Inbox writes live in the storage layer beside the activity log: callers
 * record notifications inside the mutation's transaction (same rule as jobs
 * and activity), so the inbox can never diverge from committed state.
 * Dedupe per user (first type wins — callers order mentions first when they
 * want precedence) and never notify the actor about their own action.
 */
export interface NotificationInput {
  userId: string;
  type: string;
  projectId: string;
  issueId: string | null;
  actorId: string | null;
  issueNumber: number | null;
  message: string;
}

export async function recordNotifications(
  db: Db,
  inputs: NotificationInput[],
): Promise<number> {
  const byUser = new Map<string, NotificationInput>();
  for (const input of inputs) {
    if (input.actorId !== null && input.userId === input.actorId) continue;
    if (!byUser.has(input.userId)) byUser.set(input.userId, input);
  }
  // Preference gate (Step 7l): per-type toggles suppress inbox rows too.
  // Quiet hours do NOT suppress inbox rows (email-only gate in lib/jobs).
  const prefsByUser = new Map<string, ReturnType<typeof parsePrefs>>();
  for (const userId of byUser.keys()) {
    const u = await db.user.findUnique({
      where: { id: userId },
      select: { notificationPrefs: true },
    });
    prefsByUser.set(userId, parsePrefs(u?.notificationPrefs));
  }
  let created = 0;
  for (const input of byUser.values()) {
    if (!prefsAllow(prefsByUser.get(input.userId) ?? {}, input.type)) continue;
    await db.notification.create({ data: input });
    created += 1;
  }
  return created;
}

/** Idempotent self-watch (reporter/assignee auto-watch + explicit watch). */
export async function addWatcher(db: Db, issueId: string, userId: string): Promise<void> {
  await db.issueWatcher.upsert({
    where: { issueId_userId: { issueId, userId } },
    create: { issueId, userId },
    update: {},
  });
}
