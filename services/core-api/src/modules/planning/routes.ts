import type { FastifyInstance } from "fastify";
import type { Cycle, Milestone, PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { conflict, notFound, validationError } from "../../lib/errors.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { recordActivity } from "../../storage/activity.js";

/**
 * Cycles + milestones (Step 7c), nested under projects.
 * Reads: any effective member (`project.read`). Writes: `project.update`
 * (owner/maintainer effective role). Progress is computed live from issue
 * statuses; burndown is a snapshot approximation documented in CONTRACTS
 * (no assignment history table in v1).
 */

const cycleCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    startDate: z.string().datetime(),
    endDate: z.string().datetime(),
  })
  .strict();
const cyclePatchSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
  })
  .strict();
const milestoneCreateSchema = z
  .object({
    name: z.string().min(1).max(200),
    description: z.string().max(10_000).default(""),
    dueDate: z.string().datetime().nullable().optional(),
  })
  .strict();
const milestonePatchSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(10_000).optional(),
    dueDate: z.string().datetime().nullable().optional(),
  })
  .strict();

interface Progress {
  total: number;
  byStatus: { open: number; in_progress: number; done: number };
  percentDone: number;
}

function progressFrom(rows: Array<{ status: string }>): Progress {
  const byStatus = { open: 0, in_progress: 0, done: 0 };
  for (const r of rows) {
    if (r.status === "open" || r.status === "in_progress" || r.status === "done") {
      byStatus[r.status]++;
    }
  }
  const total = rows.length;
  return {
    total,
    byStatus,
    percentDone: total === 0 ? 0 : Math.round((byStatus.done / total) * 1000) / 10,
  };
}

const serializeCycle = (c: Cycle, progress?: Progress) => ({
  id: c.id,
  projectId: c.projectId,
  name: c.name,
  startDate: c.startDate.toISOString(),
  endDate: c.endDate.toISOString(),
  completedAt: c.completedAt?.toISOString() ?? null,
  createdAt: c.createdAt.toISOString(),
  updatedAt: c.updatedAt.toISOString(),
  ...(progress ? { progress } : {}),
});

const serializeMilestone = (m: Milestone, progress?: Progress) => ({
  id: m.id,
  projectId: m.projectId,
  name: m.name,
  description: m.description,
  dueDate: m.dueDate?.toISOString() ?? null,
  completedAt: m.completedAt?.toISOString() ?? null,
  createdAt: m.createdAt.toISOString(),
  updatedAt: m.updatedAt.toISOString(),
  ...(progress ? { progress } : {}),
});

export function registerPlanningRoutes(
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

  /* ---------- Cycles ---------- */

  app.post<{ Params: { id: string } }>("/api/v1/projects/:id/cycles", base, async (req, reply) => {
    await writeRole(req);
    const body = parseBody(cycleCreateSchema, req.body);
    const start = new Date(body.startDate);
    const end = new Date(body.endDate);
    if (end.getTime() < start.getTime()) throw validationError("endDate must be on or after startDate");
    const cycle = await prisma.$transaction(async (tx) => {
      const created = await tx.cycle.create({
        data: { projectId: req.params.id, name: body.name, startDate: start, endDate: end },
      });
      await recordActivity(tx, {
        projectId: req.params.id,
        actorId: req.userId,
        type: "cycle.created",
        subjectType: "cycle",
        subjectId: created.id,
        metadata: { name: created.name },
      });
      return created;
    });
    return reply.status(201).send(serializeCycle(cycle, { total: 0, byStatus: { open: 0, in_progress: 0, done: 0 }, percentDone: 0 }));
  });

  app.get<{ Params: { id: string } }>("/api/v1/projects/:id/cycles", base, async (req, reply) => {
    await readRole(req);
    const cycles = await prisma.cycle.findMany({
      where: { projectId: req.params.id },
      orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
      include: { issues: { select: { status: true } } },
    });
    return reply.send({ items: cycles.map((c) => serializeCycle(c, progressFrom(c.issues))) });
  });

  const cycleOr404 = async (projectId: string, cycleId: string) => {
    const cycle = await prisma.cycle.findFirst({ where: { id: cycleId, projectId } });
    if (!cycle) throw notFound("Cycle not found");
    return cycle;
  };

  app.get<{ Params: { id: string; cycleId: string } }>(
    "/api/v1/projects/:id/cycles/:cycleId",
    base,
    async (req, reply) => {
      await readRole(req);
      const cycle = await cycleOr404(req.params.id, req.params.cycleId);
      const rows = await prisma.issue.findMany({
        where: { cycleId: cycle.id },
        select: { status: true },
      });
      return reply.send(serializeCycle(cycle, progressFrom(rows)));
    },
  );

  app.patch<{ Params: { id: string; cycleId: string } }>(
    "/api/v1/projects/:id/cycles/:cycleId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(cyclePatchSchema, req.body);
      const cycle = await cycleOr404(req.params.id, req.params.cycleId);
      if (cycle.completedAt) throw conflict("Cycle already completed");
      const start = body.startDate ? new Date(body.startDate) : cycle.startDate;
      const end = body.endDate ? new Date(body.endDate) : cycle.endDate;
      if (end.getTime() < start.getTime()) throw validationError("endDate must be on or after startDate");
      const updated = await prisma.cycle.update({
        where: { id: cycle.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.startDate !== undefined ? { startDate: start } : {}),
          ...(body.endDate !== undefined ? { endDate: end } : {}),
        },
      });
      return reply.send(serializeCycle(updated));
    },
  );

  app.delete<{ Params: { id: string; cycleId: string } }>(
    "/api/v1/projects/:id/cycles/:cycleId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const cycle = await cycleOr404(req.params.id, req.params.cycleId);
      await prisma.cycle.delete({ where: { id: cycle.id } });
      return reply.status(204).send();
    },
  );

  app.post<{ Params: { id: string; cycleId: string } }>(
    "/api/v1/projects/:id/cycles/:cycleId/complete",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(
        z.object({ carryOverToCycleId: z.string().uuid().nullable().optional() }).strict(),
        req.body ?? {},
      );
      const result = await prisma.$transaction(async (tx) => {
        const cycle = await tx.cycle.findFirst({ where: { id: req.params.cycleId, projectId: req.params.id } });
        if (!cycle) throw notFound("Cycle not found");
        if (cycle.completedAt) throw conflict("Cycle already completed");
        let carriedOver = 0;
        if (body.carryOverToCycleId) {
          if (body.carryOverToCycleId === cycle.id) {
            throw validationError("carryOverToCycleId must be a different cycle");
          }
          const next = await tx.cycle.findFirst({
            where: { id: body.carryOverToCycleId, projectId: req.params.id },
          });
          if (!next) throw validationError("carryOverToCycleId must belong to this project");
          if (next.completedAt) throw conflict("Carry-over cycle already completed");
          const moved = await tx.issue.updateMany({
            where: { cycleId: cycle.id, status: { not: "done" } },
            data: { cycleId: next.id },
          });
          carriedOver = moved.count;
        }
        const completed = await tx.cycle.update({
          where: { id: cycle.id },
          data: { completedAt: new Date() },
        });
        await recordActivity(tx, {
          projectId: req.params.id,
          actorId: req.userId,
          type: "cycle.completed",
          subjectType: "cycle",
          subjectId: cycle.id,
          metadata: { name: cycle.name, carriedOver },
        });
        return { completed, carriedOver };
      });
      return reply.send({ ...serializeCycle(result.completed), carriedOver: result.carriedOver });
    },
  );

  app.get<{ Params: { id: string; cycleId: string } }>(
    "/api/v1/projects/:id/cycles/:cycleId/progress",
    base,
    async (req, reply) => {
      await readRole(req);
      const cycle = await cycleOr404(req.params.id, req.params.cycleId);
      const rows = await prisma.issue.findMany({
        where: { cycleId: cycle.id },
        select: { status: true },
      });
      return reply.send({ cycleId: cycle.id, ...progressFrom(rows) });
    },
  );

  app.get<{ Params: { id: string; cycleId: string } }>(
    "/api/v1/projects/:id/cycles/:cycleId/burndown",
    base,
    async (req, reply) => {
      await readRole(req);
      const cycle = await cycleOr404(req.params.id, req.params.cycleId);
      const rows = await prisma.issue.findMany({
        where: { cycleId: cycle.id },
        select: { status: true, createdAt: true, updatedAt: true },
      });
      const startMs = cycle.startDate.getTime();
      const endMs = cycle.endDate.getTime();
      const todayEnd = Date.now() + 24 * 60 * 60 * 1000;
      const lastMs = Math.min(endMs, cycle.completedAt?.getTime() ?? todayEnd);
      const total = rows.length;
      const points: Array<{ date: string; remaining: number; ideal: number }> = [];
      for (let dayMs = startMs; dayMs <= lastMs && points.length <= 366; dayMs += 24 * 60 * 60 * 1000) {
        const dayEnd = dayMs + 24 * 60 * 60 * 1000;
        const remaining = rows.filter(
          (r) => r.createdAt.getTime() < dayEnd && !(r.status === "done" && r.updatedAt.getTime() < dayEnd),
        ).length;
        const span = Math.max(endMs - startMs, 24 * 60 * 60 * 1000);
        const ideal = Math.max(0, Math.round(total * (1 - (dayMs - startMs) / span) * 10) / 10);
        points.push({ date: new Date(dayMs).toISOString(), remaining, ideal });
      }
      return reply.send({
        cycleId: cycle.id,
        startDate: cycle.startDate.toISOString(),
        endDate: cycle.endDate.toISOString(),
        total,
        points,
      });
    },
  );

  /* ---------- Milestones ---------- */

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/milestones",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(milestoneCreateSchema, req.body);
      const milestone = await prisma.$transaction(async (tx) => {
        const created = await tx.milestone.create({
          data: {
            projectId: req.params.id,
            name: body.name,
            description: body.description,
            dueDate: body.dueDate ? new Date(body.dueDate) : null,
          },
        });
        await recordActivity(tx, {
          projectId: req.params.id,
          actorId: req.userId,
          type: "milestone.created",
          subjectType: "milestone",
          subjectId: created.id,
          metadata: { name: created.name },
        });
        return created;
      });
      return reply.status(201).send(
        serializeMilestone(milestone, { total: 0, byStatus: { open: 0, in_progress: 0, done: 0 }, percentDone: 0 }),
      );
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/milestones",
    base,
    async (req, reply) => {
      await readRole(req);
      const milestones = await prisma.milestone.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
        include: { issues: { select: { status: true } } },
      });
      return reply.send({
        items: milestones.map((m) => serializeMilestone(m, progressFrom(m.issues))),
      });
    },
  );

  const milestoneOr404 = async (projectId: string, milestoneId: string) => {
    const milestone = await prisma.milestone.findFirst({
      where: { id: milestoneId, projectId },
    });
    if (!milestone) throw notFound("Milestone not found");
    return milestone;
  };

  app.patch<{ Params: { id: string; milestoneId: string } }>(
    "/api/v1/projects/:id/milestones/:milestoneId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(milestonePatchSchema, req.body);
      const milestone = await milestoneOr404(req.params.id, req.params.milestoneId);
      if (milestone.completedAt) throw conflict("Milestone already completed");
      const updated = await prisma.milestone.update({
        where: { id: milestone.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.dueDate !== undefined
            ? { dueDate: body.dueDate ? new Date(body.dueDate) : null }
            : {}),
        },
      });
      return reply.send(serializeMilestone(updated));
    },
  );

  app.delete<{ Params: { id: string; milestoneId: string } }>(
    "/api/v1/projects/:id/milestones/:milestoneId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const milestone = await milestoneOr404(req.params.id, req.params.milestoneId);
      await prisma.milestone.delete({ where: { id: milestone.id } });
      return reply.status(204).send();
    },
  );

  app.post<{ Params: { id: string; milestoneId: string } }>(
    "/api/v1/projects/:id/milestones/:milestoneId/complete",
    base,
    async (req, reply) => {
      await writeRole(req);
      const completed = await prisma.$transaction(async (tx) => {
        const milestone = await tx.milestone.findFirst({
          where: { id: req.params.milestoneId, projectId: req.params.id },
        });
        if (!milestone) throw notFound("Milestone not found");
        if (milestone.completedAt) throw conflict("Milestone already completed");
        const updated = await tx.milestone.update({
          where: { id: milestone.id },
          data: { completedAt: new Date() },
        });
        await recordActivity(tx, {
          projectId: req.params.id,
          actorId: req.userId,
          type: "milestone.completed",
          subjectType: "milestone",
          subjectId: milestone.id,
          metadata: { name: milestone.name },
        });
        return updated;
      });
      return reply.send(serializeMilestone(completed));
    },
  );

  app.get<{ Params: { id: string; milestoneId: string } }>(
    "/api/v1/projects/:id/milestones/:milestoneId/progress",
    base,
    async (req, reply) => {
      await readRole(req);
      const milestone = await milestoneOr404(req.params.id, req.params.milestoneId);
      const rows = await prisma.issue.findMany({
        where: { milestoneId: milestone.id },
        select: { status: true },
      });
      return reply.send({ milestoneId: milestone.id, ...progressFrom(rows) });
    },
  );

  /* ---------- Components + versions/releases (Step 7m) ---------- */

  const componentCreateSchema = z
    .object({ name: z.string().min(1).max(100), description: z.string().max(2000).default("") })
    .strict();
  const componentPatchSchema = z
    .object({
      name: z.string().min(1).max(100).optional(),
      description: z.string().max(2000).optional(),
    })
    .strict();
  const versionCreateSchema = z
    .object({
      name: z.string().min(1).max(100),
      description: z.string().max(2000).default(""),
      releaseDate: z.string().datetime().nullable().optional(),
    })
    .strict();
  const versionPatchSchema = z
    .object({
      name: z.string().min(1).max(100).optional(),
      description: z.string().max(2000).optional(),
      releaseDate: z.string().datetime().nullable().optional(),
    })
    .strict();

  const serializeComponent = (c: { id: string; projectId: string; name: string; description: string; createdAt: Date; updatedAt: Date }) => ({
    id: c.id,
    projectId: c.projectId,
    name: c.name,
    description: c.description,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  });
  const serializeVersion = (v: { id: string; projectId: string; name: string; description: string; releaseDate: Date | null; releasedAt: Date | null; createdAt: Date; updatedAt: Date }, progress?: Progress) => ({
    id: v.id,
    projectId: v.projectId,
    name: v.name,
    description: v.description,
    releaseDate: v.releaseDate?.toISOString() ?? null,
    releasedAt: v.releasedAt?.toISOString() ?? null,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
    ...(progress ? { progress } : {}),
  });

  const isUnique = (err: unknown) =>
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/components",
    base,
    async (req, reply) => {
      await readRole(req);
      const rows = await prisma.component.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ name: "asc" }],
        include: { _count: { select: { issues: true } } },
      });
      return reply.send({ items: rows.map((r) => ({ ...serializeComponent(r), issueCount: r._count.issues })) });
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/components",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(componentCreateSchema, req.body);
      try {
        const created = await prisma.component.create({
          data: { projectId: req.params.id, name: body.name, description: body.description },
        });
        return reply.status(201).send(serializeComponent(created));
      } catch (err) {
        if (isUnique(err)) throw conflict("Component name already exists in this project");
        throw err;
      }
    },
  );
  app.patch<{ Params: { id: string; componentId: string } }>(
    "/api/v1/projects/:id/components/:componentId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(componentPatchSchema, req.body);
      const existing = await prisma.component.findFirst({
        where: { id: req.params.componentId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Component not found");
      try {
        const updated = await prisma.component.update({
          where: { id: existing.id },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.description !== undefined ? { description: body.description } : {}),
          },
        });
        return reply.send(serializeComponent(updated));
      } catch (err) {
        if (isUnique(err)) throw conflict("Component name already exists in this project");
        throw err;
      }
    },
  );
  app.delete<{ Params: { id: string; componentId: string } }>(
    "/api/v1/projects/:id/components/:componentId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await prisma.component.findFirst({
        where: { id: req.params.componentId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Component not found");
      await prisma.component.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  const versionOr404 = async (projectId: string, versionId: string) => {
    const v = await prisma.version.findFirst({ where: { id: versionId, projectId } });
    if (!v) throw notFound("Version not found");
    return v;
  };
  const versionProgress = async (projectId: string, versionId: string): Promise<Progress> => {
    const rows = await prisma.issue.findMany({
      where: { projectId },
      select: { status: true, versionId: true, affectedVersionIds: true },
    });
    const mine = rows.filter(
      (r) => r.versionId === versionId || ((r.affectedVersionIds as string[]) ?? []).includes(versionId),
    );
    return progressFrom(mine);
  };

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/versions",
    base,
    async (req, reply) => {
      await readRole(req);
      const rows = await prisma.version.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ releaseDate: "desc" }, { createdAt: "desc" }],
      });
      const items = [];
      for (const v of rows) items.push(serializeVersion(v, await versionProgress(req.params.id, v.id)));
      return reply.send({ items });
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/versions",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(versionCreateSchema, req.body);
      try {
        const created = await prisma.version.create({
          data: {
            projectId: req.params.id,
            name: body.name,
            description: body.description,
            releaseDate: body.releaseDate ? new Date(body.releaseDate) : null,
          },
        });
        return reply.status(201).send(serializeVersion(created));
      } catch (err) {
        if (isUnique(err)) throw conflict("Version name already exists in this project");
        throw err;
      }
    },
  );
  app.patch<{ Params: { id: string; versionId: string } }>(
    "/api/v1/projects/:id/versions/:versionId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(versionPatchSchema, req.body);
      const existing = await versionOr404(req.params.id, req.params.versionId);
      try {
        const updated = await prisma.version.update({
          where: { id: existing.id },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.description !== undefined ? { description: body.description } : {}),
            ...(body.releaseDate !== undefined
              ? { releaseDate: body.releaseDate ? new Date(body.releaseDate) : null }
              : {}),
          },
        });
        return reply.send(serializeVersion(updated));
      } catch (err) {
        if (isUnique(err)) throw conflict("Version name already exists in this project");
        throw err;
      }
    },
  );
  app.delete<{ Params: { id: string; versionId: string } }>(
    "/api/v1/projects/:id/versions/:versionId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await versionOr404(req.params.id, req.params.versionId);
      await prisma.version.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );
  app.post<{ Params: { id: string; versionId: string } }>(
    "/api/v1/projects/:id/versions/:versionId/release",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await versionOr404(req.params.id, req.params.versionId);
      const updated = await prisma.version.update({
        where: { id: existing.id },
        data: { releasedAt: new Date() },
      });
      return reply.send(serializeVersion(updated, await versionProgress(req.params.id, updated.id)));
    },
  );
  app.get<{ Params: { id: string; versionId: string } }>(
    "/api/v1/projects/:id/versions/:versionId/progress",
    base,
    async (req, reply) => {
      await readRole(req);
      const existing = await versionOr404(req.params.id, req.params.versionId);
      return reply.send({ versionId: existing.id, ...(await versionProgress(req.params.id, existing.id)) });
    },
  );
}
