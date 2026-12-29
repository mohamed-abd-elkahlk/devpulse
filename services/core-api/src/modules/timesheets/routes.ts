import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import { getProjectRole, requireMembership, requirePermission } from "../../lib/authz.js";
import { conflict, forbidden, notFound, validationError } from "../../lib/errors.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

/**
 * Timesheets (saved-for-later backlog): per-user worklog entries on issues
 * plus a weekly submit→approve→lock lifecycle. Weeks start Mondays (UTC
 * calendar math on date-only values). Editing is blocked once a week
 * leaves draft (rejected weeks are editable again and reset to draft).
 * Approvers are maintainers/owners of any project shared with the owner.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDateOnly(value: string): Date {
  if (!DATE_RE.test(value)) throw validationError("date must be YYYY-MM-DD");
  const d = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw validationError("Invalid date");
  }
  return d;
}

function mondayOf(date: Date): Date {
  const offset = (date.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - offset));
}

const dateKey = (d: Date) => d.toISOString().slice(0, 10);

const worklogCreateSchema = z
  .object({
    issueId: z.string().uuid(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    minutes: z.number().int().min(1).max(1440),
    note: z.string().max(500).default(""),
  })
  .strict();
const worklogPatchSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    minutes: z.number().int().min(1).max(1440).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export function registerTimesheetRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  const weekStatus = async (txOrPrisma: PrismaClient, userId: string, monday: Date) => {
    const row = await txOrPrisma.timesheetWeek.findUnique({
      where: { userId_weekStart: { userId, weekStart: monday } },
      select: { status: true },
    });
    return row?.status ?? "draft";
  };

  const assertWeekEditable = async (userId: string, date: Date) => {
    const status = await weekStatus(prisma, userId, mondayOf(date));
    if (status !== "draft" && status !== "rejected") {
      throw conflict(`Timesheet week is ${status}`);
    }
    return status;
  };

  const reopenIfRejected = async (userId: string, monday: Date) => {
    await prisma.timesheetWeek.updateMany({
      where: { userId, weekStart: monday, status: "rejected" },
      data: { status: "draft", reviewedById: null, reviewedAt: null },
    });
  };

  const serializeWorklog = (w: {
    id: string; userId: string; issueId: string; date: Date; minutes: number; note: string;
    createdAt: Date; updatedAt: Date;
    issue?: { id: string; number: number; title: string; projectId: string } | null;
  }) => ({
    id: w.id,
    userId: w.userId,
    issueId: w.issueId,
    date: dateKey(w.date),
    minutes: w.minutes,
    note: w.note,
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
    issue: w.issue ?? null,
  });

  const issueSummary = { id: true, number: true, title: true, projectId: true } as const;

  app.post("/api/v1/me/worklogs", base, async (req, reply) => {
    const body = parseBody(worklogCreateSchema, req.body);
    const date = parseDateOnly(body.date);
    const issue = await prisma.issue.findUnique({
      where: { id: body.issueId },
      select: { id: true, projectId: true },
    });
    if (!issue) throw notFound("Issue not found");
    const role = await getProjectRole(prisma, issue.projectId, req.userId);
    if (!role) throw notFound("Issue not found");
    requirePermission(role, "issues.read");
    const priorStatus = await assertWeekEditable(req.userId, date);
    if (priorStatus === "rejected") await reopenIfRejected(req.userId, mondayOf(date));
    const saved = await prisma.worklog.upsert({
      where: { userId_issueId_date: { userId: req.userId, issueId: issue.id, date } },
      update: { minutes: body.minutes, note: body.note },
      create: { userId: req.userId, issueId: issue.id, date, minutes: body.minutes, note: body.note },
      include: { issue: { select: issueSummary } },
    });
    return reply.status(201).send(serializeWorklog(saved));
  });

  app.get("/api/v1/me/worklogs", base, async (req, reply) => {
    const query = req.query as { from?: string; to?: string };
    const where: { userId: string; date?: { gte?: Date; lte?: Date } } = { userId: req.userId };
    if (query.from) where.date = { ...where.date, gte: parseDateOnly(query.from) };
    if (query.to) where.date = { ...where.date, lte: parseDateOnly(query.to) };
    const rows = await prisma.worklog.findMany({
      where,
      orderBy: [{ date: "asc" }, { createdAt: "asc" }],
      include: { issue: { select: issueSummary } },
    });
    return reply.send({ items: rows.map(serializeWorklog) });
  });

  app.patch<{ Params: { id: string } }>(
    "/api/v1/me/worklogs/:id",
    base,
    async (req, reply) => {
      const body = parseBody(worklogPatchSchema, req.body);
      const existing = await prisma.worklog.findUnique({ where: { id: req.params.id } });
      if (!existing || existing.userId !== req.userId) throw notFound("Worklog not found");
      const targetDate = body.date ? parseDateOnly(body.date) : existing.date;
      const priorStatus = await assertWeekEditable(req.userId, targetDate);
      if (priorStatus === "rejected") await reopenIfRejected(req.userId, mondayOf(targetDate));
      const updated = await prisma.worklog.update({
        where: { id: existing.id },
        data: {
          ...(body.date !== undefined ? { date: targetDate } : {}),
          ...(body.minutes !== undefined ? { minutes: body.minutes } : {}),
          ...(body.note !== undefined ? { note: body.note } : {}),
        },
        include: { issue: { select: issueSummary } },
      });
      return reply.send(serializeWorklog(updated));
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/v1/me/worklogs/:id",
    base,
    async (req, reply) => {
      const existing = await prisma.worklog.findUnique({ where: { id: req.params.id } });
      if (!existing || existing.userId !== req.userId) throw notFound("Worklog not found");
      await assertWeekEditable(req.userId, existing.date);
      await prisma.worklog.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  const weekParam = (raw: string): Date => mondayOf(parseDateOnly(raw));

  app.get<{ Params: { weekStart: string } }>(
    "/api/v1/me/timesheets/:weekStart",
    base,
    async (req, reply) => {
      const monday = weekParam(req.params.weekStart);
      const weekEnd = new Date(monday.getTime() + 7 * 86_400_000);
      const [period, entries] = await Promise.all([
        prisma.timesheetWeek.findUnique({
          where: { userId_weekStart: { userId: req.userId, weekStart: monday } },
        }),
        prisma.worklog.findMany({
          where: { userId: req.userId, date: { gte: monday, lt: weekEnd } },
          orderBy: [{ date: "asc" }],
          include: { issue: { select: issueSummary } },
        }),
      ]);
      const byIssue = new Map<string, { issue: (typeof entries)[number]["issue"]; minutes: number }>();
      for (const e of entries) {
        const cur = byIssue.get(e.issueId) ?? { issue: e.issue, minutes: 0 };
        cur.minutes += e.minutes;
        byIssue.set(e.issueId, cur);
      }
      return reply.send({
        weekStart: dateKey(monday),
        status: period?.status ?? "draft",
        reviewedById: period?.reviewedById ?? null,
        reviewedAt: period?.reviewedAt?.toISOString() ?? null,
        totalMinutes: entries.reduce((s, e) => s + e.minutes, 0),
        entries: entries.map(serializeWorklog),
        byIssue: [...byIssue.entries()].map(([issueId, v]) => ({ issueId, minutes: v.minutes, issue: v.issue })),
      });
    },
  );

  app.post<{ Params: { weekStart: string } }>(
    "/api/v1/me/timesheets/:weekStart/submit",
    base,
    async (req, reply) => {
      const monday = weekParam(req.params.weekStart);
      const weekEnd = new Date(monday.getTime() + 7 * 86_400_000);
      const status = await weekStatus(prisma, req.userId, monday);
      if (status !== "draft" && status !== "rejected") {
        throw conflict(`Timesheet week is ${status}`);
      }
      const count = await prisma.worklog.count({
        where: { userId: req.userId, date: { gte: monday, lt: weekEnd } },
      });
      if (count === 0) throw validationError("Cannot submit an empty week");
      const saved = await prisma.timesheetWeek.upsert({
        where: { userId_weekStart: { userId: req.userId, weekStart: monday } },
        update: { status: "submitted", reviewedById: null, reviewedAt: null },
        create: { userId: req.userId, weekStart: monday, status: "submitted" },
      });
      return reply.send({
        weekStart: dateKey(saved.weekStart),
        status: saved.status,
        reviewedById: saved.reviewedById,
        reviewedAt: saved.reviewedAt?.toISOString() ?? null,
      });
    },
  );

  const assertApprover = async (actorId: string, ownerId: string) => {
    if (actorId === ownerId) throw forbidden("Cannot review your own timesheet");
    const [actorProjects, ownerProjects] = await Promise.all([
      prisma.projectMember.findMany({
        where: { userId: actorId, role: { in: ["owner", "maintainer"] } },
        select: { projectId: true },
      }),
      prisma.projectMember.findMany({ where: { userId: ownerId }, select: { projectId: true } }),
    ]);
    const ownerSet = new Set(ownerProjects.map((p) => p.projectId));
    if (!actorProjects.some((p) => ownerSet.has(p.projectId))) {
      throw forbidden("Approver must maintain a project the owner belongs to");
    }
  };

  const transition = async (reqUserId: string, ownerId: string, monday: Date, action: "approve" | "reject" | "lock") => {
    await assertApprover(reqUserId, ownerId);
    const status = await weekStatus(prisma, ownerId, monday);
    const expected: Record<string, string> = { approve: "submitted", reject: "submitted", lock: "approved" };
    if (status !== expected[action]) {
      throw conflict(`Cannot ${action} a timesheet in status ${status}`);
    }
    const next = action === "approve" ? "approved" : action === "reject" ? "rejected" : "locked";
    await prisma.timesheetWeek.update({
      where: { userId_weekStart: { userId: ownerId, weekStart: monday } },
      data: { status: next, reviewedById: reqUserId, reviewedAt: new Date() },
    });
    return next;
  };

  for (const action of ["approve", "reject", "lock"] as const) {
    app.post<{ Params: { userId: string; weekStart: string } }>(
      `/api/v1/timesheets/:userId/:weekStart/${action}`,
      base,
      async (req, reply) => {
        const monday = weekParam(req.params.weekStart);
        const status = await transition(req.userId, req.params.userId, monday, action);
        return reply.send({ userId: req.params.userId, weekStart: dateKey(monday), status });
      },
    );
  }

  app.get("/api/v1/timesheets/pending", base, async (req, reply) => {
    const led = await prisma.projectMember.findMany({
      where: { userId: req.userId, role: { in: ["owner", "maintainer"] } },
      select: { projectId: true },
    });
    const ledIds = led.map((p) => p.projectId);
    if (ledIds.length === 0) return reply.send({ items: [] });
    const members = await prisma.projectMember.findMany({
      where: { projectId: { in: ledIds }, userId: { not: req.userId } },
      select: { userId: true },
    });
    const ownerIds = [...new Set(members.map((m) => m.userId))];
    const rows = await prisma.timesheetWeek.findMany({
      where: { userId: { in: ownerIds }, status: "submitted" },
      orderBy: [{ weekStart: "desc" }],
      include: { user: { select: { id: true, email: true, name: true } } },
    });
    const withTotals = [];
    for (const row of rows) {
      const weekEnd = new Date(row.weekStart.getTime() + 7 * 86_400_000);
      const total = await prisma.worklog.aggregate({
        where: { userId: row.userId, date: { gte: row.weekStart, lt: weekEnd } },
        _sum: { minutes: true },
      });
      withTotals.push({
        userId: row.userId,
        weekStart: dateKey(row.weekStart),
        status: row.status,
        totalMinutes: total._sum.minutes ?? 0,
        user: row.user,
      });
    }
    return reply.send({ items: withTotals });
  });

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/reports/timesheet",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.read");
      const query = req.query as { from?: string; to?: string };
      const where: { date?: { gte?: Date; lte?: Date } } = {};
      if (query.from) where.date = { ...where.date, gte: parseDateOnly(query.from) };
      if (query.to) where.date = { ...where.date, lte: parseDateOnly(query.to) };
      const entries = await prisma.worklog.findMany({
        where: { issue: { projectId: req.params.id }, ...(where.date ? { date: where.date } : {}) },
        select: { userId: true, issueId: true, minutes: true },
      });
      const byUser = new Map<string, number>();
      const byIssue = new Map<string, number>();
      for (const e of entries) {
        byUser.set(e.userId, (byUser.get(e.userId) ?? 0) + e.minutes);
        byIssue.set(e.issueId, (byIssue.get(e.issueId) ?? 0) + e.minutes);
      }
      return reply.send({
        projectId: req.params.id,
        totalMinutes: entries.reduce((s, e) => s + e.minutes, 0),
        byUser: [...byUser.entries()].map(([userId, minutes]) => ({ userId, minutes })),
        byIssue: [...byIssue.entries()].map(([issueId, minutes]) => ({ issueId, minutes })),
      });
    },
  );
}
