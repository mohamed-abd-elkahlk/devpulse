import type { Prisma } from "../generated/prisma/client.js";
import { inQuietHours, parsePrefs, prefsAllow } from "./notifyPrefs.js";
import { requestIdField } from "./correlation.js";

/**
 * Why this works (learning piece — transactional enqueue):
 * The queue lives in the SAME Postgres database, so the job INSERT can join
 * the business transaction: either both the issue change AND the job row
 * commit, or neither does (no dual-write window). Prisma schema never declares
 * `jobs` (job-queue owns it); we INSERT with a parameterized tagged template —
 * never string-built SQL — listing only the columns CONTRACTS §3 allows.
 * Removing the INSERT from the caller's $transaction breaks the rollback
 * integration test. dedupe_key + ON CONFLICT makes producer retries safe.
 */
type Tx = Prisma.TransactionClient;

export type NotifyKind = "assigned" | "commented" | "status_changed";

export interface NotifyUserInput {
  userId: string;
  to: string;
  projectId: string;
  issueId: string;
  issueNumber: number;
  issueTitle: string;
  kind: NotifyKind;
  actorId: string | null;
  dedupeKey: string;
}

export async function enqueueNotifyUser(tx: Tx, input: NotifyUserInput): Promise<void> {
  // Preference gate (Step 7l): per-type toggles + quiet hours suppress email.
  const recipient = await tx.user.findUnique({
    where: { id: input.userId },
    select: { notificationPrefs: true, timezone: true },
  });
  if (recipient) {
    const prefs = parsePrefs(recipient.notificationPrefs);
    if (!prefsAllow(prefs, input.kind) || inQuietHours(prefs, recipient.timezone)) return;
  }
  const payload = {
    userId: input.userId,
    to: input.to,
    projectId: input.projectId,
    issueId: input.issueId,
    issueNumber: input.issueNumber,
    issueTitle: input.issueTitle,
    kind: input.kind,
    actorId: input.actorId,
    ...requestIdField(),
  };
  await tx.$executeRaw`
    INSERT INTO jobs (type, payload, run_at, max_attempts, dedupe_key)
    VALUES ('notify_user', ${JSON.stringify(payload)}::jsonb, now(), 5, ${input.dedupeKey})
    ON CONFLICT (dedupe_key) DO NOTHING`;
}

export interface NotifyTeamInput {
  projectId: string;
  issueId: string;
  externalId: string;
  message: string;
  recipients: { userId: string; email: string }[];
  dedupeKey: string;
}

export async function enqueueNotifyTeam(tx: Tx, input: NotifyTeamInput): Promise<void> {
  // GitHub team mail maps to the "updated" preference + quiet hours.
  const recipients: typeof input.recipients = [];
  for (const r of input.recipients) {
    const recipient = await tx.user.findUnique({
      where: { id: r.userId },
      select: { notificationPrefs: true, timezone: true },
    });
    if (!recipient) {
      recipients.push(r);
      continue;
    }
    const prefs = parsePrefs(recipient.notificationPrefs);
    if (prefsAllow(prefs, "updated") && !inQuietHours(prefs, recipient.timezone)) {
      recipients.push(r);
    }
  }
  if (recipients.length === 0) return;
  const payload = {
    projectId: input.projectId,
    issueId: input.issueId,
    externalId: input.externalId,
    message: input.message,
    recipients,
    ...requestIdField(),
  };
  await tx.$executeRaw`
    INSERT INTO jobs (type, payload, run_at, max_attempts, dedupe_key)
    VALUES ('notify_team', ${JSON.stringify(payload)}::jsonb, now(), 5, ${input.dedupeKey})
    ON CONFLICT (dedupe_key) DO NOTHING`;
}

export interface SendEmailInput {
  to: string;
  subject: string;
  body: string;
  dedupeKey: string;
}

/** Generic rendered mail (first producer: project invitations). */
export async function enqueueSendEmail(tx: Tx, input: SendEmailInput): Promise<void> {
  const payload = { to: input.to, subject: input.subject, body: input.body, ...requestIdField() };
  await tx.$executeRaw`
    INSERT INTO jobs (type, payload, run_at, max_attempts, dedupe_key)
    VALUES ('send_email', ${JSON.stringify(payload)}::jsonb, now(), 5, ${input.dedupeKey})
    ON CONFLICT (dedupe_key) DO NOTHING`;
}

export const dedupeAssigned = (issueId: string, userId: string, updatedAt: Date): string =>
  `notify:issue:${issueId}:assigned:${userId}:${updatedAt.toISOString()}`;
export const dedupeStatus = (issueId: string, userId: string, updatedAt: Date): string =>
  `notify:issue:${issueId}:status:${userId}:${updatedAt.toISOString()}`;
export const dedupeComment = (commentId: string, userId: string): string =>
  `notify:comment:${commentId}:${userId}`;
export const dedupeNotifyTeam = (externalId: string, action: string, occurredAt: string): string =>
  `notify_team:gh:${externalId}:${action}:${occurredAt}`;
