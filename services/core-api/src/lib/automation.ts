import type { PrismaClient } from "../generated/prisma/client.js";
import { getProjectRole, hasPermission } from "./authz.js";
import { createLogger } from "./logger.js";

/**
 * Automation rules engine (Step 7g): after an issue mutation commits,
 * matching rules fire synchronously (best-effort — a failing rule never
 * fails the originating request) and every attempt writes an
 * AutomationRun row (success + applied actions, or the error). Conditions
 * are equals-matches on status/priority/assigneeId and contains-match on
 * labelId. Actions re-validate membership/label ownership at apply time,
 * so a rule whose target left the project degrades to a recorded failure
 * instead of an invalid write.
 */

export interface AutomationConditions {
  status?: string;
  priority?: string;
  assigneeId?: string;
  labelId?: string;
}

export type AutomationAction =
  | { type: "assign"; userId: string }
  | { type: "set_priority"; priority: string }
  | { type: "set_status"; status: string }
  | { type: "add_label"; labelId: string };

const logger = createLogger({ service: "core-api" });

export async function runAutomationRules(
  prisma: PrismaClient,
  trigger: string,
  projectId: string,
  issueId: string,
): Promise<void> {
  let rules: Array<{ id: string; conditions: unknown; actions: unknown }>;
  try {
    rules = await prisma.automationRule.findMany({
      where: { projectId, trigger, enabled: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, conditions: true, actions: true },
    });
  } catch (err) {
    logger.error("automation_rules_load_failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  for (const rule of rules) {
    const applied: string[] = [];
    try {
      const matched = await prisma.$transaction(async (tx) => {
        const issue = await tx.issue.findUnique({
          where: { id: issueId },
          select: { id: true, status: true, priority: true, assigneeId: true },
        });
        if (!issue) return false;
        const conditions = (rule.conditions ?? {}) as AutomationConditions;
        if (conditions.status !== undefined && issue.status !== conditions.status) return false;
        if (conditions.priority !== undefined && issue.priority !== conditions.priority) return false;
        if (conditions.assigneeId !== undefined && issue.assigneeId !== conditions.assigneeId) return false;
        if (conditions.labelId !== undefined) {
          const has = await tx.issueLabel.findFirst({
            where: { issueId, labelId: conditions.labelId },
            select: { issueId: true },
          });
          if (!has) return false;
        }
        const actions = (rule.actions ?? []) as AutomationAction[];
        for (const action of actions) {
          if (action.type === "assign") {
            const role = await getProjectRole(tx, projectId, action.userId);
            if (!role || !hasPermission(role, "issues.update")) {
              throw new Error(`assignee ${action.userId} cannot work issues in this project`);
            }
            await tx.issue.update({ where: { id: issueId }, data: { assigneeId: action.userId } });
            applied.push(`assign:${action.userId}`);
          } else if (action.type === "set_priority") {
            await tx.issue.update({
              where: { id: issueId },
              data: { priority: action.priority as never },
            });
            applied.push(`set_priority:${action.priority}`);
          } else if (action.type === "set_status") {
            await tx.issue.update({
              where: { id: issueId },
              data: { status: action.status as never },
            });
            applied.push(`set_status:${action.status}`);
          } else if (action.type === "add_label") {
            const label = await tx.label.findUnique({
              where: { id: action.labelId },
              select: { projectId: true },
            });
            if (!label || label.projectId !== projectId) {
              throw new Error(`label ${action.labelId} does not belong to this project`);
            }
            await tx.issueLabel.createMany({
              data: [{ issueId, labelId: action.labelId }],
              skipDuplicates: true,
            });
            applied.push(`add_label:${action.labelId}`);
          }
        }
        return true;
      });
      if (!matched) continue;
      await prisma.automationRun.create({
        data: {
          ruleId: rule.id,
          projectId,
          issueId,
          trigger,
          success: true,
          actionsApplied: applied,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("automation_rule_failed", { message, rule_id: rule.id, issue_id: issueId });
      try {
        await prisma.automationRun.create({
          data: {
            ruleId: rule.id,
            projectId,
            issueId,
            trigger,
            success: false,
            error: message.slice(0, 500),
            actionsApplied: applied,
          },
        });
      } catch {
        // run-row write is best-effort too; the originating request already succeeded
      }
    }
  }
}
