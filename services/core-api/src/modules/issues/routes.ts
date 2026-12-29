import { issueKeyFor } from "../../lib/issueKeys.js";
import type { FastifyInstance } from "fastify";
import type { Issue, IssueLinkType, IssuePriority, IssueStatus, Label, PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import { ISSUE_LINK_TYPES, ISSUE_PRIORITIES, ISSUE_STATUSES } from "@devpulse/shared-types";
import type { Config } from "../../config.js";
import { makeEvent, publishBestEffort, type EventPublisher } from "../../events/publisher.js";
import {
  getProjectRole,
  hasPermission,
  requireMembership,
  requirePermission,
} from "../../lib/authz.js";
import { conflict, forbidden, notFound, validationError } from "../../lib/errors.js";
import {
  dedupeAssigned,
  dedupeComment,
  dedupeStatus,
  enqueueNotifyUser,
} from "../../lib/jobs.js";
import { cursorWhere, decodeCursor, encodeCursor, parseLimit } from "../../lib/pagination.js";
import { serializeComment, serializeIssue } from "../../lib/serialize.js";
import { parseBody } from "../../lib/validate.js";
import { recordActivity } from "../../storage/activity.js";
import { runAutomationRules } from "../../lib/automation.js";
import { enqueueWebhookDeliveries } from "../../lib/webhooks.js";
import { addWatcher, recordNotifications } from "../../storage/notifications.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

const statusSchema = z.enum(ISSUE_STATUSES);
const prioritySchema = z.enum(ISSUE_PRIORITIES);
const createIssueSchema = z
  .object({
    title: z.string().min(1).max(200),
    description: z.string().max(10_000).default(""),
    status: statusSchema.default("open"),
    priority: prioritySchema.default("none"),
    dueDate: z.string().datetime().nullable().optional(),
    assigneeId: z.string().uuid().nullable().optional(),
    estimate: z.number().int().min(0).max(10_000).nullable().optional(),
    issueTypeId: z.string().uuid().nullable().optional(),
    customValues: z.record(z.string(), z.unknown()).optional(),
    componentId: z.string().uuid().nullable().optional(),
    versionId: z.string().uuid().nullable().optional(),
    affectedVersionIds: z.array(z.string().uuid()).max(20).optional(),
    cycleId: z.string().uuid().nullable().optional(),
    milestoneId: z.string().uuid().nullable().optional(),
    parentId: z.string().uuid().nullable().optional(),
    reviewerIds: z.array(z.string().uuid()).max(20).optional(),
    labelIds: z.array(z.string().uuid()).max(20).optional(),
  })
  .strict();
const patchIssueSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    description: z.string().max(10_000).optional(),
    status: statusSchema.optional(),
    priority: prioritySchema.optional(),
    dueDate: z.string().datetime().nullable().optional(),
    assigneeId: z.string().uuid().nullable().optional(),
    estimate: z.number().int().min(0).max(10_000).nullable().optional(),
    issueTypeId: z.string().uuid().nullable().optional(),
    customValues: z.record(z.string(), z.unknown()).optional(),
    componentId: z.string().uuid().nullable().optional(),
    versionId: z.string().uuid().nullable().optional(),
    affectedVersionIds: z.array(z.string().uuid()).max(20).optional(),
    cycleId: z.string().uuid().nullable().optional(),
    milestoneId: z.string().uuid().nullable().optional(),
    parentId: z.string().uuid().nullable().optional(),
    reviewerIds: z.array(z.string().uuid()).max(20).optional(),
    labelIds: z.array(z.string().uuid()).max(20).optional(),
  })
  .strict();

/** Resolve label ids to this project's labels or 400 (no cross-project refs). */
async function resolveLabels(
  tx: Prisma.TransactionClient,
  projectId: string,
  ids: string[] | undefined,
): Promise<Label[]> {
  if (!ids || ids.length === 0) return [];
  const unique = [...new Set(ids)];
  const labels = await tx.label.findMany({
    where: { id: { in: unique }, projectId },
  });
  if (labels.length !== unique.length) {
    throw validationError("labelIds must belong to this project");
  }
  return labels;
}

/** Sub-issue depth cap: root = depth 1, so at most 2 levels of children. */
const MAX_SUBISSUE_DEPTH = 3;

async function resolveReviewers(
  tx: Prisma.TransactionClient,
  projectId: string,
  ids: string[] | undefined,
): Promise<string[]> {
  if (!ids || ids.length === 0) return [];
  const unique = [...new Set(ids)];
  for (const userId of unique) {
    // Effective role (explicit or workspace baseline) — reviewers just need
    // to be able to see the issue, any member role qualifies.
    const role = await getProjectRole(tx, projectId, userId);
    if (!role) throw validationError("reviewerIds must be project members");
  }
  return unique;
}

async function loadReviewerIds(tx: Prisma.TransactionClient, issueId: string): Promise<string[]> {
  const rows = await tx.issueReviewer.findMany({
    where: { issueId },
    orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
    select: { userId: true },
  });
  return rows.map((r) => r.userId);
}

/** Longest descendant chain below `issueId` (0 = leaf), BFS with a hard cap. */
async function subtreeHeight(tx: Prisma.TransactionClient, issueId: string): Promise<number> {
  let height = 0;
  let frontier = [issueId];
  for (let level = 0; level < 10 && frontier.length > 0; level++) {
    const children = await tx.issue.findMany({
      where: { parentId: { in: frontier } },
      select: { id: true },
    });
    if (children.length === 0) break;
    height++;
    frontier = children.map((c) => c.id);
  }
  return height;
}

/** Parent must be same-project, acyclic, and keep the whole subtree within
 *  MAX_SUBISSUE_DEPTH. `issueId` null on create. */
async function assertValidParent(
  tx: Prisma.TransactionClient,
  projectId: string,
  issueId: string | null,
  parentId: string | null | undefined,
): Promise<void> {
  if (!parentId) return;
  if (issueId && parentId === issueId) {
    throw validationError("An issue cannot be its own parent");
  }
  const parent = await tx.issue.findUnique({
    where: { id: parentId },
    select: { id: true, projectId: true, parentId: true },
  });
  if (!parent || parent.projectId !== projectId) {
    throw validationError("parentId must belong to this project");
  }
  let parentDepth = 1;
  let cursor = parent.parentId;
  const seen = new Set<string>([parent.id]);
  while (cursor) {
    if (issueId && cursor === issueId) {
      throw validationError("parentId would create a cycle");
    }
    if (seen.has(cursor)) break;
    seen.add(cursor);
    parentDepth++;
    const ancestor = await tx.issue.findUnique({
      where: { id: cursor },
      select: { parentId: true },
    });
    cursor = ancestor?.parentId ?? null;
  }
  if (parentDepth >= MAX_SUBISSUE_DEPTH) {
    throw validationError("Maximum sub-issue depth exceeded");
  }
  if (issueId) {
    const height = await subtreeHeight(tx, issueId);
    if (parentDepth + 1 + height > MAX_SUBISSUE_DEPTH) {
      throw validationError("Maximum sub-issue depth exceeded");
    }
  }
}

/** Cycle/milestone assignment must reference this project's planning rows;
 *  assigning into a completed cycle/milestone is a 409. */
async function assertValidCycle(
  tx: Prisma.TransactionClient,
  projectId: string,
  cycleId: string | null | undefined,
): Promise<void> {
  if (!cycleId) return;
  const cycle = await tx.cycle.findUnique({
    where: { id: cycleId },
    select: { projectId: true, completedAt: true },
  });
  if (!cycle || cycle.projectId !== projectId) {
    throw validationError("cycleId must belong to this project");
  }
  if (cycle.completedAt) throw conflict("Cycle already completed");
}

async function assertValidMilestone(
  tx: Prisma.TransactionClient,
  projectId: string,
  milestoneId: string | null | undefined,
): Promise<void> {
  if (!milestoneId) return;
  const milestone = await tx.milestone.findUnique({
    where: { id: milestoneId },
    select: { projectId: true, completedAt: true },
  });
  if (!milestone || milestone.projectId !== projectId) {
    throw validationError("milestoneId must belong to this project");
  }
  if (milestone.completedAt) throw conflict("Milestone already completed");
}

export async function assertValidIssueType(
  tx: Prisma.TransactionClient,
  projectId: string,
  issueTypeId: string | null | undefined,
): Promise<void> {
  if (!issueTypeId) return;
  const t = await tx.projectIssueType.findUnique({
    where: { id: issueTypeId },
    select: { projectId: true },
  });
  if (!t || t.projectId !== projectId) {
    throw validationError("issueTypeId must belong to this project");
  }
}

type CustomValueInput = Record<string, unknown>;

async function normalizeCustomValue(
  tx: Prisma.TransactionClient,
  projectId: string,
  field: { name: string; type: string; options: unknown },
  value: unknown,
): Promise<string | number | boolean | string[]> {
  const bad = () => validationError(`Invalid value for custom field "${field.name}"`);
  switch (field.type) {
    case "text":
      if (typeof value !== "string" || value.length > 5000) throw bad();
      return value;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) throw bad();
      return value;
    case "date": {
      if (typeof value !== "string") throw bad();
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) throw bad();
      return d.toISOString();
    }
    case "select": {
      const options = field.options as string[];
      if (typeof value !== "string" || !options.includes(value)) throw bad();
      return value;
    }
    case "multi_select": {
      const options = field.options as string[];
      if (!Array.isArray(value) || value.length > 20) throw bad();
      if (!value.every((v) => typeof v === "string" && options.includes(v))) throw bad();
      return [...new Set(value as string[])];
    }
    case "user": {
      if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
        throw bad();
      }
      const role = await getProjectRole(tx, projectId, value);
      if (!role) throw validationError(`Custom field "${field.name}" must be a project member`);
      return value;
    }
    case "checkbox":
      if (typeof value !== "boolean") throw bad();
      return value;
    case "url": {
      if (typeof value !== "string" || value.length > 2000) throw bad();
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        throw bad();
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") throw bad();
      return value;
    }
    default:
      throw bad();
  }
}

/**
 * Merge + validate custom values for an issue. Unknown keys and fields not
 * applicable to the effective issue type are 400s; after merging, every
 * required applicable field must have a non-null value. `null` clears a
 * key (subject to required). Returns the normalized object to store.
 */
export async function validateCustomValues(
  tx: Prisma.TransactionClient,
  projectId: string,
  issueTypeId: string | null,
  provided: CustomValueInput | undefined,
  existing: CustomValueInput,
): Promise<Record<string, string | number | boolean | string[]>> {
  const fields = await tx.customField.findMany({ where: { projectId } });
  const byId = new Map(fields.map((f) => [f.id, f]));
  const applicable = (f: (typeof fields)[number]) =>
    f.issueTypeId === null || f.issueTypeId === issueTypeId;
  const merged: Record<string, string | number | boolean | string[]> = {
    ...(existing as Record<string, string | number | boolean | string[]>),
  };
  if (provided) {
    if (Object.keys(provided).length > 50) {
      throw validationError("Too many custom values");
    }
    for (const [key, value] of Object.entries(provided)) {
      const field = byId.get(key);
      if (!field) throw validationError("Unknown custom field");
      if (!applicable(field)) {
        throw validationError(`Custom field "${field.name}" does not apply to this issue type`);
      }
      if (value === null) {
        delete merged[key];
        continue;
      }
      merged[key] = await normalizeCustomValue(tx, projectId, field, value);
    }
  }
  for (const field of fields) {
    if (field.required && applicable(field) && (merged[field.id] === undefined || merged[field.id] === null)) {
      throw validationError(`Missing required custom field: ${field.name}`);
    }
  }
  return merged;
}

async function assertValidComponent(
  tx: Prisma.TransactionClient,
  projectId: string,
  componentId: string | null | undefined,
): Promise<void> {
  if (!componentId) return;
  const c = await tx.component.findUnique({ where: { id: componentId }, select: { projectId: true } });
  if (!c || c.projectId !== projectId) throw validationError("componentId must belong to this project");
}

async function assertValidVersions(
  tx: Prisma.TransactionClient,
  projectId: string,
  versionId: string | null | undefined,
  affectedVersionIds: string[] | undefined,
): Promise<void> {
  const ids = [...new Set([...(versionId ? [versionId] : []), ...(affectedVersionIds ?? [])])];
  if (ids.length === 0) return;
  const rows = await tx.version.findMany({
    where: { id: { in: ids }, projectId },
    select: { id: true },
  });
  if (rows.length !== ids.length) throw validationError("versionId/affectedVersionIds must belong to this project");
}

/** Adding "source blocks target" must not close a blocks cycle:
 *  walks outgoing blocks edges from target; reaching source = cycle. */
async function assertNoBlocksCycle(
  tx: Prisma.TransactionClient,
  sourceId: string,
  targetId: string,
): Promise<void> {
  const seen = new Set<string>([targetId]);
  const queue = [targetId];
  for (let i = 0; i < 1000 && queue.length > 0; i++) {
    const current = queue.shift()!;
    const edges = await tx.issueLink.findMany({
      where: { issueId: current, type: "blocks" },
      select: { linkedIssueId: true },
    });
    for (const edge of edges) {
      if (edge.linkedIssueId === sourceId) {
        throw conflict("Link would create a cycle");
      }
      if (!seen.has(edge.linkedIssueId)) {
        seen.add(edge.linkedIssueId);
        queue.push(edge.linkedIssueId);
      }
    }
  }
}

const createCommentSchema = z
  .object({
    body: z.string().min(1).max(5_000),
    parentId: z.string().uuid().nullable().optional(),
    internal: z.boolean().optional(),
  })
  .strict();

export interface IssueDeps {
  prisma: PrismaClient;
  config: Config;
  publisher: EventPublisher;
}

async function getIssueOr404(prisma: PrismaClient, issueId: string): Promise<Issue> {
  const issue = await prisma.issue.findUnique({ where: { id: issueId } });
  if (!issue) throw notFound("Issue not found");
  return issue;
}

export function registerIssueRoutes(app: FastifyInstance, deps: IssueDeps): void {
  const { prisma, config, publisher } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/issues",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "issues.read");
      const query = req.query as {
        cursor?: string;
        limit?: string;
        status?: string;
        priority?: string;
        labelId?: string;
        componentId?: string;
        versionId?: string;
        dueBefore?: string;
        assigneeId?: string;
        q?: string;
      };
      const limit = parseLimit(query.limit);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      if (query.status !== undefined && !["open", "in_progress", "done"].includes(query.status)) {
        throw validationError("Invalid status filter");
      }
      if (query.priority !== undefined && !prioritySchema.options.includes(query.priority as IssuePriority)) {
        throw validationError("Invalid priority filter");
      }
      if (
        query.labelId !== undefined &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query.labelId)
      ) {
        throw validationError("Invalid labelId filter");
      }
      const dueBefore =
        query.dueBefore !== undefined ? new Date(query.dueBefore) : undefined;
      if (dueBefore !== undefined && Number.isNaN(dueBefore.getTime())) {
        throw validationError("Invalid dueBefore filter");
      }
      if (query.q !== undefined && query.q.length > 100) {
        throw validationError("q must be at most 100 characters");
      }
      const rows = await prisma.issue.findMany({
        where: {
          projectId: req.params.id,
          ...(query.status ? { status: query.status as IssueStatus } : {}),
          ...(query.componentId ? { componentId: query.componentId } : {}),
          ...(query.versionId ? { versionId: query.versionId } : {}),
          ...(query.priority ? { priority: query.priority as IssuePriority } : {}),
          ...(query.labelId ? { issueLabels: { some: { labelId: query.labelId } } } : {}),
          ...(dueBefore ? { dueDate: { lte: dueBefore } } : {}),
          ...(query.assigneeId ? { assigneeId: query.assigneeId } : {}),
          ...(query.q
            ? {
                OR: [
                  { title: { contains: query.q, mode: "insensitive" as const } },
                  { description: { contains: query.q, mode: "insensitive" as const } },
                  { issueKey: { contains: query.q, mode: "insensitive" as const } },
                ],
              }
            : {}),
          ...(cursor ? cursorWhere(cursor, "desc") : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        include: {
          issueLabels: { include: { label: true } },
          reviewers: { select: { userId: true } },
          votes: { select: { userId: true } },
        },
      });
      const items = rows
        .slice(0, limit)
        .map((row) =>
          serializeIssue(row, row.issueLabels.map((x) => x.label), row.reviewers.map((r) => r.userId), {
            count: row.votes.length,
            votedByMe: row.votes.some((v) => v.userId === req.userId),
          }),
        );
      const last = rows[limit - 1];
      const nextCursor =
        rows.length > limit && last
          ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
          : null;
      return reply.send({ items, nextCursor });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/issues",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "issues.create");
      const body = parseBody(createIssueSchema, req.body);
      const { issue, labels, reviewerIds } = await prisma.$transaction(async (tx) => {
        const labels = await resolveLabels(tx, req.params.id, body.labelIds);
        const reviewerIds = await resolveReviewers(tx, req.params.id, body.reviewerIds);
        await assertValidParent(tx, req.params.id, null, body.parentId ?? null);
        await assertValidCycle(tx, req.params.id, body.cycleId ?? null);
        await assertValidMilestone(tx, req.params.id, body.milestoneId ?? null);
        await assertValidComponent(tx, req.params.id, body.componentId ?? null);
        await assertValidVersions(tx, req.params.id, body.versionId ?? null, body.affectedVersionIds);
        await assertValidIssueType(tx, req.params.id, body.issueTypeId ?? null);
        const customValues = await validateCustomValues(
          tx,
          req.params.id,
          body.issueTypeId ?? null,
          body.customValues,
          {},
        );
        let assigneeEmail: string | null = null;
        if (body.assigneeId) {
          const assigneeRole = await getProjectRole(tx, req.params.id, body.assigneeId);
          if (!assigneeRole || !hasPermission(assigneeRole, "issues.update")) {
            throw validationError("assigneeId must be a project member with an issue-working role");
          }
          const assignee = await tx.user.findUniqueOrThrow({ where: { id: body.assigneeId } });
          assigneeEmail = assignee.email;
        }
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
            title: body.title,
            description: body.description,
            status: body.status,
            priority: body.priority,
            dueDate: body.dueDate ? new Date(body.dueDate) : null,
            assigneeId: body.assigneeId ?? null,
            estimate: body.estimate ?? null,
            issueTypeId: body.issueTypeId ?? null,
            customValues,
            componentId: body.componentId ?? null,
            versionId: body.versionId ?? null,
            affectedVersionIds: body.affectedVersionIds ?? [],
            cycleId: body.cycleId ?? null,
            milestoneId: body.milestoneId ?? null,
            parentId: body.parentId ?? null,
            reporterId: req.userId,
          },
        });
        if (reviewerIds.length > 0) {
          await tx.issueReviewer.createMany({
            data: reviewerIds.map((userId) => ({ issueId: created.id, userId })),
            skipDuplicates: true,
          });
        }
        if (labels.length > 0) {
          await tx.issueLabel.createMany({
            data: labels.map((l) => ({ issueId: created.id, labelId: l.id })),
            skipDuplicates: true,
          });
        }
        if (body.assigneeId && body.assigneeId !== req.userId && assigneeEmail) {
          await enqueueNotifyUser(tx, {
            userId: body.assigneeId,
            to: assigneeEmail,
            projectId: created.projectId,
            issueId: created.id,
            issueNumber: created.number,
            issueTitle: created.title,
            kind: "assigned",
            actorId: req.userId,
            dedupeKey: dedupeAssigned(created.id, body.assigneeId, created.updatedAt),
          });
        }
        await addWatcher(tx, created.id, req.userId);
        if (body.assigneeId) {
          await addWatcher(tx, created.id, body.assigneeId);
          await recordNotifications(tx, [
            {
              userId: body.assigneeId,
              type: "assigned",
              projectId: created.projectId,
              issueId: created.id,
              actorId: req.userId,
              issueNumber: created.number,
              message: `You were assigned to issue #${created.number}`,
            },
          ]);
        }
        await recordActivity(tx, {
          projectId: created.projectId,
          actorId: req.userId,
          type: "issue.created",
          subjectType: "issue",
          subjectId: created.id,
          metadata: { issueNumber: created.number },
        });
        await enqueueWebhookDeliveries(tx, created.projectId, "issue.created", {
          event: "issue.created",
          issue: { id: created.id, number: created.number, title: created.title, status: created.status, priority: created.priority },
        });
        return { issue: created, labels, reviewerIds };
      });
      await publishBestEffort(
        publisher,
        makeEvent("issue.created", issue.projectId, req.userId, { issueId: issue.id }),
      );
      await runAutomationRules(prisma, "issue_created", issue.projectId, issue.id);
      if (issue.assigneeId) {
        await runAutomationRules(prisma, "issue_assigned", issue.projectId, issue.id);
      }
      // Rules may have mutated the issue; respond with the fresh row.
      const fresh = await prisma.issue.findUnique({
        where: { id: issue.id },
        include: {
          issueLabels: { include: { label: true } },
          reviewers: { select: { userId: true } },
        },
      });
      const current = fresh ?? issue;
      return reply
        .status(201)
        .send(
          serializeIssue(
            current,
            fresh ? fresh.issueLabels.map((x) => x.label) : labels,
            fresh ? fresh.reviewers.map((r) => r.userId) : reviewerIds,
          ),
        );
    },
  );

  app.get<{ Params: { id: string } }>("/api/v1/issues/:id", base, async (req, reply) => {
    const row = await prisma.issue.findUnique({
      where: { id: req.params.id },
      include: {
        issueLabels: { include: { label: true } },
        reviewers: { select: { userId: true } },
        votes: { select: { userId: true } },
      },
    });
    if (!row) throw notFound("Issue not found");
    const role = await requireMembership(prisma, row.projectId, req.userId);
    requirePermission(role, "issues.read");
    return reply.send(
      serializeIssue(row, row.issueLabels.map((x) => x.label), row.reviewers.map((r) => r.userId), {
        count: row.votes.length,
        votedByMe: row.votes.some((v) => v.userId === req.userId),
      }),
    );
  });

  app.patch<{ Params: { id: string } }>("/api/v1/issues/:id", base, async (req, reply) => {
    const before = await getIssueOr404(prisma, req.params.id);
    const role = await requireMembership(prisma, before.projectId, req.userId);
    requirePermission(role, "issues.update");
    const body = parseBody(patchIssueSchema, req.body);

    const { issue, changes, labels, reviewerIds } = await prisma.$transaction(async (tx) => {
      const current = await tx.issue.findUniqueOrThrow({ where: { id: before.id } });
      if (body.parentId !== undefined) {
        await assertValidParent(tx, current.projectId, current.id, body.parentId);
      }
      if (body.cycleId !== undefined) {
        await assertValidCycle(tx, current.projectId, body.cycleId);
      }
      if (body.milestoneId !== undefined) {
        await assertValidMilestone(tx, current.projectId, body.milestoneId);
      }
      if (body.issueTypeId !== undefined) {
        await assertValidIssueType(tx, current.projectId, body.issueTypeId);
      }
      if (body.componentId !== undefined) {
        await assertValidComponent(tx, current.projectId, body.componentId);
      }
      if (body.versionId !== undefined || body.affectedVersionIds !== undefined) {
        await assertValidVersions(
          tx,
          current.projectId,
          body.versionId !== undefined ? body.versionId : current.versionId,
          body.affectedVersionIds !== undefined ? body.affectedVersionIds : undefined,
        );
      }
      const effectiveIssueTypeId =
        body.issueTypeId !== undefined ? body.issueTypeId : current.issueTypeId;
      const mergedCustomValues =
        body.customValues !== undefined || body.issueTypeId !== undefined
          ? await validateCustomValues(
              tx,
              current.projectId,
              effectiveIssueTypeId,
              body.customValues,
              (current.customValues as Record<string, unknown>) ?? {},
            )
          : null;
      const nextAssigneeId = body.assigneeId !== undefined ? body.assigneeId : current.assigneeId;
      if (body.assigneeId) {
        const assigneeRole = await getProjectRole(tx, current.projectId, body.assigneeId);
        if (!assigneeRole || !hasPermission(assigneeRole, "issues.update")) {
          throw validationError("assigneeId must be a project member with an issue-working role");
        }
      }
      const updated = await tx.issue.update({
        where: { id: current.id },
        data: {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.priority !== undefined ? { priority: body.priority } : {}),
          ...(body.dueDate !== undefined
            ? { dueDate: body.dueDate ? new Date(body.dueDate) : null }
            : {}),
          ...(body.assigneeId !== undefined ? { assigneeId: body.assigneeId } : {}),
          ...(body.estimate !== undefined ? { estimate: body.estimate } : {}),
          ...(body.issueTypeId !== undefined ? { issueTypeId: body.issueTypeId } : {}),
          ...(mergedCustomValues !== null ? { customValues: mergedCustomValues } : {}),
          ...(body.componentId !== undefined ? { componentId: body.componentId } : {}),
          ...(body.versionId !== undefined ? { versionId: body.versionId } : {}),
          ...(body.affectedVersionIds !== undefined ? { affectedVersionIds: body.affectedVersionIds } : {}),
          ...(body.cycleId !== undefined ? { cycleId: body.cycleId } : {}),
          ...(body.milestoneId !== undefined ? { milestoneId: body.milestoneId } : {}),
          ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
        },
      });

      if (updated.title !== current.title || updated.description !== current.description) {
        await tx.issueRevision.create({
          data: {
            issueId: updated.id,
            editorId: req.userId,
            title: updated.title,
            description: updated.description,
          },
        });
      }

      const previousLabelIds = (
        await tx.issueLabel.findMany({
          where: { issueId: updated.id },
          select: { labelId: true },
        })
      ).map((x) => x.labelId);
      let resolvedLabels: Label[] | undefined;
      if (body.labelIds !== undefined) {
        resolvedLabels = await resolveLabels(tx, current.projectId, body.labelIds);
        await tx.issueLabel.deleteMany({ where: { issueId: updated.id } });
        if (resolvedLabels.length > 0) {
          await tx.issueLabel.createMany({
            data: resolvedLabels.map((l) => ({ issueId: updated.id, labelId: l.id })),
            skipDuplicates: true,
          });
        }
      }
      const labelsForResponse =
        resolvedLabels ??
        (
          await tx.issueLabel.findMany({
            where: { issueId: updated.id },
            include: { label: true },
          })
        ).map((x) => x.label);
      const labelsChanged =
        resolvedLabels !== undefined &&
        [...previousLabelIds].sort().join(",") !==
          resolvedLabels.map((l) => l.id).sort().join(",");

      const previousReviewerIds = await loadReviewerIds(tx, updated.id);
      let resolvedReviewers: string[] | undefined;
      if (body.reviewerIds !== undefined) {
        resolvedReviewers = await resolveReviewers(tx, current.projectId, body.reviewerIds);
        await tx.issueReviewer.deleteMany({ where: { issueId: updated.id } });
        if (resolvedReviewers.length > 0) {
          await tx.issueReviewer.createMany({
            data: resolvedReviewers.map((userId) => ({ issueId: updated.id, userId })),
            skipDuplicates: true,
          });
        }
      }
      const reviewersForResponse = resolvedReviewers ?? previousReviewerIds;
      const reviewersChanged =
        resolvedReviewers !== undefined &&
        [...previousReviewerIds].sort().join(",") !== [...resolvedReviewers].sort().join(",");

      const changes: Record<string, [unknown, unknown]> = {};
      if (updated.title !== current.title) changes.title = [current.title, updated.title];
      if (updated.status !== current.status) changes.status = [current.status, updated.status];
      if (updated.assigneeId !== current.assigneeId) {
        changes.assigneeId = [current.assigneeId, updated.assigneeId];
      }
      if (updated.priority !== current.priority) {
        changes.priority = [current.priority, updated.priority];
      }
      if ((updated.dueDate?.getTime() ?? null) !== (current.dueDate?.getTime() ?? null)) {
        changes.dueDate = [
          current.dueDate?.toISOString() ?? null,
          updated.dueDate?.toISOString() ?? null,
        ];
      }
      if (updated.estimate !== current.estimate) {
        changes.estimate = [current.estimate, updated.estimate];
      }
      if (updated.parentId !== current.parentId) {
        changes.parentId = [current.parentId, updated.parentId];
      }
      if (updated.issueTypeId !== current.issueTypeId) {
        changes.issueTypeId = [current.issueTypeId, updated.issueTypeId];
      }
      const customValuesChanged =
        mergedCustomValues !== null &&
        JSON.stringify(updated.customValues) !== JSON.stringify(current.customValues);
      if (updated.componentId !== current.componentId) {
        changes.componentId = [current.componentId, updated.componentId];
      }
      if (updated.versionId !== current.versionId) {
        changes.versionId = [current.versionId, updated.versionId];
      }
      if (JSON.stringify(updated.affectedVersionIds) !== JSON.stringify(current.affectedVersionIds)) {
        changes.affectedVersionIds = [current.affectedVersionIds, updated.affectedVersionIds];
      }
      if (updated.cycleId !== current.cycleId) {
        changes.cycleId = [current.cycleId, updated.cycleId];
      }
      if (updated.milestoneId !== current.milestoneId) {
        changes.milestoneId = [current.milestoneId, updated.milestoneId];
      }

      const notify = async (userId: string | null, kind: "assigned" | "status_changed") => {
        if (!userId || userId === req.userId) return;
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (!user) return;
        await enqueueNotifyUser(tx, {
          userId,
          to: user.email,
          projectId: updated.projectId,
          issueId: updated.id,
          issueNumber: updated.number,
          issueTitle: updated.title,
          kind,
          actorId: req.userId,
          dedupeKey:
            kind === "assigned"
              ? dedupeAssigned(updated.id, userId, updated.updatedAt)
              : dedupeStatus(updated.id, userId, updated.updatedAt),
        });
        await recordNotifications(tx, [
          {
            userId,
            type: kind === "assigned" ? "assigned" : "status_changed",
            projectId: updated.projectId,
            issueId: updated.id,
            actorId: req.userId,
            issueNumber: updated.number,
            message:
              kind === "assigned"
                ? `You were assigned to issue #${updated.number}`
                : `Issue #${updated.number} status changed to ${updated.status}`,
          },
        ]);
      };
      if (updated.assigneeId !== current.assigneeId) await notify(nextAssigneeId, "assigned");
      if (updated.status !== current.status) await notify(updated.assigneeId, "status_changed");

      if (updated.assigneeId !== current.assigneeId && nextAssigneeId) {
        await addWatcher(tx, updated.id, nextAssigneeId);
      }
      if (updated.assigneeId !== current.assigneeId || updated.status !== current.status) {
        const watchers = await tx.issueWatcher.findMany({
          where: { issueId: updated.id },
          select: { userId: true },
        });
        const statusChanged = updated.status !== current.status;
        await recordNotifications(
          tx,
          watchers
            .filter(
              (w) =>
                w.userId !== req.userId &&
                w.userId !== updated.assigneeId &&
                w.userId !== nextAssigneeId,
            )
            .map((w) => ({
              userId: w.userId,
              type: statusChanged ? "status_changed" : "updated",
              projectId: updated.projectId,
              issueId: updated.id,
              actorId: req.userId,
              issueNumber: updated.number,
              message: statusChanged
                ? `Issue #${updated.number} status changed to ${updated.status}`
                : `Issue #${updated.number} was updated`,
            })),
        );
      }

      const changedFields = [
        ...Object.keys(changes),
        ...(updated.description !== current.description ? ["description"] : []),
        ...(labelsChanged ? ["labels"] : []),
        ...(reviewersChanged ? ["reviewers"] : []),
        ...(customValuesChanged ? ["customFields"] : []),
      ];
      if (changedFields.length > 0) {
        await recordActivity(tx, {
          projectId: updated.projectId,
          actorId: req.userId,
          type: "issue.updated",
          subjectType: "issue",
          subjectId: updated.id,
          metadata: { issueNumber: updated.number, changedFields },
        });
        await enqueueWebhookDeliveries(tx, updated.projectId, "issue.updated", {
          event: "issue.updated",
          issue: { id: updated.id, number: updated.number, title: updated.title, status: updated.status, priority: updated.priority },
          changes,
        });
      }

      return { issue: updated, changes, labels: labelsForResponse, reviewerIds: reviewersForResponse };
    });

    await publishBestEffort(
      publisher,
      makeEvent("issue.updated", issue.projectId, req.userId, {
        issueId: issue.id,
        changes,
      }),
    );
    if (changes.status) {
      await runAutomationRules(prisma, "issue_status_changed", issue.projectId, issue.id);
    }
    if (changes.assigneeId && issue.assigneeId) {
      await runAutomationRules(prisma, "issue_assigned", issue.projectId, issue.id);
    }
    const fresh = await prisma.issue.findUnique({
      where: { id: issue.id },
      include: {
        issueLabels: { include: { label: true } },
        reviewers: { select: { userId: true } },
        votes: { select: { userId: true } },
      },
    });
    const current = fresh ?? issue;
    return reply.send(
      serializeIssue(
        current,
        fresh ? fresh.issueLabels.map((x) => x.label) : labels,
        fresh ? fresh.reviewers.map((r) => r.userId) : reviewerIds,
        fresh
          ? { count: fresh.votes.length, votedByMe: fresh.votes.some((v) => v.userId === req.userId) }
          : undefined,
      ),
    );
  });

  app.delete<{ Params: { id: string } }>("/api/v1/issues/:id", base, async (req, reply) => {
    const issue = await getIssueOr404(prisma, req.params.id);
    const role = await requireMembership(prisma, issue.projectId, req.userId);
    requirePermission(role, "issues.delete");
    const allowed =
      role === "owner" ||
      role === "maintainer" ||
      issue.reporterId === req.userId ||
      issue.assigneeId === req.userId;
    if (!allowed) {
      throw forbidden("Only the reporter, assignee, a maintainer, or the project owner can delete this issue");
    }
    await prisma.$transaction(async (tx) => {
      await tx.issue.delete({ where: { id: issue.id } });
      await recordActivity(tx, {
        projectId: issue.projectId,
        actorId: req.userId,
        type: "issue.deleted",
        subjectType: "issue",
        subjectId: issue.id,
        metadata: { issueNumber: issue.number },
      });
    });
    await publishBestEffort(
      publisher,
      makeEvent("issue.deleted", issue.projectId, req.userId, { issueId: issue.id }),
    );
    return reply.status(204).send();
  });

  app.get<{ Params: { id: string } }>(
    "/api/v1/issues/:id/comments",
    base,
    async (req, reply) => {
      const issue = await getIssueOr404(prisma, req.params.id);
      const role = await requireMembership(prisma, issue.projectId, req.userId);
      requirePermission(role, "comments.read");
      const query = req.query as { cursor?: string; limit?: string };
      const limit = parseLimit(query.limit);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const rows = await prisma.comment.findMany({
        where: {
          issueId: issue.id,
          ...(cursor ? cursorWhere(cursor, "asc") : {}),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: limit + 1,
        include: { mentions: { select: { userId: true } } },
      });
      const items = rows.slice(0, limit).map(serializeComment);
      const last = rows[limit - 1];
      const nextCursor =
        rows.length > limit && last
          ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
          : null;
      return reply.send({ items, nextCursor });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/issues/:id/comments",
    base,
    async (req, reply) => {
      const issue = await getIssueOr404(prisma, req.params.id);
      const role = await requireMembership(prisma, issue.projectId, req.userId);
      requirePermission(role, "comments.create");
      const body = parseBody(createCommentSchema, req.body);
      const { comment, mentionedIds } = await prisma.$transaction(async (tx) => {
        const current = await tx.issue.findUniqueOrThrow({ where: { id: issue.id } });
        if (body.parentId) {
          const parent = await tx.comment.findUnique({
            where: { id: body.parentId },
            select: { issueId: true },
          });
          if (!parent || parent.issueId !== current.id) {
            throw validationError("parentId must belong to this issue");
          }
        }
        const created = await tx.comment.create({
          data: {
            issueId: current.id,
            authorId: req.userId,
            body: body.body,
            parentId: body.parentId ?? null,
            internal: body.internal ?? false,
          },
        });
        // First agent response stops the service-desk SLA clock (public only).
        if (current.requestTypeId && !body.internal && !current.firstResponseAt) {
          await tx.issue.update({
            where: { id: current.id },
            data: { firstResponseAt: new Date() },
          });
        }
        const recipientIds = [...new Set([current.assigneeId, current.reporterId])]
          .filter((id): id is string => Boolean(id) && id !== req.userId);
        for (const userId of recipientIds) {
          const user = await tx.user.findUnique({ where: { id: userId } });
          if (!user) continue;
          await enqueueNotifyUser(tx, {
            userId,
            to: user.email,
            projectId: current.projectId,
            issueId: current.id,
            issueNumber: current.number,
            issueTitle: current.title,
            kind: "commented",
            actorId: req.userId,
            dedupeKey: dedupeComment(created.id, userId),
          });
        }
        // Mentions: @email tokens resolved to current project members only.
        const emails = [
          ...new Set(
            [...body.body.matchAll(/@([\w.+-]+@[\w.-]+\.[a-z]{2,})/gi)].map((m) =>
              (m[1] as string).toLowerCase(),
            ),
          ),
        ];
        const mentionedIds: string[] = [];
        if (emails.length > 0) {
          const candidates = await tx.user.findMany({
            where: { email: { in: emails } },
            select: { id: true },
          });
          for (const c of candidates) {
            if (await getProjectRole(tx, current.projectId, c.id)) mentionedIds.push(c.id);
          }
        }
        if (mentionedIds.length > 0) {
          await tx.commentMention.createMany({
            data: mentionedIds.map((userId) => ({ commentId: created.id, userId })),
            skipDuplicates: true,
          });
        }
        // Inbox audience: watchers + assignee + reporter (commented),
        // mentioned members override with the mentioned type.
        const audience = new Map<string, string>();
        const watchers = await tx.issueWatcher.findMany({
          where: { issueId: current.id },
          select: { userId: true },
        });
        for (const w of watchers) audience.set(w.userId, "commented");
        if (current.assigneeId) audience.set(current.assigneeId, "commented");
        if (current.reporterId) audience.set(current.reporterId, "commented");
        for (const uid of mentionedIds) audience.set(uid, "mentioned");
        await recordNotifications(
          tx,
          [...audience.entries()].map(([userId, type]) => ({
            userId,
            type,
            projectId: current.projectId,
            issueId: current.id,
            actorId: req.userId,
            issueNumber: current.number,
            message:
              type === "mentioned"
                ? `You were mentioned on issue #${current.number}`
                : `New comment on issue #${current.number}`,
          })),
        );
        await recordActivity(tx, {
          projectId: current.projectId,
          actorId: req.userId,
          type: "comment.created",
          subjectType: "comment",
          subjectId: created.id,
          metadata: { issueId: current.id, issueNumber: current.number },
        });
        await enqueueWebhookDeliveries(tx, current.projectId, "comment.created", {
          event: "comment.created",
          issue: { id: current.id, number: current.number, title: current.title, status: current.status },
          comment: { id: created.id, body: created.body, authorId: created.authorId },
        });
        return { comment: created, mentionedIds };
      });
      await publishBestEffort(
        publisher,
        makeEvent("comment.created", issue.projectId, req.userId, {
          issueId: issue.id,
          commentId: comment.id,
        }),
      );
      return reply.status(201).send({ ...serializeComment(comment), mentions: mentionedIds });
    },
  );

  app.delete<{ Params: { id: string; commentId: string } }>(
    "/api/v1/issues/:id/comments/:commentId",
    base,
    async (req, reply) => {
      const issue = await getIssueOr404(prisma, req.params.id);
      const role = await requireMembership(prisma, issue.projectId, req.userId);
      requirePermission(role, "comments.delete");
      const comment = await prisma.comment.findFirst({
        where: { id: req.params.commentId, issueId: issue.id },
      });
      if (!comment) throw notFound("Comment not found");
      if (comment.authorId !== req.userId && role !== "owner" && role !== "maintainer") {
        throw forbidden("Only the author, a maintainer, or the project owner can delete this comment");
      }
      await prisma.$transaction(async (tx) => {
        await tx.comment.delete({ where: { id: comment.id } });
        await recordActivity(tx, {
          projectId: issue.projectId,
          actorId: req.userId,
          type: "comment.deleted",
          subjectType: "comment",
          subjectId: comment.id,
          metadata: { issueId: issue.id, issueNumber: issue.number },
        });
      });
      return reply.status(204).send();
    },
  );

  // Watchers: any member (incl. viewers) may watch/unwatch; reporter and
  // assignee are auto-watched on create/assign. Non-members 404 as usual.
  app.get<{ Params: { id: string } }>(
    "/api/v1/issues/:id/watchers",
    base,
    async (req, reply) => {
      const issue = await getIssueOr404(prisma, req.params.id);
      await requireMembership(prisma, issue.projectId, req.userId);
      const watchers = await prisma.issueWatcher.findMany({
        where: { issueId: issue.id },
        orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
        include: {
          user: {
            select: { id: true, email: true, name: true, title: true, timezone: true, status: true },
          },
        },
      });
      return reply.send({
        items: watchers.map((w) => ({
          userId: w.userId,
          createdAt: w.createdAt.toISOString(),
          user: w.user,
        })),
      });
    },
  );

  app.post<{ Params: { id: string } }>("/api/v1/issues/:id/watch", base, async (req, reply) => {
    const issue = await getIssueOr404(prisma, req.params.id);
    await requireMembership(prisma, issue.projectId, req.userId);
    await addWatcher(prisma, issue.id, req.userId);
    return reply.status(204).send();
  });

  app.delete<{ Params: { id: string } }>("/api/v1/issues/:id/watch", base, async (req, reply) => {
    const issue = await getIssueOr404(prisma, req.params.id);
    await requireMembership(prisma, issue.projectId, req.userId);
    await prisma.issueWatcher.deleteMany({
      where: { issueId: issue.id, userId: req.userId },
    });
    return reply.status(204).send();
  });

  /* ---------- Votes, revisions, clone/move (Step 7m) ---------- */

  app.post<{ Params: { id: string } }>("/api/v1/issues/:id/vote", base, async (req, reply) => {
    const issue = await getIssueOr404(prisma, req.params.id);
    const role = await requireMembership(prisma, issue.projectId, req.userId);
    requirePermission(role, "issues.read");
    await prisma.issueVote.upsert({
      where: { issueId_userId: { issueId: issue.id, userId: req.userId } },
      create: { issueId: issue.id, userId: req.userId },
      update: {},
    });
    const voteCount = await prisma.issueVote.count({ where: { issueId: issue.id } });
    return reply.send({ voteCount, votedByMe: true });
  });

  app.delete<{ Params: { id: string } }>("/api/v1/issues/:id/vote", base, async (req, reply) => {
    const issue = await getIssueOr404(prisma, req.params.id);
    const role = await requireMembership(prisma, issue.projectId, req.userId);
    requirePermission(role, "issues.read");
    await prisma.issueVote.deleteMany({ where: { issueId: issue.id, userId: req.userId } });
    const voteCount = await prisma.issueVote.count({ where: { issueId: issue.id } });
    return reply.send({ voteCount, votedByMe: false });
  });

  const serializeRevision = (r: { id: string; issueId: string; editorId: string; title: string; description: string; createdAt: Date }) => ({
    id: r.id,
    issueId: r.issueId,
    editorId: r.editorId,
    title: r.title,
    description: r.description,
    createdAt: r.createdAt.toISOString(),
  });

  app.get<{ Params: { id: string } }>("/api/v1/issues/:id/revisions", base, async (req, reply) => {
    const issue = await getIssueOr404(prisma, req.params.id);
    const role = await requireMembership(prisma, issue.projectId, req.userId);
    requirePermission(role, "issues.read");
    const revisions = await prisma.issueRevision.findMany({
      where: { issueId: issue.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 100,
    });
    return reply.send({ items: revisions.map(serializeRevision) });
  });

  app.post<{ Params: { id: string; revisionId: string } }>(
    "/api/v1/issues/:id/revisions/:revisionId/restore",
    base,
    async (req, reply) => {
      const issue = await getIssueOr404(prisma, req.params.id);
      const role = await requireMembership(prisma, issue.projectId, req.userId);
      requirePermission(role, "issues.update");
      const restored = await prisma.$transaction(async (tx) => {
        const revision = await tx.issueRevision.findFirst({
          where: { id: req.params.revisionId, issueId: issue.id },
        });
        if (!revision) throw notFound("Revision not found");
        const next = await tx.issue.update({
          where: { id: issue.id },
          data: { title: revision.title, description: revision.description },
        });
        await tx.issueRevision.create({
          data: { issueId: next.id, editorId: req.userId, title: next.title, description: next.description },
        });
        await recordActivity(tx, {
          projectId: issue.projectId,
          actorId: req.userId,
          type: "issue.updated",
          subjectType: "issue",
          subjectId: issue.id,
          metadata: { issueNumber: issue.number, changedFields: ["title", "description"], restoredFrom: revision.id },
        });
        return next;
      });
      const fresh = await prisma.issue.findUnique({
        where: { id: restored.id },
        include: {
          issueLabels: { include: { label: true } },
          reviewers: { select: { userId: true } },
          votes: { select: { userId: true } },
        },
      });
      return reply.send(
        serializeIssue(
          fresh ?? restored,
          fresh?.issueLabels.map((x) => x.label) ?? [],
          fresh?.reviewers.map((r) => r.userId) ?? [],
          fresh
            ? { count: fresh.votes.length, votedByMe: fresh.votes.some((v) => v.userId === req.userId) }
            : undefined,
        ),
      );
    },
  );

  app.post<{ Params: { id: string } }>("/api/v1/issues/:id/clone", base, async (req, reply) => {
    const source = await getIssueOr404(prisma, req.params.id);
    const role = await requireMembership(prisma, source.projectId, req.userId);
    requirePermission(role, "issues.create");
    const body = parseBody(
      z.object({ title: z.string().min(1).max(200).optional() }).strict(),
      req.body ?? {},
    );
    const created = await prisma.$transaction(async (tx) => {
      const full = await tx.issue.findUniqueOrThrow({
        where: { id: source.id },
        include: {
          issueLabels: { select: { labelId: true } },
          reviewers: { select: { userId: true } },
        },
      });
      const customValues = await validateCustomValues(
        tx,
        full.projectId,
        full.issueTypeId,
        (full.customValues as Record<string, unknown>) ?? {},
        {},
      );
      const updated = await tx.project.update({
        where: { id: full.projectId },
        data: { issueCounter: { increment: 1 } },
        select: { issueCounter: true, keyPrefix: true },
      });
      const copy = await tx.issue.create({
        data: {
          projectId: full.projectId,
          number: updated.issueCounter,
          issueKey: issueKeyFor(updated.keyPrefix, updated.issueCounter),
          title: body.title ?? full.title,
          description: full.description,
          status: full.status,
          priority: full.priority,
          dueDate: full.dueDate,
          estimate: full.estimate,
          issueTypeId: full.issueTypeId,
          customValues,
          componentId: full.componentId,
          versionId: full.versionId,
          affectedVersionIds: (full.affectedVersionIds as string[] | null) ?? [],
          cycleId: full.cycleId,
          milestoneId: full.milestoneId,
          parentId: null,
          assigneeId: full.assigneeId,
          reporterId: req.userId,
        },
      });
      if (full.issueLabels.length > 0) {
        await tx.issueLabel.createMany({
          data: full.issueLabels.map((l) => ({ issueId: copy.id, labelId: l.labelId })),
          skipDuplicates: true,
        });
      }
      if (full.reviewers.length > 0) {
        await tx.issueReviewer.createMany({
          data: full.reviewers.map((r) => ({ issueId: copy.id, userId: r.userId })),
          skipDuplicates: true,
        });
      }
      await addWatcher(tx, copy.id, req.userId);
      await recordActivity(tx, {
        projectId: full.projectId,
        actorId: req.userId,
        type: "issue.created",
        subjectType: "issue",
        subjectId: copy.id,
        metadata: { issueNumber: copy.number, clonedFrom: full.number },
      });
      return tx.issue.findUniqueOrThrow({
        where: { id: copy.id },
        include: {
          issueLabels: { include: { label: true } },
          reviewers: { select: { userId: true } },
          votes: { select: { userId: true } },
        },
      });
    });
    return reply.status(201).send(
      serializeIssue(created, created.issueLabels.map((x) => x.label), created.reviewers.map((r) => r.userId), {
        count: 0,
        votedByMe: false,
      }),
    );
  });

  app.post<{ Params: { id: string } }>("/api/v1/issues/:id/move", base, async (req, reply) => {
    const source = await getIssueOr404(prisma, req.params.id);
    const sourceRole = await requireMembership(prisma, source.projectId, req.userId);
    requirePermission(sourceRole, "issues.update");
    const body = parseBody(
      z.object({ targetProjectId: z.string().uuid() }).strict(),
      req.body,
    );
    if (body.targetProjectId === source.projectId) {
      throw validationError("targetProjectId must differ from the source project");
    }
    const targetRole = await requireMembership(prisma, body.targetProjectId, req.userId);
    requirePermission(targetRole, "issues.create");
    const moved = await prisma.$transaction(async (tx) => {
      const full = await tx.issue.findUniqueOrThrow({
        where: { id: source.id },
        include: {
          issueLabels: { include: { label: true } },
        },
      });
      const targetLabels = await tx.label.findMany({ where: { projectId: body.targetProjectId } });
      const labelIdByName = new Map(targetLabels.map((l) => [l.name, l.id]));
      const targetLabelIds: string[] = [];
      for (const il of full.issueLabels) {
        const existing = labelIdByName.get(il.label.name);
        if (existing) targetLabelIds.push(existing);
        else {
          const createdLabel = await tx.label.create({
            data: { projectId: body.targetProjectId, name: il.label.name, color: il.label.color },
          });
          labelIdByName.set(il.label.name, createdLabel.id);
          targetLabelIds.push(createdLabel.id);
        }
      }
      const targetTypes = await tx.projectIssueType.findMany({ where: { projectId: body.targetProjectId } });
      const sourceType = full.issueTypeId
        ? await tx.projectIssueType.findUnique({ where: { id: full.issueTypeId }, select: { name: true } })
        : null;
      const targetTypeId =
        targetTypes.find((t) => t.name === sourceType?.name)?.id ?? null;
      const targetComponents = await tx.component.findMany({ where: { projectId: body.targetProjectId } });
      const sourceComponent = full.componentId
        ? await tx.component.findUnique({ where: { id: full.componentId }, select: { name: true } })
        : null;
      const targetComponentId =
        targetComponents.find((c) => c.name === sourceComponent?.name)?.id ?? null;
      const targetVersions = await tx.version.findMany({ where: { projectId: body.targetProjectId } });
      const versionIdByName = new Map(targetVersions.map((v) => [v.name, v.id]));
      const sourceVersion = full.versionId
        ? await tx.version.findUnique({ where: { id: full.versionId }, select: { name: true } })
        : null;
      const targetVersionId = sourceVersion ? (versionIdByName.get(sourceVersion.name) ?? null) : null;
      const affectedNames: string[] = [];
      for (const vid of (full.affectedVersionIds as string[]) ?? []) {
        const v = await tx.version.findUnique({ where: { id: vid }, select: { name: true } });
        if (v) affectedNames.push(v.name);
      }
      const targetAffectedIds = affectedNames
        .map((n) => versionIdByName.get(n))
        .filter((x): x is string => Boolean(x));
      // Custom values remapped by field name, then re-validated in target.
      const sourceFields = await tx.customField.findMany({ where: { projectId: source.projectId } });
      const targetFields = await tx.customField.findMany({ where: { projectId: body.targetProjectId } });
      const targetFieldIdByName = new Map(targetFields.map((f) => [f.name, f.id]));
      const remapped: Record<string, unknown> = {};
      for (const [fieldId, value] of Object.entries((full.customValues as Record<string, unknown>) ?? {})) {
        const sf = sourceFields.find((f) => f.id === fieldId);
        if (!sf) continue;
        const tf = targetFieldIdByName.get(sf.name);
        if (tf) remapped[tf] = value;
      }
      const customValues = await validateCustomValues(tx, body.targetProjectId, targetTypeId, remapped, {})
        .catch(() => ({} as Record<string, string | number | boolean | string[]>));
      let targetAssigneeId: string | null = null;
      if (full.assigneeId) {
        const ar = await getProjectRole(tx, body.targetProjectId, full.assigneeId);
        if (ar && hasPermission(ar, "issues.update")) targetAssigneeId = full.assigneeId;
      }
      const updated = await tx.project.update({
        where: { id: body.targetProjectId },
        data: { issueCounter: { increment: 1 } },
        select: { issueCounter: true, keyPrefix: true },
      });
      const copy = await tx.issue.create({
        data: {
          projectId: body.targetProjectId,
          number: updated.issueCounter,
          issueKey: issueKeyFor(updated.keyPrefix, updated.issueCounter),
          title: full.title,
          description: full.description,
          status: full.status,
          priority: full.priority,
          dueDate: full.dueDate,
          estimate: full.estimate,
          issueTypeId: targetTypeId,
          customValues,
          componentId: targetComponentId,
          versionId: targetVersionId,
          affectedVersionIds: targetAffectedIds,
          assigneeId: targetAssigneeId,
          reporterId: req.userId,
        },
      });
      if (targetLabelIds.length > 0) {
        await tx.issueLabel.createMany({
          data: targetLabelIds.map((labelId) => ({ issueId: copy.id, labelId })),
          skipDuplicates: true,
        });
      }
      await recordActivity(tx, {
        projectId: body.targetProjectId,
        actorId: req.userId,
        type: "issue.created",
        subjectType: "issue",
        subjectId: copy.id,
        metadata: { issueNumber: copy.number, movedFrom: full.number, movedFromProjectId: source.projectId },
      });
      await recordActivity(tx, {
        projectId: source.projectId,
        actorId: req.userId,
        type: "issue.updated",
        subjectType: "issue",
        subjectId: full.id,
        metadata: { issueNumber: full.number, changedFields: ["moved"], movedToProjectId: body.targetProjectId, movedToNumber: copy.number },
      });
      await tx.issue.delete({ where: { id: full.id } });
      return tx.issue.findUniqueOrThrow({
        where: { id: copy.id },
        include: {
          issueLabels: { include: { label: true } },
          reviewers: { select: { userId: true } },
          votes: { select: { userId: true } },
        },
      });
    });
    return reply.send(
      serializeIssue(moved, moved.issueLabels.map((x) => x.label), moved.reviewers.map((r) => r.userId), {
        count: 0,
        votedByMe: false,
      }),
    );
  });

  /* ---------- Typed issue links (Step 7b) ---------- */

  const linkSummary = {
    id: true,
    number: true,
    title: true,
    status: true,
  } as const;

  app.get<{ Params: { id: string } }>("/api/v1/issues/:id/links", base, async (req, reply) => {
    const issue = await getIssueOr404(prisma, req.params.id);
    const role = await requireMembership(prisma, issue.projectId, req.userId);
    requirePermission(role, "issues.read");
    const [outgoing, incoming] = await Promise.all([
      prisma.issueLink.findMany({
        where: { issueId: issue.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: { linkedIssue: { select: linkSummary } },
      }),
      prisma.issueLink.findMany({
        where: { linkedIssueId: issue.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: { issue: { select: linkSummary } },
      }),
    ]);
    return reply.send({
      items: [
        ...outgoing.map((row) => ({
          id: row.id,
          direction: "out" as const,
          type: row.type,
          issueId: row.linkedIssueId,
          linkedIssue: row.linkedIssue,
        })),
        ...incoming.map((row) => ({
          id: row.id,
          direction: "in" as const,
          type: row.type === "blocks" ? ("blocked_by" as const) : row.type,
          issueId: row.issueId,
          linkedIssue: row.issue,
        })),
      ],
    });
  });

  app.post<{ Params: { id: string } }>("/api/v1/issues/:id/links", base, async (req, reply) => {
    const issue = await getIssueOr404(prisma, req.params.id);
    const role = await requireMembership(prisma, issue.projectId, req.userId);
    requirePermission(role, "issues.update");
    const body = parseBody(
      z.object({ linkedIssueId: z.string().uuid(), type: z.enum(ISSUE_LINK_TYPES) }).strict(),
      req.body,
    );
    if (body.linkedIssueId === issue.id) {
      throw validationError("An issue cannot link to itself");
    }
    try {
      const created = await prisma.$transaction(async (tx) => {
        const linked = await tx.issue.findUnique({
          where: { id: body.linkedIssueId },
          select: { id: true, projectId: true, number: true, title: true, status: true },
        });
        if (!linked || linked.projectId !== issue.projectId) {
          throw validationError("linkedIssueId must belong to this project");
        }
        if (body.type === "blocks") {
          await assertNoBlocksCycle(tx, issue.id, linked.id);
        }
        const row = await tx.issueLink.create({
          data: { issueId: issue.id, linkedIssueId: linked.id, type: body.type as IssueLinkType },
          include: { linkedIssue: { select: linkSummary } },
        });
        await recordActivity(tx, {
          projectId: issue.projectId,
          actorId: req.userId,
          type: "issue.updated",
          subjectType: "issue",
          subjectId: issue.id,
          metadata: { issueNumber: issue.number, changedFields: ["links"], linkType: body.type },
        });
        return row;
      });
      return reply.status(201).send({
        id: created.id,
        direction: "out" as const,
        type: created.type,
        issueId: created.linkedIssueId,
        linkedIssue: created.linkedIssue,
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw conflict("Link already exists");
      }
      throw err;
    }
  });

  app.delete<{ Params: { id: string; linkId: string } }>(
    "/api/v1/issues/:id/links/:linkId",
    base,
    async (req, reply) => {
      const issue = await getIssueOr404(prisma, req.params.id);
      const role = await requireMembership(prisma, issue.projectId, req.userId);
      requirePermission(role, "issues.update");
      await prisma.$transaction(async (tx) => {
        const row = await tx.issueLink.findFirst({
          where: {
            id: req.params.linkId,
            OR: [{ issueId: issue.id }, { linkedIssueId: issue.id }],
          },
        });
        if (!row) throw notFound("Link not found");
        await tx.issueLink.delete({ where: { id: row.id } });
        await recordActivity(tx, {
          projectId: issue.projectId,
          actorId: req.userId,
          type: "issue.updated",
          subjectType: "issue",
          subjectId: row.issueId,
          metadata: { issueNumber: issue.number, changedFields: ["links"], linkType: row.type },
        });
      });
      return reply.status(204).send();
    },
  );
}
