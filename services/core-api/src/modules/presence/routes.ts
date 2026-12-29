import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { forbidden } from "../../lib/errors.js";
import { serializePresence } from "../../lib/presence.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { listProjectPresence, touchPresence } from "../../storage/presence.js";

/**
 * Presence (online status): freshness of `users.last_seen_at`.
 * - POST /me/presence — web heartbeat while a project room is open (30s).
 * - GET /projects/:id/presence — member-scoped snapshot (non-member 404).
 * Live flips arrive as ws-service `presence` frames (§4); REST is the truth
 * the client refetches after them, exactly like domain events.
 */
export function registerPresenceRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  app.post("/api/v1/me/presence", base, async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && origin !== config.webOrigin) throw forbidden("Bad origin");
    parseBody(z.object({}).strict(), req.body ?? {});
    const user = await prisma.user.findUnique({
      where: { id: req.userId },
      select: { status: true },
    });
    const lastSeenAt = await touchPresence(prisma, req.userId);
    return reply.send({
      ...serializePresence({
        userId: req.userId,
        status: user?.status ?? "available",
        lastSeenAt,
      }),
    });
  });

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/presence",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.read");
      const rows = await listProjectPresence(prisma, req.params.id);
      return reply.send({ items: rows.map((r) => serializePresence(r)) });
    },
  );
}
