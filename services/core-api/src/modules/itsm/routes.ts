import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { conflict, forbidden, notFound, validationError } from "../../lib/errors.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { CHANGE_RISKS, CHANGE_STATUSES, CHANGE_TYPES, PIR_OUTCOMES, PROBLEM_STATUSES } from "../../lib/enums.js";

/**
 * ITSM (saved-for-later backlog #3, builds on the service desk):
 * incidents are overlays on ordinary issues — impact×urgency (1–3 each)
 * computes the issue priority (9 urgent, 6 high, 3–4 medium, 1–2 low);
 * MTTA = firstResponseAt − issue.createdAt, MTTR = resolvedAt − createdAt.
 * Problems link incident issues and track root cause/workaround through
 * known_error. Changes overlay an issue with CAB approvals (maintainer+,
 * never the creator), a scheduled window (change calendar), and a PIR.
 * Writes need issues.update; CAB decisions need project.update.
 */

const impactUrgency = z.number().int().min(1).max(3);

function priorityFor(impact: number, urgency: number): "urgent" | "high" | "medium" | "low" {
  const score = impact * urgency;
  if (score >= 9) return "urgent";
  if (score >= 6) return "high";
  if (score >= 3) return "medium";
  return "low";
}

const incidentCreateSchema = z
  .object({
    issueId: z.string().uuid(),
    impact: impactUrgency,
    urgency: impactUrgency,
    category: z.string().max(100).default(""),
    majorIncident: z.boolean().default(false),
    detectedAt: z.string().datetime().optional(),
  })
  .strict();
const incidentPatchSchema = z
  .object({
    impact: impactUrgency.optional(),
    urgency: impactUrgency.optional(),
    category: z.string().max(100).optional(),
    majorIncident: z.boolean().optional(),
    detectedAt: z.string().datetime().optional(),
    resolvedAt: z.string().datetime().nullable().optional(),
  })
  .strict();

const problemCreateSchema = z
  .object({
    title: z.string().min(1).max(200),
    description: z.string().max(10_000).default(""),
    status: z.enum(PROBLEM_STATUSES).default("open"),
    rootCause: z.string().max(10_000).default(""),
    workaround: z.string().max(10_000).default(""),
  })
  .strict();
const problemPatchSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    description: z.string().max(10_000).optional(),
    status: z.enum(PROBLEM_STATUSES).optional(),
    rootCause: z.string().max(10_000).optional(),
    workaround: z.string().max(10_000).optional(),
  })
  .strict();

const changeCreateSchema = z
  .object({
    issueId: z.string().uuid(),
    changeType: z.enum(CHANGE_TYPES),
    risk: z.enum(CHANGE_RISKS),
    implementationPlan: z.string().max(10_000).default(""),
    backoutPlan: z.string().max(10_000).default(""),
    scheduledStart: z.string().datetime().nullable().optional(),
    scheduledEnd: z.string().datetime().nullable().optional(),
  })
  .strict();
const changePatchSchema = z
  .object({
    changeType: z.enum(CHANGE_TYPES).optional(),
    risk: z.enum(CHANGE_RISKS).optional(),
    implementationPlan: z.string().max(10_000).optional(),
    backoutPlan: z.string().max(10_000).optional(),
    scheduledStart: z.string().datetime().nullable().optional(),
    scheduledEnd: z.string().datetime().nullable().optional(),
  })
  .strict();
const cabSchema = z
  .object({ decision: z.enum(["approved", "rejected"]), comment: z.string().max(2000).default("") })
  .strict();
const pirSchema = z
  .object({ outcome: z.enum(PIR_OUTCOMES), notes: z.string().max(10_000).default("") })
  .strict();

type CabEntry = { approverId: string; decision: string; comment: string; at: string };

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export function registerItsmRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  const readRole = async (projectId: string, userId: string) => {
    const role = await requireMembership(prisma, projectId, userId);
    requirePermission(role, "project.read");
    return role;
  };
  const writeRole = async (projectId: string, userId: string) => {
    const role = await requireMembership(prisma, projectId, userId);
    requirePermission(role, "issues.update");
    return role;
  };

  const issueInProject = async (projectId: string, issueId: string) => {
    const issue = await prisma.issue.findFirst({
      where: { id: issueId, projectId },
      select: { id: true, number: true, title: true, status: true, priority: true, issueKey: true, createdAt: true, firstResponseAt: true, slaBreachedAt: true },
    });
    if (!issue) throw notFound("Issue not found");
    return issue;
  };

  const serializeIncident = (i: {
    id: string; issueId: string; projectId: string; impact: number; urgency: number;
    category: string; majorIncident: boolean; detectedAt: Date; resolvedAt: Date | null;
    createdAt: Date; updatedAt: Date;
    issue?: { id: string; number: number; title: string; status: string; priority: string; issueKey: string | null } | null;
  }) => ({
    id: i.id,
    issueId: i.issueId,
    projectId: i.projectId,
    impact: i.impact,
    urgency: i.urgency,
    score: i.impact * i.urgency,
    computedPriority: priorityFor(i.impact, i.urgency),
    category: i.category,
    majorIncident: i.majorIncident,
    detectedAt: i.detectedAt.toISOString(),
    resolvedAt: i.resolvedAt?.toISOString() ?? null,
    createdAt: i.createdAt.toISOString(),
    updatedAt: i.updatedAt.toISOString(),
    issue: i.issue ?? null,
  });

  const serializeProblem = (p: {
    id: string; projectId: string; title: string; description: string; status: string;
    rootCause: string; workaround: string; createdById: string; createdAt: Date; updatedAt: Date;
    _count?: { incidentLinks: number };
  }) => ({
    id: p.id,
    projectId: p.projectId,
    title: p.title,
    description: p.description,
    status: p.status,
    rootCause: p.rootCause,
    workaround: p.workaround,
    createdById: p.createdById,
    incidentCount: p._count?.incidentLinks ?? 0,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  });

  const serializeChange = (c: {
    id: string; issueId: string; projectId: string; changeType: string; risk: string; status: string;
    implementationPlan: string; backoutPlan: string; scheduledStart: Date | null; scheduledEnd: Date | null;
    cabApprovals: unknown; pir: unknown; createdById: string; createdAt: Date; updatedAt: Date;
    issue?: { id: string; number: number; title: string; status: string; issueKey: string | null } | null;
  }) => ({
    id: c.id,
    issueId: c.issueId,
    projectId: c.projectId,
    changeType: c.changeType,
    risk: c.risk,
    status: c.status,
    implementationPlan: c.implementationPlan,
    backoutPlan: c.backoutPlan,
    scheduledStart: c.scheduledStart?.toISOString() ?? null,
    scheduledEnd: c.scheduledEnd?.toISOString() ?? null,
    cabApprovals: c.cabApprovals,
    pir: c.pir ?? null,
    createdById: c.createdById,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    issue: c.issue ?? null,
  });

  const incidentInclude = {
    issue: { select: { id: true, number: true, title: true, status: true, priority: true, issueKey: true } },
  } as const;
  const changeInclude = {
    issue: { select: { id: true, number: true, title: true, status: true, issueKey: true } },
  } as const;

  /* ---------- Incidents ---------- */

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/incidents",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(incidentCreateSchema, req.body);
      const issue = await issueInProject(req.params.id, body.issueId);
      try {
        const created = await prisma.$transaction(async (tx) => {
          const incident = await tx.incident.create({
            data: {
              issueId: issue.id,
              projectId: req.params.id,
              impact: body.impact,
              urgency: body.urgency,
              category: body.category,
              majorIncident: body.majorIncident,
              ...(body.detectedAt ? { detectedAt: new Date(body.detectedAt) } : {}),
            },
            include: incidentInclude,
          });
          await tx.issue.update({
            where: { id: issue.id },
            data: { priority: priorityFor(body.impact, body.urgency) },
          });
          return incident;
        });
        return reply.status(201).send(serializeIncident(created));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Issue is already classified as an incident");
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/incidents",
    base,
    async (req, reply) => {
      await readRole(req.params.id, req.userId);
      const query = req.query as { resolved?: string; major?: string };
      const rows = await prisma.incident.findMany({
        where: {
          projectId: req.params.id,
          ...(query.resolved === "true" ? { resolvedAt: { not: null } } : {}),
          ...(query.resolved === "false" ? { resolvedAt: null } : {}),
          ...(query.major === "true" ? { majorIncident: true } : {}),
        },
        orderBy: [{ detectedAt: "desc" }],
        take: 200,
        include: incidentInclude,
      });
      return reply.send({ items: rows.map(serializeIncident) });
    },
  );

  app.patch<{ Params: { id: string; incidentId: string } }>(
    "/api/v1/projects/:id/incidents/:incidentId",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(incidentPatchSchema, req.body);
      const existing = await prisma.incident.findFirst({
        where: { id: req.params.incidentId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Incident not found");
      const impact = body.impact ?? existing.impact;
      const urgency = body.urgency ?? existing.urgency;
      const updated = await prisma.$transaction(async (tx) => {
        const row = await tx.incident.update({
          where: { id: existing.id },
          data: {
            ...(body.impact !== undefined ? { impact: body.impact } : {}),
            ...(body.urgency !== undefined ? { urgency: body.urgency } : {}),
            ...(body.category !== undefined ? { category: body.category } : {}),
            ...(body.majorIncident !== undefined ? { majorIncident: body.majorIncident } : {}),
            ...(body.detectedAt ? { detectedAt: new Date(body.detectedAt) } : {}),
            ...(body.resolvedAt !== undefined
              ? { resolvedAt: body.resolvedAt ? new Date(body.resolvedAt) : null }
              : {}),
          },
          include: incidentInclude,
        });
        if (body.impact !== undefined || body.urgency !== undefined) {
          await tx.issue.update({
            where: { id: existing.issueId },
            data: { priority: priorityFor(impact, urgency) },
          });
        }
        return row;
      });
      return reply.send(serializeIncident(updated));
    },
  );

  app.post<{ Params: { id: string; incidentId: string } }>(
    "/api/v1/projects/:id/incidents/:incidentId/resolve",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      parseBody(z.object({}).strict(), req.body ?? {});
      const existing = await prisma.incident.findFirst({
        where: { id: req.params.incidentId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Incident not found");
      if (existing.resolvedAt) throw conflict("Incident already resolved");
      const updated = await prisma.incident.update({
        where: { id: existing.id },
        data: { resolvedAt: new Date() },
        include: incidentInclude,
      });
      return reply.send(serializeIncident(updated));
    },
  );

  /* ---------- Problems / known errors ---------- */

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/problems",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(problemCreateSchema, req.body);
      const created = await prisma.problem.create({
        data: { projectId: req.params.id, createdById: req.userId, ...body },
        include: { _count: { select: { incidentLinks: true } } },
      });
      return reply.status(201).send(serializeProblem(created));
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/problems",
    base,
    async (req, reply) => {
      await readRole(req.params.id, req.userId);
      const query = req.query as { status?: string };
      const rows = await prisma.problem.findMany({
        where: {
          projectId: req.params.id,
          ...(query.status && (PROBLEM_STATUSES as readonly string[]).includes(query.status)
            ? { status: query.status }
            : {}),
        },
        orderBy: [{ createdAt: "desc" }],
        take: 200,
        include: { _count: { select: { incidentLinks: true } } },
      });
      return reply.send({ items: rows.map(serializeProblem) });
    },
  );

  const problemInProject = async (projectId: string, problemId: string) => {
    const problem = await prisma.problem.findFirst({ where: { id: problemId, projectId } });
    if (!problem) throw notFound("Problem not found");
    return problem;
  };

  app.patch<{ Params: { id: string; problemId: string } }>(
    "/api/v1/projects/:id/problems/:problemId",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(problemPatchSchema, req.body);
      const existing = await problemInProject(req.params.id, req.params.problemId);
      const updated = await prisma.problem.update({
        where: { id: existing.id },
        data: body,
        include: { _count: { select: { incidentLinks: true } } },
      });
      return reply.send(serializeProblem(updated));
    },
  );

  app.post<{ Params: { id: string; problemId: string } }>(
    "/api/v1/projects/:id/problems/:problemId/incidents",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(z.object({ issueId: z.string().uuid() }).strict(), req.body);
      const problem = await problemInProject(req.params.id, req.params.problemId);
      const issue = await issueInProject(req.params.id, body.issueId);
      const incident = await prisma.incident.findUnique({ where: { issueId: issue.id } });
      if (!incident) throw validationError("Linked issue must be classified as an incident first");
      try {
        await prisma.problemIncident.create({ data: { problemId: problem.id, issueId: issue.id } });
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Incident already linked to this problem");
        throw err;
      }
      return reply.status(201).send({ problemId: problem.id, issueId: issue.id });
    },
  );

  app.get<{ Params: { id: string; problemId: string } }>(
    "/api/v1/projects/:id/problems/:problemId",
    base,
    async (req, reply) => {
      await readRole(req.params.id, req.userId);
      const problem = await problemInProject(req.params.id, req.params.problemId);
      const links = await prisma.problemIncident.findMany({
        where: { problemId: problem.id },
        include: {
          issue: { select: { id: true, number: true, title: true, status: true, issueKey: true } },
        },
      });
      return reply.send({
        ...serializeProblem({ ...problem, _count: { incidentLinks: links.length } }),
        incidents: links.map((l) => l.issue),
      });
    },
  );

  /* ---------- Changes / CAB / calendar / PIR ---------- */

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/changes",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(changeCreateSchema, req.body);
      const issue = await issueInProject(req.params.id, body.issueId);
      if (body.scheduledStart && body.scheduledEnd && new Date(body.scheduledEnd) <= new Date(body.scheduledStart)) {
        throw validationError("scheduledEnd must be after scheduledStart");
      }
      try {
        const created = await prisma.changeRequest.create({
          data: {
            issueId: issue.id,
            projectId: req.params.id,
            changeType: body.changeType,
            risk: body.risk,
            implementationPlan: body.implementationPlan,
            backoutPlan: body.backoutPlan,
            ...(body.scheduledStart !== undefined
              ? { scheduledStart: body.scheduledStart ? new Date(body.scheduledStart) : null }
              : {}),
            ...(body.scheduledEnd !== undefined
              ? { scheduledEnd: body.scheduledEnd ? new Date(body.scheduledEnd) : null }
              : {}),
            createdById: req.userId,
          },
          include: changeInclude,
        });
        return reply.status(201).send(serializeChange(created));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Issue already has a change request");
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/changes",
    base,
    async (req, reply) => {
      await readRole(req.params.id, req.userId);
      const query = req.query as { status?: string };
      const rows = await prisma.changeRequest.findMany({
        where: {
          projectId: req.params.id,
          ...(query.status && (CHANGE_STATUSES as readonly string[]).includes(query.status)
            ? { status: query.status }
            : {}),
        },
        orderBy: [{ scheduledStart: "asc" }, { createdAt: "desc" }],
        take: 200,
        include: changeInclude,
      });
      return reply.send({ items: rows.map(serializeChange) });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/changes/calendar",
    base,
    async (req, reply) => {
      await readRole(req.params.id, req.userId);
      const query = req.query as { from?: string; to?: string };
      const from = query.from ? new Date(query.from) : new Date(Date.now() - 7 * 86_400_000);
      const to = query.to ? new Date(query.to) : new Date(Date.now() + 30 * 86_400_000);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) {
        throw validationError("Invalid calendar range");
      }
      const rows = await prisma.changeRequest.findMany({
        where: {
          projectId: req.params.id,
          scheduledStart: { not: null, lt: to },
          OR: [{ scheduledEnd: null }, { scheduledEnd: { gt: from } }],
        },
        orderBy: [{ scheduledStart: "asc" }],
        take: 200,
        include: changeInclude,
      });
      return reply.send({ items: rows.map(serializeChange) });
    },
  );

  const changeInProject = async (projectId: string, changeId: string) => {
    const change = await prisma.changeRequest.findFirst({ where: { id: changeId, projectId } });
    if (!change) throw notFound("Change not found");
    return change;
  };

  app.patch<{ Params: { id: string; changeId: string } }>(
    "/api/v1/projects/:id/changes/:changeId",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(changePatchSchema, req.body);
      const existing = await changeInProject(req.params.id, req.params.changeId);
      const start = body.scheduledStart !== undefined
        ? (body.scheduledStart ? new Date(body.scheduledStart) : null)
        : existing.scheduledStart;
      const end = body.scheduledEnd !== undefined
        ? (body.scheduledEnd ? new Date(body.scheduledEnd) : null)
        : existing.scheduledEnd;
      if (start && end && end <= start) throw validationError("scheduledEnd must be after scheduledStart");
      const updated = await prisma.changeRequest.update({
        where: { id: existing.id },
        data: {
          ...(body.changeType !== undefined ? { changeType: body.changeType } : {}),
          ...(body.risk !== undefined ? { risk: body.risk } : {}),
          ...(body.implementationPlan !== undefined ? { implementationPlan: body.implementationPlan } : {}),
          ...(body.backoutPlan !== undefined ? { backoutPlan: body.backoutPlan } : {}),
          ...(body.scheduledStart !== undefined ? { scheduledStart: start } : {}),
          ...(body.scheduledEnd !== undefined ? { scheduledEnd: end } : {}),
        },
        include: changeInclude,
      });
      return reply.send(serializeChange(updated));
    },
  );

  app.post<{ Params: { id: string; changeId: string } }>(
    "/api/v1/projects/:id/changes/:changeId/cab",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.update");
      const body = parseBody(cabSchema, req.body);
      const existing = await changeInProject(req.params.id, req.params.changeId);
      if (existing.createdById === req.userId) throw forbidden("Change creator cannot CAB-approve their own change");
      if (!["proposed", "cab_review"].includes(existing.status)) {
        throw conflict(`Cannot CAB-decide a change in status ${existing.status}`);
      }
      const approvals = [...((existing.cabApprovals as CabEntry[]) ?? []), {
        approverId: req.userId,
        decision: body.decision,
        comment: body.comment,
        at: new Date().toISOString(),
      }];
      const status = body.decision === "approved" ? "approved" : "rejected";
      const updated = await prisma.changeRequest.update({
        where: { id: existing.id },
        data: { cabApprovals: approvals, status },
        include: changeInclude,
      });
      return reply.send(serializeChange(updated));
    },
  );

  app.post<{ Params: { id: string; changeId: string } }>(
    "/api/v1/projects/:id/changes/:changeId/schedule",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(
        z.object({ scheduledStart: z.string().datetime(), scheduledEnd: z.string().datetime() }).strict(),
        req.body,
      );
      const existing = await changeInProject(req.params.id, req.params.changeId);
      if (existing.status !== "approved") throw conflict(`Cannot schedule a change in status ${existing.status}`);
      if (new Date(body.scheduledEnd) <= new Date(body.scheduledStart)) {
        throw validationError("scheduledEnd must be after scheduledStart");
      }
      const updated = await prisma.changeRequest.update({
        where: { id: existing.id },
        data: {
          status: "scheduled",
          scheduledStart: new Date(body.scheduledStart),
          scheduledEnd: new Date(body.scheduledEnd),
        },
        include: changeInclude,
      });
      return reply.send(serializeChange(updated));
    },
  );

  app.post<{ Params: { id: string; changeId: string } }>(
    "/api/v1/projects/:id/changes/:changeId/implement",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      parseBody(z.object({}).strict(), req.body ?? {});
      const existing = await changeInProject(req.params.id, req.params.changeId);
      if (existing.status !== "scheduled") throw conflict(`Cannot implement a change in status ${existing.status}`);
      const updated = await prisma.changeRequest.update({
        where: { id: existing.id },
        data: { status: "implemented" },
        include: changeInclude,
      });
      return reply.send(serializeChange(updated));
    },
  );

  app.post<{ Params: { id: string; changeId: string } }>(
    "/api/v1/projects/:id/changes/:changeId/pir",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(pirSchema, req.body);
      const existing = await changeInProject(req.params.id, req.params.changeId);
      if (existing.status !== "implemented") throw conflict(`PIR requires status implemented, got ${existing.status}`);
      const updated = await prisma.changeRequest.update({
        where: { id: existing.id },
        data: {
          status: "reviewed",
          pir: { outcome: body.outcome, notes: body.notes, byId: req.userId, at: new Date().toISOString() },
        },
        include: changeInclude,
      });
      return reply.send(serializeChange(updated));
    },
  );

  /* ---------- Report ---------- */

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/itsm/report",
    base,
    async (req, reply) => {
      await readRole(req.params.id, req.userId);
      const query = req.query as { from?: string; to?: string };
      const from = query.from ? new Date(query.from) : new Date(0);
      const to = query.to ? new Date(query.to) : new Date();
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) {
        throw validationError("Invalid report range");
      }
      const [incidents, problems, changes] = await Promise.all([
        prisma.incident.findMany({
          where: { projectId: req.params.id, createdAt: { gte: from, lte: to } },
          include: {
            issue: { select: { createdAt: true, firstResponseAt: true, slaDueAt: true, slaBreachedAt: true, status: true } },
          },
        }),
        prisma.problem.findMany({
          where: { projectId: req.params.id, createdAt: { gte: from, lte: to } },
          select: { status: true },
        }),
        prisma.changeRequest.findMany({
          where: { projectId: req.params.id, createdAt: { gte: from, lte: to } },
          select: { status: true, pir: true },
        }),
      ]);

      const mean = (values: number[]): number | null =>
        values.length === 0 ? null : Math.round(values.reduce((s, v) => s + v, 0) / values.length);
      const now = Date.now();
      const mtta = mean(
        incidents
          .filter((i) => i.issue.firstResponseAt)
          .map((i) => (i.issue.firstResponseAt!.getTime() - i.issue.createdAt.getTime()) / 60_000),
      );
      const mttr = mean(
        incidents
          .filter((i) => i.resolvedAt)
          .map((i) => (i.resolvedAt!.getTime() - i.issue.createdAt.getTime()) / 60_000),
      );
      const breaches = incidents.filter(
        (i) =>
          i.issue.slaBreachedAt !== null ||
          (i.issue.slaDueAt !== null &&
            i.issue.slaDueAt.getTime() < now &&
            i.issue.firstResponseAt === null &&
            i.issue.status !== "done"),
      ).length;
      const byStatus = (rows: Array<{ status: string }>) => {
        const counts: Record<string, number> = {};
        for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
        return counts;
      };
      const implemented = changes.filter((c) => ["implemented", "reviewed"].includes(c.status)).length;
      const reviewed = changes.filter((c) => c.status === "reviewed").length;

      return reply.send({
        projectId: req.params.id,
        from: from.toISOString(),
        to: to.toISOString(),
        generatedAt: new Date().toISOString(),
        incidents: {
          total: incidents.length,
          open: incidents.filter((i) => !i.resolvedAt).length,
          major: incidents.filter((i) => i.majorIncident).length,
          mttaMinutes: mtta,
          mttrMinutes: mttr,
          slaBreaches: breaches,
        },
        problems: { total: problems.length, byStatus: byStatus(problems) },
        changes: {
          total: changes.length,
          byStatus: byStatus(changes),
          pirCompletion: implemented === 0 ? null : Math.round((reviewed / implemented) * 100),
        },
      });
    },
  );
}
