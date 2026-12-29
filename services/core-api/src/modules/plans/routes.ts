import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import { getProjectRole } from "../../lib/authz.js";
import { conflict, forbidden, notFound, validationError } from "../../lib/errors.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

/**
 * Plans (saved-for-later backlog #4): cross-project roadmaps. A plan links
 * several projects and places dated issues (usually epics) on a timeline.
 * Scenarios are what-if snapshots of the items with their own dates and
 * optional weekly capacity (points ≈ issue estimates). Auto-schedule packs
 * items from the base start respecting `blocks` links inside the item set
 * (links are same-project only, Step 7b); duration honors the existing
 * planned window, else the estimate in days (min 1).
 *
 * Access: creator, workspace members (when the plan is workspace-scoped),
 * or members of any linked project can read. Writes need the creator, a
 * workspace owner/admin, or maintainer+ on every linked project.
 * Non-members get 404 everywhere (CONTRACTS §1 matrix).
 */

const DAY = 86_400_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDateOnly(value: string): Date {
  if (!DATE_RE.test(value)) throw validationError("date must be YYYY-MM-DD");
  const d = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw validationError("Invalid date");
  }
  return d;
}
const dateKey = (d: Date) => d.toISOString().slice(0, 10);
const mondayOf = (d: Date) => {
  const offset = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - offset));
};

const planCreateSchema = z
  .object({
    name: z.string().min(1).max(200),
    description: z.string().max(5000).default(""),
    workspaceId: z.string().uuid().nullable().optional(),
    projectIds: z.array(z.string().uuid()).min(1).max(20),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();
const planPatchSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(5000).optional(),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .strict();
const itemCreateSchema = z
  .object({
    issueId: z.string().uuid(),
    plannedStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    plannedEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    notes: z.string().max(2000).default(""),
  })
  .strict();
const itemPatchSchema = z
  .object({
    plannedStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    plannedEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    notes: z.string().max(2000).optional(),
  })
  .strict();
const scenarioCreateSchema = z
  .object({
    name: z.string().min(1).max(200),
    capacityPointsPerWeek: z.number().int().min(1).max(10_000).nullable().optional(),
  })
  .strict();
const autoScheduleSchema = z.object({ baseStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

type SchedulableItem = {
  id: string;
  issueId: string;
  plannedStart: Date;
  plannedEnd: Date;
  estimate: number | null;
  assigneeId: string | null;
};

export function registerPlanRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  const planInclude: Prisma.PlanInclude = {
    projects: { include: { project: { select: { id: true, name: true } } } },
    items: {
      include: {
        issue: { select: { id: true, number: true, title: true, status: true, priority: true, issueKey: true, estimate: true, assigneeId: true, projectId: true } },
      },
      orderBy: [{ plannedStart: "asc" }],
    },
    scenarios: { include: { _count: { select: { items: true } } }, orderBy: [{ createdAt: "asc" }] },
  };

  const serializeItem = (it: {
    id: string; planId?: string; scenarioId?: string; issueId: string; plannedStart: Date; plannedEnd: Date;
    notes?: string;
    issue?: { id: string; number: number; title: string; status: string; priority?: string; issueKey: string | null; estimate?: number | null; assigneeId?: string | null; projectId?: string } | null;
  }) => ({
    id: it.id,
    planId: it.planId ?? null,
    scenarioId: it.scenarioId ?? null,
    issueId: it.issueId,
    plannedStart: dateKey(it.plannedStart),
    plannedEnd: dateKey(it.plannedEnd),
    notes: it.notes ?? "",
    issue: it.issue ?? null,
  });

  const serializePlan = (p: {
    id: string; name: string; description: string; workspaceId: string | null;
    startDate: Date; endDate: Date; createdById: string; createdAt: Date; updatedAt: Date;
    projects?: Array<{ project: { id: string; name: string } }>;
    items?: Array<Parameters<typeof serializeItem>[0]>;
    scenarios?: Array<{ id: string; name: string; capacityPointsPerWeek: number | null; _count?: { items: number } }>;
  }) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    workspaceId: p.workspaceId,
    startDate: dateKey(p.startDate),
    endDate: dateKey(p.endDate),
    createdById: p.createdById,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    projects: (p.projects ?? []).map((x) => x.project),
    items: (p.items ?? []).map(serializeItem),
    scenarios: (p.scenarios ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      capacityPointsPerWeek: s.capacityPointsPerWeek,
      itemCount: s._count?.items ?? 0,
    })),
  });

  const planSummaryInclude: Prisma.PlanInclude = {
    projects: { include: { project: { select: { id: true, name: true } } } },
    _count: { select: { items: true, scenarios: true } },
  };
  const serializePlanSummary = (p: Parameters<typeof serializePlan>[0] & { _count?: { items: number; scenarios: number } }) => ({
    ...serializePlan(p),
    items: undefined,
    scenarios: undefined,
    itemCount: p._count?.items ?? 0,
    scenarioCount: p._count?.scenarios ?? 0,
  });

  /** Returns plan + access level ("read" < "write") or throws 404. */
  const loadPlan = async (planId: string, userId: string) => {
    const plan = await prisma.plan.findUnique({ where: { id: planId } });
    if (!plan) throw notFound("Plan not found");
    if (plan.createdById === userId) return { plan, access: "write" as const };
    const [wsMember, linked] = await Promise.all([
      plan.workspaceId
        ? prisma.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId: plan.workspaceId, userId } },
            select: { role: true },
          })
        : null,
      prisma.planProject.findMany({ where: { planId: plan.id }, select: { projectId: true } }),
    ]);
    if (wsMember && (wsMember.role === "owner" || wsMember.role === "admin")) {
      return { plan, access: "write" as const };
    }
    if (wsMember) return { plan, access: "read" as const };
    const roles = await Promise.all(linked.map((l) => getProjectRole(prisma, l.projectId, userId)));
    if (roles.some(Boolean)) {
      const allMaintainerPlus =
        linked.length > 0 &&
        roles.every((r) => r === "owner" || r === "maintainer");
      return { plan, access: allMaintainerPlus ? ("write" as const) : ("read" as const) };
    }
    throw notFound("Plan not found");
  };

  const requireWrite = (access: "read" | "write") => {
    if (access !== "write") throw forbidden("Write access to this plan required");
  };

  const assertProjectReadable = async (projectId: string, userId: string) => {
    const role = await getProjectRole(prisma, projectId, userId);
    if (!role) throw notFound("Project not found");
    return role;
  };

  /* ---------- CRUD ---------- */

  app.post("/api/v1/plans", base, async (req, reply) => {
    const body = parseBody(planCreateSchema, req.body);
    const startDate = parseDateOnly(body.startDate);
    const endDate = parseDateOnly(body.endDate);
    if (endDate < startDate) throw validationError("endDate must be on or after startDate");
    const projectIds = [...new Set(body.projectIds)];
    for (const pid of projectIds) await assertProjectReadable(pid, req.userId);
    if (body.workspaceId) {
      const ws = await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: body.workspaceId, userId: req.userId } },
      });
      if (!ws) throw notFound("Workspace not found");
    }
    const created = await prisma.$transaction(async (tx) => {
      const plan = await tx.plan.create({
        data: {
          name: body.name,
          description: body.description,
          workspaceId: body.workspaceId ?? null,
          startDate,
          endDate,
          createdById: req.userId,
        },
      });
      await tx.planProject.createMany({
        data: projectIds.map((projectId) => ({ planId: plan.id, projectId })),
      });
      return tx.plan.findUnique({ where: { id: plan.id }, include: planInclude });
    });
    return reply.status(201).send(serializePlan(created! as never));
  });

  app.get("/api/v1/plans", base, async (req, reply) => {
    const [myWorkspaces, myProjects] = await Promise.all([
      prisma.workspaceMember.findMany({ where: { userId: req.userId }, select: { workspaceId: true } }),
      prisma.projectMember.findMany({ where: { userId: req.userId }, select: { projectId: true } }),
    ]);
    const rows = await prisma.plan.findMany({
      where: {
        OR: [
          { createdById: req.userId },
          { workspaceId: { in: myWorkspaces.map((w) => w.workspaceId) } },
          { projects: { some: { projectId: { in: myProjects.map((p) => p.projectId) } } } },
        ],
      },
      orderBy: [{ createdAt: "desc" }],
      take: 100,
      include: planSummaryInclude,
    });
    return reply.send({ items: rows.map((r) => serializePlanSummary(r as never)) });
  });

  app.get<{ Params: { planId: string } }>("/api/v1/plans/:planId", base, async (req, reply) => {
    await loadPlan(req.params.planId, req.userId);
    const plan = await prisma.plan.findUnique({ where: { id: req.params.planId }, include: planInclude });
    if (!plan) throw notFound("Plan not found");
    return reply.send(serializePlan(plan as never));
  });

  app.patch<{ Params: { planId: string } }>("/api/v1/plans/:planId", base, async (req, reply) => {
    const { plan, access } = await loadPlan(req.params.planId, req.userId);
    requireWrite(access);
    const body = parseBody(planPatchSchema, req.body);
    const startDate = body.startDate ? parseDateOnly(body.startDate) : plan.startDate;
    const endDate = body.endDate ? parseDateOnly(body.endDate) : plan.endDate;
    if (endDate < startDate) throw validationError("endDate must be on or after startDate");
    const updated = await prisma.plan.update({
      where: { id: plan.id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.startDate ? { startDate } : {}),
        ...(body.endDate ? { endDate } : {}),
      },
      include: planInclude,
    });
    return reply.send(serializePlan(updated as never));
  });

  app.delete<{ Params: { planId: string } }>("/api/v1/plans/:planId", base, async (req, reply) => {
    const { plan, access } = await loadPlan(req.params.planId, req.userId);
    requireWrite(access);
    await prisma.plan.delete({ where: { id: plan.id } });
    return reply.status(204).send();
  });

  /* ---------- Linked projects ---------- */

  app.post<{ Params: { planId: string } }>("/api/v1/plans/:planId/projects", base, async (req, reply) => {
    const { plan, access } = await loadPlan(req.params.planId, req.userId);
    requireWrite(access);
    const body = parseBody(z.object({ projectId: z.string().uuid() }).strict(), req.body);
    await assertProjectReadable(body.projectId, req.userId);
    try {
      await prisma.planProject.create({ data: { planId: plan.id, projectId: body.projectId } });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Project already linked to this plan");
      throw err;
    }
    return reply.status(201).send({ planId: plan.id, projectId: body.projectId });
  });

  app.delete<{ Params: { planId: string; projectId: string } }>(
    "/api/v1/plans/:planId/projects/:projectId",
    base,
    async (req, reply) => {
      const { plan, access } = await loadPlan(req.params.planId, req.userId);
      requireWrite(access);
      const link = await prisma.planProject.findUnique({
        where: { planId_projectId: { planId: plan.id, projectId: req.params.projectId } },
      });
      if (!link) throw notFound("Project not in plan");
      await prisma.$transaction(async (tx) => {
        await tx.planItem.deleteMany({
          where: { planId: plan.id, issue: { projectId: req.params.projectId } },
        });
        await tx.planProject.delete({ where: { planId_projectId: { planId: plan.id, projectId: req.params.projectId } } });
      });
      return reply.status(204).send();
    },
  );

  /* ---------- Items ---------- */

  const assertIssueLinkable = async (planId: string, issueId: string, userId: string) => {
    const issue = await prisma.issue.findUnique({
      where: { id: issueId },
      select: { id: true, projectId: true },
    });
    if (!issue) throw notFound("Issue not found");
    const role = await getProjectRole(prisma, issue.projectId, userId);
    if (!role) throw notFound("Issue not found");
    const linked = await prisma.planProject.findUnique({
      where: { planId_projectId: { planId, projectId: issue.projectId } },
    });
    if (!linked) throw validationError("Issue's project is not part of this plan");
    return issue;
  };

  app.post<{ Params: { planId: string } }>("/api/v1/plans/:planId/items", base, async (req, reply) => {
    const { plan, access } = await loadPlan(req.params.planId, req.userId);
    requireWrite(access);
    const body = parseBody(itemCreateSchema, req.body);
    const plannedStart = parseDateOnly(body.plannedStart);
    const plannedEnd = parseDateOnly(body.plannedEnd);
    if (plannedEnd < plannedStart) throw validationError("plannedEnd must be on or after plannedStart");
    const issue = await assertIssueLinkable(plan.id, body.issueId, req.userId);
    try {
      const created = await prisma.planItem.create({
        data: { planId: plan.id, issueId: issue.id, plannedStart, plannedEnd, notes: body.notes },
        include: { issue: { select: { id: true, number: true, title: true, status: true, issueKey: true, estimate: true, assigneeId: true, projectId: true } } },
      });
      return reply.status(201).send(serializeItem(created));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Issue already on this plan");
      throw err;
    }
  });

  app.patch<{ Params: { planId: string; itemId: string } }>(
    "/api/v1/plans/:planId/items/:itemId",
    base,
    async (req, reply) => {
      const { plan, access } = await loadPlan(req.params.planId, req.userId);
      requireWrite(access);
      const body = parseBody(itemPatchSchema, req.body);
      const existing = await prisma.planItem.findFirst({
        where: { id: req.params.itemId, planId: plan.id },
      });
      if (!existing) throw notFound("Plan item not found");
      const start = body.plannedStart ? parseDateOnly(body.plannedStart) : existing.plannedStart;
      const end = body.plannedEnd ? parseDateOnly(body.plannedEnd) : existing.plannedEnd;
      if (end < start) throw validationError("plannedEnd must be on or after plannedStart");
      const updated = await prisma.planItem.update({
        where: { id: existing.id },
        data: {
          ...(body.plannedStart ? { plannedStart: start } : {}),
          ...(body.plannedEnd ? { plannedEnd: end } : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
        },
        include: { issue: { select: { id: true, number: true, title: true, status: true, issueKey: true, estimate: true, assigneeId: true, projectId: true } } },
      });
      return reply.send(serializeItem(updated));
    },
  );

  app.delete<{ Params: { planId: string; itemId: string } }>(
    "/api/v1/plans/:planId/items/:itemId",
    base,
    async (req, reply) => {
      const { plan, access } = await loadPlan(req.params.planId, req.userId);
      requireWrite(access);
      const existing = await prisma.planItem.findFirst({
        where: { id: req.params.itemId, planId: plan.id },
      });
      if (!existing) throw notFound("Plan item not found");
      await prisma.planItem.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  /* ---------- Capacity + auto-schedule (shared over plan/scenario items) ---------- */

  const computeCapacity = (
    items: SchedulableItem[],
    from: Date,
    to: Date,
    capacityPointsPerWeek: number | null,
  ) => {
    const weeks: Array<{ weekStart: string; loadPoints: number; overCapacity: boolean }> = [];
    for (let w = mondayOf(from); w <= mondayOf(to); w = new Date(w.getTime() + 7 * DAY)) {
      const load = items
        .filter((i) => i.plannedStart >= w && i.plannedStart < new Date(w.getTime() + 7 * DAY))
        .reduce((s, i) => s + (i.estimate ?? 0), 0);
      weeks.push({
        weekStart: dateKey(w),
        loadPoints: load,
        overCapacity: capacityPointsPerWeek !== null && load > capacityPointsPerWeek,
      });
    }
    const byAssignee = new Map<string, number>();
    for (const i of items) {
      if (i.plannedStart >= from && i.plannedStart <= to && i.assigneeId) {
        byAssignee.set(i.assigneeId, (byAssignee.get(i.assigneeId) ?? 0) + (i.estimate ?? 0));
      }
    }
    return {
      from: dateKey(from),
      to: dateKey(to),
      capacityPointsPerWeek,
      totalPoints: items.reduce((s, i) => s + (i.estimate ?? 0), 0),
      weeks,
      byAssignee: [...byAssignee.entries()].map(([userId, points]) => ({ userId, points })),
      overCapacityWeeks: weeks.filter((w) => w.overCapacity).map((w) => w.weekStart),
    };
  };

  const autoSchedule = async (items: SchedulableItem[], baseStart: Date) => {
    const issueIds = items.map((i) => i.issueId);
    const links = issueIds.length
      ? await prisma.issueLink.findMany({
          where: { type: "blocks", issueId: { in: issueIds }, linkedIssueId: { in: issueIds } },
          select: { issueId: true, linkedIssueId: true },
        })
      : [];
    const byIssue = new Map(items.map((i) => [i.issueId, i]));
    const blockersOf = new Map<string, string[]>(items.map((i) => [i.issueId, []]));
    for (const l of links) blockersOf.get(l.linkedIssueId)?.push(l.issueId);

    const scheduled = new Map<string, { start: Date; end: Date }>();
    const visiting = new Set<string>();
    const visit = (issueId: string): { start: Date; end: Date } => {
      const done = scheduled.get(issueId);
      if (done) return done;
      if (visiting.has(issueId)) throw conflict("Dependency cycle among plan items");
      visiting.add(issueId);
      const item = byIssue.get(issueId)!;
      let start = baseStart;
      for (const blockerId of blockersOf.get(issueId) ?? []) {
        const blockerEnd = visit(blockerId).end;
        if (blockerEnd > start) start = blockerEnd;
      }
      const windowDays = Math.round((item.plannedEnd.getTime() - item.plannedStart.getTime()) / DAY);
      const duration = windowDays > 0 ? windowDays : Math.max(1, item.estimate ?? 1);
      const result = { start, end: new Date(start.getTime() + duration * DAY) };
      visiting.delete(issueId);
      scheduled.set(issueId, result);
      return result;
    };
    for (const item of items) visit(item.issueId);
    return scheduled;
  };

  const parseRange = (query: { from?: string; to?: string }, fallback: { start: Date; end: Date }) => {
    const from = query.from ? parseDateOnly(query.from) : fallback.start;
    const to = query.to ? parseDateOnly(query.to) : fallback.end;
    if (to < from) throw validationError("to must be on or after from");
    return { from, to };
  };
  const parseCapacity = (raw: string | undefined): number | null => {
    if (raw === undefined) return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) throw validationError("capacityPointsPerWeek must be a positive integer");
    return n;
  };

  const toSchedulable = (rows: Array<{ id: string; issueId: string; plannedStart: Date; plannedEnd: Date; issue: { estimate: number | null; assigneeId: string | null } }>): SchedulableItem[] =>
    rows.map((r) => ({ id: r.id, issueId: r.issueId, plannedStart: r.plannedStart, plannedEnd: r.plannedEnd, estimate: r.issue.estimate, assigneeId: r.issue.assigneeId }));

  app.get<{ Params: { planId: string } }>("/api/v1/plans/:planId/capacity", base, async (req, reply) => {
    const { plan } = await loadPlan(req.params.planId, req.userId);
    const query = req.query as { from?: string; to?: string; capacityPointsPerWeek?: string };
    const { from, to } = parseRange(query, { start: plan.startDate, end: plan.endDate });
    const rows = await prisma.planItem.findMany({
      where: { planId: plan.id },
      include: { issue: { select: { estimate: true, assigneeId: true } } },
    });
    return reply.send(computeCapacity(toSchedulable(rows), from, to, parseCapacity(query.capacityPointsPerWeek)));
  });

  app.post<{ Params: { planId: string } }>("/api/v1/plans/:planId/auto-schedule", base, async (req, reply) => {
    const { plan, access } = await loadPlan(req.params.planId, req.userId);
    requireWrite(access);
    const body = parseBody(autoScheduleSchema, req.body ?? {});
    const baseStart = body.baseStart ? parseDateOnly(body.baseStart) : plan.startDate;
    const rows = await prisma.planItem.findMany({
      where: { planId: plan.id },
      include: { issue: { select: { estimate: true, assigneeId: true, id: true, number: true, title: true, status: true, issueKey: true, projectId: true } } },
    });
    const scheduled = await autoSchedule(toSchedulable(rows), baseStart);
    const updated = await prisma.$transaction(async (tx) => {
      const out = [];
      for (const row of rows) {
        const s = scheduled.get(row.issueId)!;
        out.push(await tx.planItem.update({
          where: { id: row.id },
          data: { plannedStart: s.start, plannedEnd: s.end },
          include: { issue: { select: { id: true, number: true, title: true, status: true, issueKey: true, estimate: true, assigneeId: true, projectId: true } } },
        }));
      }
      return out;
    });
    return reply.send({ items: updated.map(serializeItem) });
  });

  /* ---------- Scenarios ---------- */

  const scenarioInPlan = async (planId: string, scenarioId: string) => {
    const scenario = await prisma.planScenario.findFirst({ where: { id: scenarioId, planId } });
    if (!scenario) throw notFound("Scenario not found");
    return scenario;
  };

  app.post<{ Params: { planId: string } }>("/api/v1/plans/:planId/scenarios", base, async (req, reply) => {
    const { plan, access } = await loadPlan(req.params.planId, req.userId);
    requireWrite(access);
    const body = parseBody(scenarioCreateSchema, req.body);
    const created = await prisma.$transaction(async (tx) => {
      const scenario = await tx.planScenario.create({
        data: {
          planId: plan.id,
          name: body.name,
          capacityPointsPerWeek: body.capacityPointsPerWeek ?? null,
          createdById: req.userId,
        },
      });
      const items = await tx.planItem.findMany({ where: { planId: plan.id } });
      if (items.length) {
        await tx.planScenarioItem.createMany({
          data: items.map((i) => ({ scenarioId: scenario.id, issueId: i.issueId, plannedStart: i.plannedStart, plannedEnd: i.plannedEnd })),
        });
      }
      return scenario;
    });
    const withCount = await prisma.planScenario.findUnique({
      where: { id: created.id },
      include: { _count: { select: { items: true } } },
    });
    return reply.status(201).send({
      id: withCount!.id,
      planId: withCount!.planId,
      name: withCount!.name,
      capacityPointsPerWeek: withCount!.capacityPointsPerWeek,
      itemCount: withCount!._count.items,
      createdAt: withCount!.createdAt.toISOString(),
    });
  });

  app.get<{ Params: { planId: string } }>("/api/v1/plans/:planId/scenarios", base, async (req, reply) => {
    const { plan } = await loadPlan(req.params.planId, req.userId);
    const rows = await prisma.planScenario.findMany({
      where: { planId: plan.id },
      orderBy: [{ createdAt: "asc" }],
      include: { _count: { select: { items: true } } },
    });
    return reply.send({
      items: rows.map((s) => ({
        id: s.id, planId: s.planId, name: s.name,
        capacityPointsPerWeek: s.capacityPointsPerWeek, itemCount: s._count.items,
        createdAt: s.createdAt.toISOString(),
      })),
    });
  });

  app.get<{ Params: { planId: string; scenarioId: string } }>(
    "/api/v1/plans/:planId/scenarios/:scenarioId",
    base,
    async (req, reply) => {
      const { plan } = await loadPlan(req.params.planId, req.userId);
      const scenario = await scenarioInPlan(plan.id, req.params.scenarioId);
      const items = await prisma.planScenarioItem.findMany({
        where: { scenarioId: scenario.id },
        orderBy: [{ plannedStart: "asc" }],
        include: { issue: { select: { id: true, number: true, title: true, status: true, issueKey: true, estimate: true, assigneeId: true, projectId: true } } },
      });
      return reply.send({
        id: scenario.id,
        planId: scenario.planId,
        name: scenario.name,
        capacityPointsPerWeek: scenario.capacityPointsPerWeek,
        createdAt: scenario.createdAt.toISOString(),
        items: items.map((i) => serializeItem({ ...i, scenarioId: scenario.id })),
      });
    },
  );

  app.delete<{ Params: { planId: string; scenarioId: string } }>(
    "/api/v1/plans/:planId/scenarios/:scenarioId",
    base,
    async (req, reply) => {
      const { plan, access } = await loadPlan(req.params.planId, req.userId);
      requireWrite(access);
      const scenario = await scenarioInPlan(plan.id, req.params.scenarioId);
      await prisma.planScenario.delete({ where: { id: scenario.id } });
      return reply.status(204).send();
    },
  );

  app.patch<{ Params: { planId: string; scenarioId: string; itemId: string } }>(
    "/api/v1/plans/:planId/scenarios/:scenarioId/items/:itemId",
    base,
    async (req, reply) => {
      const { plan, access } = await loadPlan(req.params.planId, req.userId);
      requireWrite(access);
      const scenario = await scenarioInPlan(plan.id, req.params.scenarioId);
      const body = parseBody(
        z.object({
          plannedStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          plannedEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        }).strict(),
        req.body,
      );
      const existing = await prisma.planScenarioItem.findFirst({
        where: { id: req.params.itemId, scenarioId: scenario.id },
      });
      if (!existing) throw notFound("Scenario item not found");
      const start = body.plannedStart ? parseDateOnly(body.plannedStart) : existing.plannedStart;
      const end = body.plannedEnd ? parseDateOnly(body.plannedEnd) : existing.plannedEnd;
      if (end < start) throw validationError("plannedEnd must be on or after plannedStart");
      const updated = await prisma.planScenarioItem.update({
        where: { id: existing.id },
        data: {
          ...(body.plannedStart ? { plannedStart: start } : {}),
          ...(body.plannedEnd ? { plannedEnd: end } : {}),
        },
        include: { issue: { select: { id: true, number: true, title: true, status: true, issueKey: true, estimate: true, assigneeId: true, projectId: true } } },
      });
      return reply.send(serializeItem({ ...updated, scenarioId: scenario.id }));
    },
  );

  app.post<{ Params: { planId: string; scenarioId: string } }>(
    "/api/v1/plans/:planId/scenarios/:scenarioId/auto-schedule",
    base,
    async (req, reply) => {
      const { plan, access } = await loadPlan(req.params.planId, req.userId);
      requireWrite(access);
      const scenario = await scenarioInPlan(plan.id, req.params.scenarioId);
      const body = parseBody(autoScheduleSchema, req.body ?? {});
      const baseStart = body.baseStart ? parseDateOnly(body.baseStart) : plan.startDate;
      const rows = await prisma.planScenarioItem.findMany({
        where: { scenarioId: scenario.id },
        include: { issue: { select: { estimate: true, assigneeId: true, id: true, number: true, title: true, status: true, issueKey: true, projectId: true } } },
      });
      const scheduled = await autoSchedule(toSchedulable(rows), baseStart);
      const updated = await prisma.$transaction(async (tx) => {
        const out = [];
        for (const row of rows) {
          const s = scheduled.get(row.issueId)!;
          out.push(await tx.planScenarioItem.update({
            where: { id: row.id },
            data: { plannedStart: s.start, plannedEnd: s.end },
            include: { issue: { select: { id: true, number: true, title: true, status: true, issueKey: true, estimate: true, assigneeId: true, projectId: true } } },
          }));
        }
        return out;
      });
      return reply.send({ items: updated.map((i) => serializeItem({ ...i, scenarioId: scenario.id })) });
    },
  );

  app.get<{ Params: { planId: string; scenarioId: string } }>(
    "/api/v1/plans/:planId/scenarios/:scenarioId/capacity",
    base,
    async (req, reply) => {
      const { plan } = await loadPlan(req.params.planId, req.userId);
      const scenario = await scenarioInPlan(plan.id, req.params.scenarioId);
      const query = req.query as { from?: string; to?: string };
      const { from, to } = parseRange(query, { start: plan.startDate, end: plan.endDate });
      const rows = await prisma.planScenarioItem.findMany({
        where: { scenarioId: scenario.id },
        include: { issue: { select: { estimate: true, assigneeId: true } } },
      });
      return reply.send(computeCapacity(toSchedulable(rows), from, to, scenario.capacityPointsPerWeek));
    },
  );
}
