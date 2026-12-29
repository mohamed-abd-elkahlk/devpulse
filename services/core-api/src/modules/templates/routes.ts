import { issueKeyFor } from "../../lib/issueKeys.js";
import type { FastifyInstance } from "fastify";
import type { IssuePriority, IssueTemplate, PrismaClient, RecurringIssueRule } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import { ISSUE_PRIORITIES, RECURRENCES } from "@devpulse/shared-types";
import type { Config } from "../../config.js";
import {
  getProjectRole,
  hasPermission,
  requireMembership,
  requirePermission,
} from "../../lib/authz.js";
import { conflict, notFound, validationError } from "../../lib/errors.js";
import { copyProjectSettings } from "../../lib/copySettings.js";
import { computeNextRunAt, processDueRecurringRule } from "../../lib/recurring.js";
import { serializeIssue } from "../../lib/serialize.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { recordActivity } from "../../storage/activity.js";
import { assertValidIssueType, validateCustomValues } from "../issues/routes.js";

/**
 * Issue templates, copy-settings, and recurring-issue rules (Step 7g).
 * Template CRUD + instantiate need maintainer (templates) / creator
 * (instantiate) permissions mirroring issues; recurring validation mirrors
 * issue creation (assignee must be an issue-working member, labels/type
 * must belong to the project, custom values validated by kind).
 */

const prioritySchema = z.enum(ISSUE_PRIORITIES);
const labelIdsSchema = z.array(z.string().uuid()).max(20).default([]);
const customValuesSchema = z.record(z.string(), z.unknown()).default({});

const templateCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    title: z.string().min(1).max(200),
    description: z.string().max(10_000).default(""),
    priority: prioritySchema.default("none"),
    estimate: z.number().int().min(0).max(10_000).nullable().optional(),
    issueTypeId: z.string().uuid().nullable().optional(),
    labelIds: labelIdsSchema,
    customValues: customValuesSchema,
  })
  .strict();
const templatePatchSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    title: z.string().min(1).max(200).optional(),
    description: z.string().max(10_000).optional(),
    priority: prioritySchema.optional(),
    estimate: z.number().int().min(0).max(10_000).nullable().optional(),
    issueTypeId: z.string().uuid().nullable().optional(),
    labelIds: z.array(z.string().uuid()).max(20).optional(),
    customValues: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const serializeTemplate = (t: IssueTemplate) => ({
  id: t.id,
  projectId: t.projectId,
  name: t.name,
  title: t.title,
  description: t.description,
  priority: t.priority,
  estimate: t.estimate,
  issueTypeId: t.issueTypeId,
  labelIds: t.labelIds,
  customValues: t.customValues,
  createdById: t.createdById,
  createdAt: t.createdAt.toISOString(),
  updatedAt: t.updatedAt.toISOString(),
});

const serializeRecurring = (r: RecurringIssueRule) => ({
  id: r.id,
  projectId: r.projectId,
  title: r.title,
  description: r.description,
  priority: r.priority,
  estimate: r.estimate,
  assigneeId: r.assigneeId,
  issueTypeId: r.issueTypeId,
  labelIds: r.labelIds,
  customValues: r.customValues,
  recurrence: r.recurrence,
  timeOfDay: r.timeOfDay,
  timezone: r.timezone,
  enabled: r.enabled,
  nextRunAt: r.nextRunAt.toISOString(),
  lastRunSlot: r.lastRunSlot,
  createdById: r.createdById,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

const timeOfDaySchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "timeOfDay must be HH:MM");

function assertTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw validationError("Invalid timezone");
  }
}

export function registerTemplateRoutes(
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

  const assertLabelsBelong = async (projectId: string, labelIds: string[]): Promise<string[]> => {
    if (labelIds.length === 0) return [];
    const unique = [...new Set(labelIds)];
    const labels = await prisma.label.findMany({
      where: { id: { in: unique }, projectId },
      select: { id: true },
    });
    if (labels.length !== unique.length) {
      throw validationError("labelIds must belong to this project");
    }
    return unique;
  };

  /* ---------- Issue templates ---------- */

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/issue-templates",
    base,
    async (req, reply) => {
      await readRole(req);
      const templates = await prisma.issueTemplate.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ createdAt: "asc" }, { name: "asc" }],
      });
      return reply.send({ items: templates.map(serializeTemplate) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/issue-templates",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(templateCreateSchema, req.body);
      const labelIds = await assertLabelsBelong(req.params.id, body.labelIds ?? []);
      try {
        const created = await prisma.$transaction(async (tx) => {
          await assertValidIssueType(tx, req.params.id, body.issueTypeId ?? null);
          const customValues = await validateCustomValues(
            tx,
            req.params.id,
            body.issueTypeId ?? null,
            body.customValues ?? {},
            {},
          );
          return tx.issueTemplate.create({
            data: {
              projectId: req.params.id,
              name: body.name,
              title: body.title,
              description: body.description,
              priority: body.priority as IssuePriority,
              estimate: body.estimate ?? null,
              issueTypeId: body.issueTypeId ?? null,
              labelIds,
              customValues,
              createdById: req.userId,
            },
          });
        });
        return reply.status(201).send(serializeTemplate(created));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Template name already exists in this project");
        throw err;
      }
    },
  );

  app.patch<{ Params: { id: string; templateId: string } }>(
    "/api/v1/projects/:id/issue-templates/:templateId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(templatePatchSchema, req.body);
      const existing = await prisma.issueTemplate.findFirst({
        where: { id: req.params.templateId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Template not found");
      if (body.labelIds !== undefined) {
        await assertLabelsBelong(req.params.id, body.labelIds);
      }
      try {
        const updated = await prisma.$transaction(async (tx) => {
          if (body.issueTypeId !== undefined) {
            await assertValidIssueType(tx, req.params.id, body.issueTypeId);
          }
          const effectiveType =
            body.issueTypeId !== undefined ? body.issueTypeId : existing.issueTypeId;
          let customValues: Record<string, unknown> | undefined;
          if (body.customValues !== undefined || body.issueTypeId !== undefined) {
            customValues = await validateCustomValues(
              tx,
              req.params.id,
              effectiveType,
              body.customValues,
              (existing.customValues as Record<string, unknown>) ?? {},
            );
          }
          return tx.issueTemplate.update({
            where: { id: existing.id },
            data: {
              ...(body.name !== undefined ? { name: body.name } : {}),
              ...(body.title !== undefined ? { title: body.title } : {}),
              ...(body.description !== undefined ? { description: body.description } : {}),
              ...(body.priority !== undefined ? { priority: body.priority as IssuePriority } : {}),
              ...(body.estimate !== undefined ? { estimate: body.estimate } : {}),
              ...(body.issueTypeId !== undefined ? { issueTypeId: body.issueTypeId } : {}),
              ...(body.labelIds !== undefined ? { labelIds: [...new Set(body.labelIds)] } : {}),
              ...(customValues !== undefined ? { customValues } : {}),
            } as Prisma.IssueTemplateUpdateInput,
          });
        });
        return reply.send(serializeTemplate(updated));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Template name already exists in this project");
        throw err;
      }
    },
  );

  app.delete<{ Params: { id: string; templateId: string } }>(
    "/api/v1/projects/:id/issue-templates/:templateId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await prisma.issueTemplate.findFirst({
        where: { id: req.params.templateId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Template not found");
      await prisma.issueTemplate.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  app.post<{ Params: { id: string; templateId: string } }>(
    "/api/v1/projects/:id/issue-templates/:templateId/instantiate",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "issues.create");
      const body = parseBody(
        z.object({ title: z.string().min(1).max(200).optional() }).strict(),
        req.body ?? {},
      );
      const issue = await prisma.$transaction(async (tx) => {
        const template = await tx.issueTemplate.findFirst({
          where: { id: req.params.templateId, projectId: req.params.id },
        });
        if (!template) throw notFound("Template not found");
        await assertValidIssueType(tx, req.params.id, template.issueTypeId);
        const customValues = await validateCustomValues(
          tx,
          req.params.id,
          template.issueTypeId,
          (template.customValues as Record<string, unknown>) ?? {},
          {},
        );
        const validLabelIds = ((template.labelIds as string[]) ?? []).filter((id) => typeof id === "string");
        const existingLabels = validLabelIds.length
          ? await tx.label.findMany({
              where: { id: { in: validLabelIds }, projectId: req.params.id },
              select: { id: true },
            })
          : [];
        const updated = await tx.project.update({
          where: { id: req.params.id },
          data: { issueCounter: { increment: 1 } },
          select: { issueCounter: true, keyPrefix: true },
        });
        const created = await tx.issue.create({
          data: {
            projectId: req.params.id,
            number: updated.issueCounter,
            issueKey: issueKeyFor(updated.keyPrefix, updated.issueCounter),
            title: body.title ?? template.title,
            description: template.description,
            priority: template.priority,
            estimate: template.estimate,
            issueTypeId: template.issueTypeId,
            customValues,
            reporterId: req.userId,
          },
        });
        if (existingLabels.length > 0) {
          await tx.issueLabel.createMany({
            data: existingLabels.map((l) => ({ issueId: created.id, labelId: l.id })),
            skipDuplicates: true,
          });
        }
        await recordActivity(tx, {
          projectId: req.params.id,
          actorId: req.userId,
          type: "issue.created",
          subjectType: "issue",
          subjectId: created.id,
          metadata: { issueNumber: created.number, templateId: template.id },
        });
        return created;
      });
      const fresh = await prisma.issue.findUnique({
        where: { id: issue.id },
        include: {
          issueLabels: { include: { label: true } },
          reviewers: { select: { userId: true } },
        },
      });
      const current = fresh ?? issue;
      return reply.status(201).send(
        serializeIssue(
          current,
          fresh ? fresh.issueLabels.map((x) => x.label) : [],
          fresh ? fresh.reviewers.map((r) => r.userId) : [],
        ),
      );
    },
  );

  /* ---------- Copy settings from another project ---------- */

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/copy-settings",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(
        z.object({ sourceProjectId: z.string().uuid() }).strict(),
        req.body,
      );
      if (body.sourceProjectId === req.params.id) {
        throw validationError("sourceProjectId must differ from the target project");
      }
      const sourceRole = await requireMembership(prisma, body.sourceProjectId, req.userId);
      requirePermission(sourceRole, "project.read");
      const counts = await prisma.$transaction(async (tx) =>
        copyProjectSettings(tx, body.sourceProjectId, req.params.id),
      );
      return reply.send({ sourceProjectId: body.sourceProjectId, ...counts });
    },
  );

  /* ---------- Recurring issue rules ---------- */

  const recurringCreateSchema = z
    .object({
      title: z.string().min(1).max(200),
      description: z.string().max(10_000).default(""),
      priority: prioritySchema.default("none"),
      estimate: z.number().int().min(0).max(10_000).nullable().optional(),
      assigneeId: z.string().uuid().nullable().optional(),
      issueTypeId: z.string().uuid().nullable().optional(),
      labelIds: labelIdsSchema,
      customValues: customValuesSchema,
      recurrence: z.enum(RECURRENCES),
      timeOfDay: timeOfDaySchema.default("09:00"),
      timezone: z.string().min(1).max(64).default("UTC"),
      enabled: z.boolean().default(true),
    })
    .strict();
  const recurringPatchSchema = z
    .object({
      title: z.string().min(1).max(200).optional(),
      description: z.string().max(10_000).optional(),
      priority: prioritySchema.optional(),
      estimate: z.number().int().min(0).max(10_000).nullable().optional(),
      assigneeId: z.string().uuid().nullable().optional(),
      issueTypeId: z.string().uuid().nullable().optional(),
      labelIds: z.array(z.string().uuid()).max(20).optional(),
      customValues: z.record(z.string(), z.unknown()).optional(),
      recurrence: z.enum(RECURRENCES).optional(),
      timeOfDay: timeOfDaySchema.optional(),
      timezone: z.string().min(1).max(64).optional(),
      enabled: z.boolean().optional(),
    })
    .strict();

  const assertAssigneeWorks = async (projectId: string, assigneeId: string | null | undefined) => {
    if (!assigneeId) return;
    const role = await getProjectRole(prisma, projectId, assigneeId);
    if (!role || !hasPermission(role, "issues.update")) {
      throw validationError("assigneeId must be a project member with an issue-working role");
    }
  };

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/recurring-rules",
    base,
    async (req, reply) => {
      await readRole(req);
      const rules = await prisma.recurringIssueRule.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ createdAt: "asc" }],
      });
      return reply.send({ items: rules.map(serializeRecurring) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/recurring-rules",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(recurringCreateSchema, req.body);
      const timeOfDay = body.timeOfDay ?? "09:00";
      const timezone = body.timezone ?? "UTC";
      assertTimezone(timezone);
      await assertAssigneeWorks(req.params.id, body.assigneeId ?? null);
      const labelIds = await assertLabelsBelong(req.params.id, body.labelIds ?? []);
      const created = await prisma.$transaction(async (tx) => {
        await assertValidIssueType(tx, req.params.id, body.issueTypeId ?? null);
        const customValues = await validateCustomValues(
          tx,
          req.params.id,
          body.issueTypeId ?? null,
          body.customValues ?? {},
          {},
        );
        const shape = { recurrence: body.recurrence, timeOfDay, timezone };
        return tx.recurringIssueRule.create({
          data: {
            projectId: req.params.id,
            title: body.title,
            description: body.description,
            priority: body.priority as IssuePriority,
            estimate: body.estimate ?? null,
            assigneeId: body.assigneeId ?? null,
            issueTypeId: body.issueTypeId ?? null,
            labelIds,
            customValues,
            recurrence: body.recurrence,
            timeOfDay,
            timezone,
            enabled: body.enabled,
            nextRunAt: computeNextRunAt(shape, new Date()),
            createdById: req.userId,
          },
        });
      });
      return reply.status(201).send(serializeRecurring(created));
    },
  );

  app.patch<{ Params: { id: string; ruleId: string } }>(
    "/api/v1/projects/:id/recurring-rules/:ruleId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(recurringPatchSchema, req.body);
      const existing = await prisma.recurringIssueRule.findFirst({
        where: { id: req.params.ruleId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Recurring rule not found");
      if (body.timezone !== undefined) assertTimezone(body.timezone);
      if (body.assigneeId !== undefined) {
        await assertAssigneeWorks(req.params.id, body.assigneeId);
      }
      if (body.labelIds !== undefined) {
        await assertLabelsBelong(req.params.id, body.labelIds);
      }
      const updated = await prisma.$transaction(async (tx) => {
        if (body.issueTypeId !== undefined) {
          await assertValidIssueType(tx, req.params.id, body.issueTypeId);
        }
        const effectiveType =
          body.issueTypeId !== undefined ? body.issueTypeId : existing.issueTypeId;
        let customValues: Record<string, unknown> | undefined;
        if (body.customValues !== undefined || body.issueTypeId !== undefined) {
          customValues = await validateCustomValues(
            tx,
            req.params.id,
            effectiveType,
            body.customValues,
            (existing.customValues as Record<string, unknown>) ?? {},
          );
        }
        const scheduleChanged =
          body.recurrence !== undefined || body.timeOfDay !== undefined || body.timezone !== undefined;
        const shape = {
          recurrence: body.recurrence ?? existing.recurrence,
          timeOfDay: body.timeOfDay ?? existing.timeOfDay,
          timezone: body.timezone ?? existing.timezone,
        };
        return tx.recurringIssueRule.update({
          where: { id: existing.id },
          data: {
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.description !== undefined ? { description: body.description } : {}),
            ...(body.priority !== undefined ? { priority: body.priority as IssuePriority } : {}),
            ...(body.estimate !== undefined ? { estimate: body.estimate } : {}),
            ...(body.assigneeId !== undefined ? { assigneeId: body.assigneeId } : {}),
            ...(body.issueTypeId !== undefined ? { issueTypeId: body.issueTypeId } : {}),
            ...(body.labelIds !== undefined ? { labelIds: [...new Set(body.labelIds)] } : {}),
            ...(customValues !== undefined ? { customValues } : {}),
            ...(body.recurrence !== undefined ? { recurrence: body.recurrence } : {}),
            ...(body.timeOfDay !== undefined ? { timeOfDay: body.timeOfDay } : {}),
            ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
            ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
            ...(scheduleChanged ? { nextRunAt: computeNextRunAt(shape, new Date()) } : {}),
          } as Prisma.RecurringIssueRuleUpdateInput,
        });
      });
      return reply.send(serializeRecurring(updated));
    },
  );

  app.delete<{ Params: { id: string; ruleId: string } }>(
    "/api/v1/projects/:id/recurring-rules/:ruleId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await prisma.recurringIssueRule.findFirst({
        where: { id: req.params.ruleId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Recurring rule not found");
      await prisma.recurringIssueRule.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  app.post<{ Params: { id: string; ruleId: string } }>(
    "/api/v1/projects/:id/recurring-rules/:ruleId/run-due",
    base,
    async (req, reply) => {
      await writeRole(req);
      const rule = await prisma.recurringIssueRule.findFirst({
        where: { id: req.params.ruleId, projectId: req.params.id },
      });
      if (!rule) throw notFound("Recurring rule not found");
      const result = await processDueRecurringRule(prisma, rule, new Date());
      return reply.send({ ran: result.ran, issueId: result.issueId ?? null });
    },
  );
}
