import type { FastifyInstance } from "fastify";
import type { AutomationRule, PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_TRIGGERS,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
} from "@devpulse/shared-types";
import type { Config } from "../../config.js";
import {
  getProjectRole,
  hasPermission,
  requireMembership,
  requirePermission,
} from "../../lib/authz.js";
import { notFound, validationError } from "../../lib/errors.js";
import { cursorWhere, decodeCursor, encodeCursor, parseLimit } from "../../lib/pagination.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import type { AutomationAction, AutomationConditions } from "../../lib/automation.js";

/**
 * Automation rule definitions + run history (Step 7g). Execution lives in
 * lib/automation.ts (synchronous, best-effort, runs recorded). Writes need
 * `project.update`; referenced users/labels are validated at save time and
 * re-validated at apply time.
 */

const conditionsSchema = z
  .object({
    status: z.enum(ISSUE_STATUSES).optional(),
    priority: z.enum(ISSUE_PRIORITIES).optional(),
    assigneeId: z.string().uuid().optional(),
    labelId: z.string().uuid().optional(),
  })
  .strict();
const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("assign"), userId: z.string().uuid() }).strict(),
  z.object({ type: z.literal("set_priority"), priority: z.enum(ISSUE_PRIORITIES) }).strict(),
  z.object({ type: z.literal("set_status"), status: z.enum(ISSUE_STATUSES) }).strict(),
  z.object({ type: z.literal("add_label"), labelId: z.string().uuid() }).strict(),
]);
const createRuleSchema = z
  .object({
    name: z.string().min(1).max(100),
    trigger: z.enum(AUTOMATION_TRIGGERS),
    conditions: conditionsSchema.default({}),
    actions: z.array(actionSchema).min(1).max(5),
    enabled: z.boolean().default(true),
  })
  .strict();
const patchRuleSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    trigger: z.enum(AUTOMATION_TRIGGERS).optional(),
    conditions: conditionsSchema.optional(),
    actions: z.array(actionSchema).min(1).max(5).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

const serializeRule = (r: AutomationRule) => ({
  id: r.id,
  projectId: r.projectId,
  name: r.name,
  trigger: r.trigger,
  conditions: r.conditions,
  actions: r.actions,
  enabled: r.enabled,
  createdById: r.createdById,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

export function registerAutomationRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  const readRole = async (req: { params: { id: string }; userId: string }) => {
    const role = await requireMembership(prisma, req.params.id, req.userId);
    requirePermission(role, "project.read");
    return role;
  };
  const writeRole = async (req: { params: { id: string }; userId: string }) => {
    const role = await requireMembership(prisma, req.params.id, req.userId);
    requirePermission(role, "project.update");
    return role;
  };

  const assertActionRefs = async (projectId: string, actions: AutomationAction[]) => {
    for (const action of actions) {
      if (action.type === "assign") {
        const role = await getProjectRole(prisma, projectId, action.userId);
        if (!role || !hasPermission(role, "issues.update")) {
          throw validationError("assign target must be a project member with an issue-working role");
        }
      }
      if (action.type === "add_label") {
        const label = await prisma.label.findUnique({
          where: { id: action.labelId },
          select: { projectId: true },
        });
        if (!label || label.projectId !== projectId) {
          throw validationError("add_label target must belong to this project");
        }
      }
    }
  };

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/automation-rules",
    base,
    async (req, reply) => {
      await readRole(req);
      const rules = await prisma.automationRule.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ createdAt: "asc" }],
      });
      return reply.send({ items: rules.map(serializeRule) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/automation-rules",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(createRuleSchema, req.body);
      await assertActionRefs(req.params.id, body.actions as AutomationAction[]);
      const created = await prisma.automationRule.create({
        data: {
          projectId: req.params.id,
          name: body.name,
          trigger: body.trigger,
          conditions: body.conditions as unknown as Prisma.InputJsonValue,
          actions: body.actions,
          enabled: body.enabled,
          createdById: req.userId,
        },
      });
      return reply.status(201).send(serializeRule(created));
    },
  );

  app.patch<{ Params: { id: string; ruleId: string } }>(
    "/api/v1/projects/:id/automation-rules/:ruleId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(patchRuleSchema, req.body);
      const existing = await prisma.automationRule.findFirst({
        where: { id: req.params.ruleId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Automation rule not found");
      if (body.actions !== undefined) {
        await assertActionRefs(req.params.id, body.actions as AutomationAction[]);
      }
      const updated = await prisma.automationRule.update({
        where: { id: existing.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.trigger !== undefined ? { trigger: body.trigger } : {}),
          ...(body.conditions !== undefined
            ? { conditions: body.conditions as unknown as Prisma.InputJsonValue }
            : {}),
          ...(body.actions !== undefined ? { actions: body.actions } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        },
      });
      return reply.send(serializeRule(updated));
    },
  );

  app.delete<{ Params: { id: string; ruleId: string } }>(
    "/api/v1/projects/:id/automation-rules/:ruleId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await prisma.automationRule.findFirst({
        where: { id: req.params.ruleId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Automation rule not found");
      await prisma.automationRule.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/automation-runs",
    base,
    async (req, reply) => {
      await readRole(req);
      const query = req.query as { cursor?: string; limit?: string };
      const limit = parseLimit(query.limit);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const rows = await prisma.automationRun.findMany({
        where: {
          projectId: req.params.id,
          ...(cursor ? cursorWhere(cursor, "desc") : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
      });
      const items = rows.slice(0, limit).map((r) => ({
        id: r.id,
        ruleId: r.ruleId,
        projectId: r.projectId,
        issueId: r.issueId,
        trigger: r.trigger,
        success: r.success,
        error: r.error,
        actionsApplied: r.actionsApplied,
        createdAt: r.createdAt.toISOString(),
      }));
      const last = rows[limit - 1];
      const nextCursor =
        rows.length > limit && last
          ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
          : null;
      return reply.send({ items, nextCursor });
    },
  );
}
