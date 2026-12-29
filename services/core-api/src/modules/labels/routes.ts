import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { conflict, notFound } from "../../lib/errors.js";
import { serializeLabel } from "../../lib/serialize.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { recordActivity } from "../../storage/activity.js";

const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "color must be #rrggbb");
const createLabelSchema = z
  .object({
    name: z.string().min(1).max(50),
    color: colorSchema.optional(),
  })
  .strict();
const patchLabelSchema = z
  .object({
    name: z.string().min(1).max(50).optional(),
    color: colorSchema.optional(),
  })
  .strict();

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

/** Project labels (planning fields): anyone who can work issues can create;
 *  renaming/recoloring/deleting is maintainer+ (`project.update`). */
export function registerLabelRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/labels",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "issues.read");
      const labels = await prisma.label.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      return reply.send({ items: labels.map(serializeLabel) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/labels",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "issues.create");
      const body = parseBody(createLabelSchema, req.body);
      try {
        const label = await prisma.$transaction(async (tx) => {
          const created = await tx.label.create({
            data: {
              projectId: req.params.id,
              name: body.name,
              color: body.color ?? "#2563eb",
            },
          });
          await recordActivity(tx, {
            projectId: req.params.id,
            actorId: req.userId,
            type: "label.created",
            subjectType: "label",
            subjectId: created.id,
            metadata: { labelId: created.id },
          });
          return created;
        });
        return reply.status(201).send(serializeLabel(label));
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw conflict("A label with that name already exists in this project");
        }
        throw err;
      }
    },
  );

  app.patch<{ Params: { id: string; labelId: string } }>(
    "/api/v1/projects/:id/labels/:labelId",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.update");
      const body = parseBody(patchLabelSchema, req.body);
      try {
        const label = await prisma.$transaction(async (tx) => {
          const existing = await tx.label.findFirst({
            where: { id: req.params.labelId, projectId: req.params.id },
          });
          if (!existing) throw notFound("Label not found");
          const updated = await tx.label.update({
            where: { id: existing.id },
            data: {
              ...(body.name !== undefined ? { name: body.name } : {}),
              ...(body.color !== undefined ? { color: body.color } : {}),
            },
          });
          const changedFields = (Object.keys(body) as Array<keyof typeof body>).filter(
            (k) => body[k] !== undefined,
          );
          if (changedFields.length > 0) {
            await recordActivity(tx, {
              projectId: req.params.id,
              actorId: req.userId,
              type: "label.updated",
              subjectType: "label",
              subjectId: updated.id,
              metadata: { labelId: updated.id, changedFields },
            });
          }
          return updated;
        });
        return reply.send(serializeLabel(label));
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw conflict("A label with that name already exists in this project");
        }
        throw err;
      }
    },
  );

  app.delete<{ Params: { id: string; labelId: string } }>(
    "/api/v1/projects/:id/labels/:labelId",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.update");
      await prisma.$transaction(async (tx) => {
        const existing = await tx.label.findFirst({
          where: { id: req.params.labelId, projectId: req.params.id },
        });
        if (!existing) throw notFound("Label not found");
        await tx.label.delete({ where: { id: existing.id } });
        await recordActivity(tx, {
          projectId: req.params.id,
          actorId: req.userId,
          type: "label.deleted",
          subjectType: "label",
          subjectId: existing.id,
          metadata: { labelId: existing.id },
        });
      });
      return reply.status(204).send();
    },
  );
}
