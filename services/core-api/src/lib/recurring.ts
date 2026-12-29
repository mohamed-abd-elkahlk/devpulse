import { issueKeyFor } from "./issueKeys.js";
import type { PrismaClient, RecurringIssueRule } from "../generated/prisma/client.js";
import { Prisma } from "../generated/prisma/client.js";
import { dedupeAssigned, enqueueNotifyUser } from "./jobs.js";
import { createLogger } from "./logger.js";
import { addWatcher, recordNotifications } from "../storage/notifications.js";
import { recordActivity } from "../storage/activity.js";

/**
 * Recurring-issue scheduler (Step 7g). Runs in-process on a 60s timer
 * (server.ts) plus on-demand via the run-due endpoint. Idempotency comes
 * from RecurringIssueRun's unique (ruleId, slot): the run row is created
 * first inside the issue-creation transaction, so restarts and even
 * multi-instance schedulers cannot double-create a slot's issue.
 * Limitation (documented): monthly anchor day can drift after short-month
 * clamping (Jan 31 → Feb 28 → Mar 28).
 */

const logger = createLogger({ service: "core-api" });

import { zonedParts, slotKeyFor } from "./timezone.js";
export { slotKeyFor };

function tzOffsetMs(timezone: string, utcGuess: Date): number {
  const p = zonedParts(utcGuess, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
  return asUtc - Math.floor(utcGuess.getTime() / 60000) * 60000;
}

function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let result = guess - tzOffsetMs(timezone, new Date(guess));
  const refined = guess - tzOffsetMs(timezone, new Date(result));
  if (refined !== result) result = refined;
  return new Date(result);
}

function addDays(year: number, month: number, day: number, delta: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + delta));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Next instant strictly after `from` matching the recurrence at timeOfDay in timezone. */
export function computeNextRunAt(
  rule: { recurrence: string; timeOfDay: string; timezone: string },
  from: Date,
): Date {
  const [rawHour, rawMinute] = rule.timeOfDay.split(":").map(Number);
  const hour = rawHour ?? 9;
  const minute = rawMinute ?? 0;
  const start = zonedParts(from, rule.timezone);

  if (rule.recurrence === "monthly") {
    const anchorDay = start.day;
    for (let add = 0; add <= 1; add++) {
      const monthDate = new Date(Date.UTC(start.year, start.month - 1 + add, 1));
      const y = monthDate.getUTCFullYear();
      const m = monthDate.getUTCMonth() + 1;
      const candidate = zonedTimeToUtc(y, m, Math.min(anchorDay, daysInMonth(y, m)), hour, minute, rule.timezone);
      if (candidate.getTime() > from.getTime()) return candidate;
    }
  }

  let { year, month, day } = start;
  for (let i = 0; i < 10; i++) {
    const candidate = zonedTimeToUtc(year, month, day, hour, minute, rule.timezone);
    const weekday = zonedParts(candidate, rule.timezone).weekday;
    const weekend = weekday === "Sat" || weekday === "Sun";
    if (candidate.getTime() > from.getTime() && (rule.recurrence !== "weekdays" || !weekend)) {
      return candidate;
    }
    ({ year, month, day } = addDays(year, month, day, 1));
  }
  return zonedTimeToUtc(year, month, day, hour, minute, rule.timezone);
}

export async function processDueRecurringRule(
  prisma: PrismaClient,
  rule: RecurringIssueRule,
  now: Date = new Date(),
): Promise<{ ran: boolean; issueId?: string }> {
  if (!rule.enabled || rule.nextRunAt.getTime() > now.getTime()) return { ran: false };
  const slot = slotKeyFor(rule.nextRunAt, rule.timezone);
  const nextRunAt = computeNextRunAt(rule, rule.nextRunAt);
  const wantedLabelIds = (rule.labelIds as string[] | null) ?? [];

  try {
    const issueId = await prisma.$transaction(async (tx) => {
      const run = await tx.recurringIssueRun.create({
        data: { ruleId: rule.id, slot },
      });
      const labels = wantedLabelIds.length
        ? await tx.label.findMany({
            where: { id: { in: wantedLabelIds }, projectId: rule.projectId },
            select: { id: true },
          })
        : [];
      const updated = await tx.project.update({
        where: { id: rule.projectId },
        data: { issueCounter: { increment: 1 } },
        select: { issueCounter: true, keyPrefix: true },
      });
      const created = await tx.issue.create({
        data: {
          projectId: rule.projectId,
          number: updated.issueCounter,
          issueKey: issueKeyFor(updated.keyPrefix, updated.issueCounter),
          title: rule.title,
          description: rule.description,
          priority: rule.priority,
          estimate: rule.estimate,
          issueTypeId: rule.issueTypeId,
          customValues: rule.customValues as Prisma.InputJsonValue,
          assigneeId: rule.assigneeId,
          reporterId: rule.createdById,
        },
      });
      if (labels.length > 0) {
        await tx.issueLabel.createMany({
          data: labels.map((l) => ({ issueId: created.id, labelId: l.id })),
          skipDuplicates: true,
        });
      }
      await tx.recurringIssueRun.update({ where: { id: run.id }, data: { issueId: created.id } });
      await tx.recurringIssueRule.update({
        where: { id: rule.id },
        data: { nextRunAt, lastRunSlot: slot },
      });
      await addWatcher(tx, created.id, rule.createdById);
      let assigneeEmail: string | null = null;
      if (rule.assigneeId) {
        await addWatcher(tx, created.id, rule.assigneeId);
        const assignee = await tx.user.findUnique({
          where: { id: rule.assigneeId },
          select: { email: true },
        });
        assigneeEmail = assignee?.email ?? null;
        if (rule.assigneeId !== rule.createdById) {
          await recordNotifications(tx, [
            {
              userId: rule.assigneeId,
              type: "assigned",
              projectId: rule.projectId,
              issueId: created.id,
              actorId: rule.createdById,
              issueNumber: created.number,
              message: `You were assigned to issue #${created.number}`,
            },
          ]);
        }
      }
      if (rule.assigneeId && rule.assigneeId !== rule.createdById && assigneeEmail) {
        await enqueueNotifyUser(tx, {
          userId: rule.assigneeId,
          to: assigneeEmail,
          projectId: rule.projectId,
          issueId: created.id,
          issueNumber: created.number,
          issueTitle: created.title,
          kind: "assigned",
          actorId: rule.createdById,
          dedupeKey: dedupeAssigned(created.id, rule.assigneeId, created.updatedAt),
        });
      }
      await recordActivity(tx, {
        projectId: rule.projectId,
        actorId: rule.createdById,
        type: "issue.created",
        subjectType: "issue",
        subjectId: created.id,
        metadata: { issueNumber: created.number, recurringRuleId: rule.id, slot },
      });
      return created.id;
    });
    return { ran: true, issueId };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return { ran: false }; // slot already processed by another run/instance
    }
    throw err;
  }
}

let sweepInFlight = false;

/** Scheduler sweep: process every enabled rule due now (bounded batch). */
export async function processAllDueRecurringRules(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<number> {
  if (sweepInFlight) return 0;
  sweepInFlight = true;
  try {
    const due = await prisma.recurringIssueRule.findMany({
      where: { enabled: true, nextRunAt: { lte: now } },
      orderBy: [{ nextRunAt: "asc" }],
      take: 100,
    });
    let ran = 0;
    for (const rule of due) {
      try {
        const result = await processDueRecurringRule(prisma, rule, now);
        if (result.ran) ran++;
      } catch (err) {
        logger.error("recurring_rule_failed", {
          message: err instanceof Error ? err.message : String(err),
          rule_id: rule.id,
        });
      }
    }
    return ran;
  } finally {
    sweepInFlight = false;
  }
}
