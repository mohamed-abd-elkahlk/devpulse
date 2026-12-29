import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import type { Config } from "../../config.js";
import { notFound, validationError } from "../../lib/errors.js";
import { cursorWhere, decodeCursor, encodeCursor, parseLimit } from "../../lib/pagination.js";
import { serializeNotification } from "../../lib/serialize.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

/** In-app inbox: strictly own notifications (other users' ids 404). */
export function registerNotificationRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  app.get("/api/v1/notifications", base, async (req, reply) => {
    const query = req.query as { cursor?: string; limit?: string; unreadOnly?: string };
    if (query.unreadOnly !== undefined && query.unreadOnly !== "true" && query.unreadOnly !== "false") {
      throw validationError("unreadOnly must be true or false");
    }
    const limit = parseLimit(query.limit);
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const rows = await prisma.notification.findMany({
      where: {
        userId: req.userId,
        ...(query.unreadOnly === "true" ? { readAt: null } : {}),
        ...(cursor ? cursorWhere(cursor, "desc") : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      include: { actor: { select: { id: true, email: true, name: true } } },
    });
    const items = rows.slice(0, limit).map(serializeNotification);
    const last = rows[limit - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
        : null;
    return reply.send({ items, nextCursor });
  });

  app.get("/api/v1/notifications/unread-count", base, async (req, reply) => {
    const count = await prisma.notification.count({
      where: { userId: req.userId, readAt: null },
    });
    return reply.send({ count });
  });

  app.post("/api/v1/notifications/read-all", base, async (req, reply) => {
    const res = await prisma.notification.updateMany({
      where: { userId: req.userId, readAt: null },
      data: { readAt: new Date() },
    });
    return reply.send({ updated: res.count });
  });

  app.post<{ Params: { id: string } }>(
    "/api/v1/notifications/:id/read",
    base,
    async (req, reply) => {
      const existing = await prisma.notification.findFirst({
        where: { id: req.params.id, userId: req.userId },
        include: { actor: { select: { id: true, email: true, name: true } } },
      });
      if (!existing) throw notFound("Notification not found");
      const updated = existing.readAt
        ? existing
        : await prisma.notification.update({
            where: { id: existing.id },
            data: { readAt: new Date() },
            include: { actor: { select: { id: true, email: true, name: true } } },
          });
      return reply.send(serializeNotification(updated));
    },
  );
}
