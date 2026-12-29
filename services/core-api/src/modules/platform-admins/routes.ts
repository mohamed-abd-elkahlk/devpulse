import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PlatformAdmin, PlatformAdminRole, PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import { PLATFORM_ADMIN_ROLES } from "@devpulse/shared-types";
import { hashPassword, verifyPassword } from "../../auth/passwords.js";
import type { Config } from "../../config.js";
import { ApiError, conflict, unauthorized } from "../../lib/errors.js";
import { cursorWhere, decodeCursor, encodeCursor, parseLimit } from "../../lib/pagination.js";
import { parseBody } from "../../lib/validate.js";
import { tokenMatches } from "../internal/routes.js";

const DUMMY_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$ZHVtbXlzYWx0ZHVtbXk$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const roleSchema = z.enum(PLATFORM_ADMIN_ROLES);
const usernameSchema = z
  .string()
  .min(3)
  .max(50)
  .regex(/^[a-z0-9._-]+$/, "username must be lowercase letters, digits, '.', '_' or '-'");
const actorSchema = z
  .object({
    adminId: z.string().uuid().nullable().optional(),
    username: z.string().min(1).max(100),
  })
  .strict();

const verifySchema = z
  .object({
    username: z.string().min(1).max(100),
    password: z.string().min(1).max(128),
  })
  .strict();
const createSchema = z
  .object({
    actor: actorSchema,
    username: usernameSchema,
    password: z.string().min(12).max(128),
    role: roleSchema.default("viewer"),
    displayName: z.string().max(100).nullable().optional(),
  })
  .strict();
const patchSchema = z
  .object({
    actor: actorSchema,
    role: roleSchema.optional(),
    disabled: z.boolean().optional(),
    displayName: z.string().max(100).nullable().optional(),
    password: z.string().min(12).max(128).optional(),
  })
  .strict()
  .refine(
    (b) =>
      b.role !== undefined ||
      b.disabled !== undefined ||
      b.displayName !== undefined ||
      b.password !== undefined,
    { message: "Nothing to update" },
  );
const auditCreateSchema = z
  .object({
    actorAdminId: z.string().uuid().nullable().optional(),
    actorUsername: z.string().min(1).max(100),
    action: z
      .string()
      .regex(/^[a-z][a-z0-9_.]{0,79}$/, "action must be dotted lowercase"),
    targetType: z.string().max(50).nullable().optional(),
    targetId: z.string().max(100).nullable().optional(),
    metadata: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .optional(),
  })
  .strict();

function serializeAdmin(a: PlatformAdmin) {
  return {
    id: a.id,
    username: a.username,
    displayName: a.displayName,
    role: a.role,
    disabledAt: a.disabledAt?.toISOString() ?? null,
    lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

/**
 * Platform-admin identity store (slice 2b), called only by the admin BFF with
 * ADMIN_INTERNAL_TOKEN. Authorization (viewer/operator/platform_admin) is
 * enforced at the BFF session boundary; this token is the trust boundary
 * here — the BFF is a trusted server, never browser code. Self-demotion and
 * last-platform_admin guards live in the mutation transaction regardless.
 */
export function registerPlatformAdminRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const requireToken = async (req: FastifyRequest): Promise<void> => {
    if (!tokenMatches(req.headers["x-internal-token"] as string | undefined, config.adminInternalToken)) {
      throw unauthorized("Invalid internal token");
    }
  };
  const base = { preHandler: requireToken };
  const root = "/internal/v1/platform-admins";

  app.post(`${root}/auth/verify`, base, async (req, reply) => {
    const body = parseBody(verifySchema, req.body);
    const username = body.username.trim().toLowerCase();
    const admin = await prisma.platformAdmin.findUnique({ where: { username } });
    // Verify against a dummy hash on miss/disabled so timing stays uniform.
    const passwordOk = await verifyPassword(admin?.passwordHash ?? DUMMY_HASH, body.password).catch(
      () => false,
    );
    if (!admin || admin.disabledAt || !passwordOk) throw unauthorized("Invalid credentials");
    await prisma.platformAdmin.update({
      where: { id: admin.id },
      data: { lastLoginAt: new Date() },
    });
    return reply.send({
      admin: { id: admin.id, username: admin.username, role: admin.role },
    });
  });

  app.get(root, base, async (_req, reply) => {
    const admins = await prisma.platformAdmin.findMany({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return reply.send({ items: admins.map(serializeAdmin) });
  });

  app.post(root, base, async (req, reply) => {
    const body = parseBody(createSchema, req.body);
    try {
      const created = await prisma.$transaction(async (tx) => {
        const admin = await tx.platformAdmin.create({
          data: {
            username: body.username,
            displayName: body.displayName ?? null,
            passwordHash: await hashPassword(body.password),
            role: body.role as PlatformAdminRole,
          },
        });
        await tx.adminAuditEvent.create({
          data: {
            actorAdminId: body.actor.adminId ?? null,
            actorUsername: body.actor.username,
            action: "platform_admin.created",
            targetType: "platform_admin",
            targetId: admin.id,
            metadata: { username: admin.username, role: admin.role },
          },
        });
        return admin;
      });
      return reply.status(201).send(serializeAdmin(created));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Username already taken");
      throw err;
    }
  });

  app.patch<{ Params: { id: string } }>(`${root}/:id`, base, async (req, reply) => {
    const body = parseBody(patchSchema, req.body);
    const updated = await prisma.$transaction(async (tx) => {
      const target = await tx.platformAdmin.findUnique({ where: { id: req.params.id } });
      if (!target) throw new ApiError("NOT_FOUND", "Not found");
      const demotingSelf =
        body.actor.adminId === target.id &&
        ((body.role !== undefined && body.role !== "platform_admin") || body.disabled === true);
      if (demotingSelf) throw conflict("You cannot demote or disable your own account");
      const losesLastAdmin =
        target.role === "platform_admin" &&
        !target.disabledAt &&
        ((body.role !== undefined && body.role !== "platform_admin") || body.disabled === true);
      if (losesLastAdmin) {
        const active = await tx.platformAdmin.count({
          where: { role: "platform_admin", disabledAt: null },
        });
        if (active <= 1) throw conflict("Cannot demote or disable the last platform admin");
      }
      const changedFields: string[] = [];
      const next = await tx.platformAdmin.update({
        where: { id: target.id },
        data: {
          ...(body.role !== undefined ? { role: body.role as PlatformAdminRole } : {}),
          ...(body.disabled !== undefined
            ? { disabledAt: body.disabled ? new Date() : null }
            : {}),
          ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
          ...(body.password !== undefined
            ? { passwordHash: await hashPassword(body.password) }
            : {}),
        },
      });
      if (body.role !== undefined) changedFields.push("role");
      if (body.disabled !== undefined) changedFields.push("disabled");
      if (body.displayName !== undefined) changedFields.push("displayName");
      if (body.password !== undefined) changedFields.push("password");
      await tx.adminAuditEvent.create({
        data: {
          actorAdminId: body.actor.adminId ?? null,
          actorUsername: body.actor.username,
          action: "platform_admin.updated",
          targetType: "platform_admin",
          targetId: target.id,
          metadata: {
            username: target.username,
            changedFields: changedFields.join(","),
            ...(body.role !== undefined ? { role: body.role } : {}),
          },
        },
      });
      return next;
    });
    return reply.send(serializeAdmin(updated));
  });

  app.post(`${root}/audit`, base, async (req, reply) => {
    const body = parseBody(auditCreateSchema, req.body);
    const row = await prisma.adminAuditEvent.create({
      data: {
        actorAdminId: body.actorAdminId ?? null,
        actorUsername: body.actorUsername,
        action: body.action,
        targetType: body.targetType ?? null,
        targetId: body.targetId ?? null,
        metadata: body.metadata ?? {},
      },
    });
    return reply.status(201).send({
      id: row.id,
      actorAdminId: row.actorAdminId,
      actorUsername: row.actorUsername,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      metadata: row.metadata,
      createdAt: row.createdAt.toISOString(),
    });
  });

  app.get(`${root}/audit`, base, async (req, reply) => {
    const query = req.query as { cursor?: string; limit?: string };
    const limit = parseLimit(query.limit);
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const rows = await prisma.adminAuditEvent.findMany({
      ...(cursor ? { where: cursorWhere(cursor, "desc") } : {}),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map((r) => ({
      id: r.id,
      actorAdminId: r.actorAdminId,
      actorUsername: r.actorUsername,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      metadata: r.metadata,
      createdAt: r.createdAt.toISOString(),
    }));
    const last = rows[limit - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
        : null;
    return reply.send({ items, nextCursor });
  });
}
