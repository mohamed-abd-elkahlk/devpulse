import type { FastifyInstance } from "fastify";
import type { PrismaClient, SavedView } from "../../generated/prisma/client.js";
import { z } from "zod";
import { ISSUE_PRIORITIES, ISSUE_STATUSES } from "@devpulse/shared-types";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { notFound } from "../../lib/errors.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

/** Filter set a saved view applies to the issues list/board. Mirrors the
 *  GET /projects/:id/issues filter params; unknown keys rejected so a view
 *  can never smuggle query params the list endpoint would ignore/misread. */
const viewQuerySchema = z
  .object({
    status: z.enum(ISSUE_STATUSES).optional(),
    priority: z.enum(ISSUE_PRIORITIES).optional(),
    labelId: z.string().uuid().optional(),
    assigneeId: z.string().uuid().optional(),
    q: z.string().max(100).optional(),
  })
  .strict();

const createViewSchema = z
  .object({
    name: z.string().min(1).max(100),
    query: viewQuerySchema.default({}),
    shared: z.boolean().default(false),
  })
  .strict();
const patchViewSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    query: viewQuerySchema.optional(),
    shared: z.boolean().optional(),
  })
  .strict();

const serializeView = (v: SavedView) => ({
  id: v.id,
  projectId: v.projectId,
  userId: v.userId,
  name: v.name,
  query: v.query,
  shared: v.shared,
  createdAt: v.createdAt.toISOString(),
  updatedAt: v.updatedAt.toISOString(),
});

export function registerViewRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/views",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.read");
      const views = await prisma.savedView.findMany({
        where: {
          projectId: req.params.id,
          OR: [{ userId: req.userId }, { shared: true }],
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      });
      return reply.send({ items: views.map(serializeView) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/views",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.read");
      const body = parseBody(createViewSchema, req.body);
      const view = await prisma.savedView.create({
        data: {
          projectId: req.params.id,
          userId: req.userId,
          name: body.name,
          query: body.query,
          shared: body.shared,
        },
      });
      return reply.status(201).send(serializeView(view));
    },
  );

  const ownViewOr404 = async (projectId: string, viewId: string, userId: string) => {
    const view = await prisma.savedView.findFirst({
      where: { id: viewId, projectId, userId },
    });
    if (!view) throw notFound("View not found");
    return view;
  };

  app.patch<{ Params: { id: string; viewId: string } }>(
    "/api/v1/projects/:id/views/:viewId",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.read");
      const body = parseBody(patchViewSchema, req.body);
      await ownViewOr404(req.params.id, req.params.viewId, req.userId);
      const updated = await prisma.savedView.update({
        where: { id: req.params.viewId },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.query !== undefined ? { query: body.query } : {}),
          ...(body.shared !== undefined ? { shared: body.shared } : {}),
        },
      });
      return reply.send(serializeView(updated));
    },
  );

  app.delete<{ Params: { id: string; viewId: string } }>(
    "/api/v1/projects/:id/views/:viewId",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.read");
      await ownViewOr404(req.params.id, req.params.viewId, req.userId);
      await prisma.savedView.delete({ where: { id: req.params.viewId } });
      return reply.status(204).send();
    },
  );
}
