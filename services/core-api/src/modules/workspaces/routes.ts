import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import { WORKSPACE_ROLES } from "@devpulse/shared-types";
import type { Config } from "../../config.js";
import {
  assertCanGrantWorkspaceRole,
  assertCanManageWorkspaceMember,
  requireWorkspaceMembership,
  requireWorkspaceRoleAtLeast,
} from "../../lib/authz.js";
import { conflict, notFound } from "../../lib/errors.js";
import { cursorWhere, decodeCursor, encodeCursor, parseLimit } from "../../lib/pagination.js";
import { INVITE_TTL_MS, newInviteToken, normalizeEmail } from "../../auth/invitations.js";
import { enqueueSendEmail } from "../../lib/jobs.js";
import { isOnline } from "../../lib/presence.js";
import { serializeInvitation, serializeProject } from "../../lib/serialize.js";
import type { Db } from "../../storage/db.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

const workspaceRoleSchema = z.enum(WORKSPACE_ROLES);
const createWorkspaceSchema = z.object({ name: z.string().min(1).max(100) }).strict();
const patchWorkspaceSchema = z.object({ name: z.string().min(1).max(100) }).strict();
const addMemberSchema = z
  .object({ email: z.string().email().max(254), role: workspaceRoleSchema.default("member") })
  .strict();

const userSelect = {
  id: true, email: true, name: true, title: true, timezone: true, status: true, lastSeenAt: true, avatarKey: true,
} as const;

function serializeWorkspaceMember(m: {
  workspaceId: string;
  userId: string;
  role: string;
  createdAt: Date;
  user: {
    id: string; email: string; name: string; title: string | null;
    timezone: string; status: string; lastSeenAt: Date | null; avatarKey?: string | null;
  } | null;
}) {
  const { avatarKey, ...userRest } = m.user ?? {};
  return {
    workspaceId: m.workspaceId,
    userId: m.userId,
    role: m.role,
    createdAt: m.createdAt.toISOString(),
    user: m.user
      ? {
          ...userRest,
          avatarUrl: avatarKey ? `/api/v1/users/${m.user.id}/avatar` : null,
          online: isOnline(m.user.lastSeenAt),
          lastSeenAt: m.user.lastSeenAt?.toISOString() ?? null,
        }
      : null,
  };
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export function registerWorkspaceRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  const recordWsActivity = async (
    db: Db,
    workspaceId: string,
    actorId: string | null,
    type: string,
    subjectType: string | null,
    subjectId: string | null,
    metadata: Record<string, unknown>,
  ) => {
    await db.workspaceActivity.create({
      data: { workspaceId, actorId, type, subjectType, subjectId, metadata: metadata as never },
    });
  };

  app.post("/api/v1/workspaces", base, async (req, reply) => {
    const body = parseBody(createWorkspaceSchema, req.body);
    const workspace = await prisma.$transaction(async (tx) => {
      const created = await tx.workspace.create({ data: { name: body.name } });
      await tx.workspaceMember.create({
        data: { workspaceId: created.id, userId: req.userId, role: "owner" },
      });
      await recordWsActivity(tx, created.id, req.userId, "workspace.created", "workspace", created.id, {});
      return created;
    });
    return reply.status(201).send({
      id: workspace.id,
      name: workspace.name,
      role: "owner",
      memberCount: 1,
      projectCount: 0,
      createdAt: workspace.createdAt.toISOString(),
      updatedAt: workspace.updatedAt.toISOString(),
    });
  });

  app.get("/api/v1/workspaces", base, async (req, reply) => {
    const memberships = await prisma.workspaceMember.findMany({
      where: { userId: req.userId },
      orderBy: [{ createdAt: "asc" }],
      include: {
        workspace: { include: { _count: { select: { members: true, projects: true } } } },
      },
    });
    return reply.send({
      items: memberships.map((m) => ({
        id: m.workspace.id,
        name: m.workspace.name,
        role: m.role,
        memberCount: m.workspace._count.members,
        projectCount: m.workspace._count.projects,
        createdAt: m.workspace.createdAt.toISOString(),
        updatedAt: m.workspace.updatedAt.toISOString(),
      })),
    });
  });

  app.get<{ Params: { id: string } }>("/api/v1/workspaces/:id", base, async (req, reply) => {
    const role = await requireWorkspaceMembership(prisma, req.params.id, req.userId);
    const workspace = await prisma.workspace.findUnique({
      where: { id: req.params.id },
      include: { _count: { select: { members: true, projects: true } } },
    });
    if (!workspace) throw notFound("Workspace not found");
    return reply.send({
      id: workspace.id,
      name: workspace.name,
      role,
      memberCount: workspace._count.members,
      projectCount: workspace._count.projects,
      createdAt: workspace.createdAt.toISOString(),
      updatedAt: workspace.updatedAt.toISOString(),
    });
  });

  app.patch<{ Params: { id: string } }>("/api/v1/workspaces/:id", base, async (req, reply) => {
    const role = await requireWorkspaceMembership(prisma, req.params.id, req.userId);
    requireWorkspaceRoleAtLeast(role, "admin");
    const body = parseBody(patchWorkspaceSchema, req.body);
    const workspace = await prisma.workspace.update({
      where: { id: req.params.id },
      data: { name: body.name },
      include: { _count: { select: { members: true, projects: true } } },
    });
    return reply.send({
      id: workspace.id,
      name: workspace.name,
      role,
      memberCount: workspace._count.members,
      projectCount: workspace._count.projects,
      createdAt: workspace.createdAt.toISOString(),
      updatedAt: workspace.updatedAt.toISOString(),
    });
  });

  app.get<{ Params: { id: string } }>(
    "/api/v1/workspaces/:id/projects",
    base,
    async (req, reply) => {
      await requireWorkspaceMembership(prisma, req.params.id, req.userId);
      const query = req.query as { cursor?: string; limit?: string };
      const limit = parseLimit(query.limit);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const rows = await prisma.project.findMany({
        where: {
          workspaceId: req.params.id,
          OR: [
            { members: { some: { userId: req.userId } } },
            { visibility: "workspace" },
          ],
          ...(cursor ? cursorWhere(cursor, "asc") : {}),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: limit + 1,
      });
      const items = rows.slice(0, limit).map(serializeProject);
      const last = rows[limit - 1];
      const nextCursor =
        rows.length > limit && last
          ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
          : null;
      return reply.send({ items, nextCursor });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/workspaces/:id/members",
    base,
    async (req, reply) => {
      await requireWorkspaceMembership(prisma, req.params.id, req.userId);
      const members = await prisma.workspaceMember.findMany({
        where: { workspaceId: req.params.id },
        orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
        include: { user: { select: userSelect } },
      });
      return reply.send({ items: members.map(serializeWorkspaceMember) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/workspaces/:id/members",
    base,
    async (req, reply) => {
      const role = await requireWorkspaceMembership(prisma, req.params.id, req.userId);
      requireWorkspaceRoleAtLeast(role, "admin");
      const body = parseBody(addMemberSchema, req.body);
      assertCanGrantWorkspaceRole(role, body.role ?? "member");
      const target = await prisma.user.findUnique({ where: { email: body.email } });
      if (!target) throw notFound("User not found");
      const existing = await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: req.params.id, userId: target.id } },
      });
      if (existing) throw conflict("User is already a workspace member");
      try {
        const member = await prisma.$transaction(async (tx) => {
          const created = await tx.workspaceMember.create({
            data: { workspaceId: req.params.id, userId: target.id, role: body.role },
            include: { user: { select: userSelect } },
          });
          await recordWsActivity(tx, req.params.id, req.userId, "member.added", "member", target.id, {
            userId: target.id,
            role: body.role,
          });
          return created;
        });
        return reply.status(201).send(serializeWorkspaceMember(member));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("User is already a workspace member");
        throw err;
      }
    },
  );

  app.patch<{ Params: { id: string; userId: string } }>(
    "/api/v1/workspaces/:id/members/:userId",
    base,
    async (req, reply) => {
      const role = await requireWorkspaceMembership(prisma, req.params.id, req.userId);
      requireWorkspaceRoleAtLeast(role, "admin");
      const body = parseBody(z.object({ role: workspaceRoleSchema }).strict(), req.body);
      const updated = await prisma.$transaction(async (tx) => {
        const target = await tx.workspaceMember.findUnique({
          where: {
            workspaceId_userId: { workspaceId: req.params.id, userId: req.params.userId },
          },
        });
        if (!target) throw notFound("Member not found");
        assertCanManageWorkspaceMember(role, target.role, body.role);
        if (target.role === "owner" && body.role !== "owner") {
          const ownerCount = await tx.workspaceMember.count({
            where: { workspaceId: req.params.id, role: "owner" },
          });
          if (ownerCount <= 1) throw conflict("Cannot demote the last workspace owner");
        }
        const updated = await tx.workspaceMember.update({
          where: { workspaceId_userId: { workspaceId: req.params.id, userId: req.params.userId } },
          data: { role: body.role },
          include: { user: { select: userSelect } },
        });
        await recordWsActivity(tx, req.params.id, req.userId, "member.role_changed", "member", target.userId, {
          userId: target.userId,
          fromRole: target.role,
          toRole: body.role,
        });
        return updated;
      });
      return reply.send(serializeWorkspaceMember(updated));
    },
  );

  app.delete<{ Params: { id: string; userId: string } }>(
    "/api/v1/workspaces/:id/members/:userId",
    base,
    async (req, reply) => {
      const role = await requireWorkspaceMembership(prisma, req.params.id, req.userId);
      requireWorkspaceRoleAtLeast(role, "admin");
      const target = await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: req.params.id, userId: req.params.userId } },
      });
      if (!target) throw notFound("Member not found");
      if (target.role === "owner") throw conflict("Cannot remove a workspace owner");
      assertCanManageWorkspaceMember(role, target.role);
      await prisma.$transaction(async (tx) => {
        await tx.workspaceMember.delete({
          where: { workspaceId_userId: { workspaceId: req.params.id, userId: req.params.userId } },
        });
        await recordWsActivity(tx, req.params.id, req.userId, "member.removed", "member", target.userId, {
          userId: target.userId,
          role: target.role,
        });
      });
      return reply.status(204).send();
    },
  );

  /* ---------- Workspace invitations (Step 7m) ---------- */

  const inviteRoleMap = { owner: "owner", admin: "maintainer", member: "member" } as const;

  app.post<{ Params: { id: string } }>(
    "/api/v1/workspaces/:id/invitations",
    base,
    async (req, reply) => {
      const role = await requireWorkspaceMembership(prisma, req.params.id, req.userId);
      requireWorkspaceRoleAtLeast(role, "admin");
      const body = parseBody(
        z.object({ email: z.string().email().max(254), role: workspaceRoleSchema.default("member") }).strict(),
        req.body,
      );
      assertCanGrantWorkspaceRole(role, body.role ?? "member");
      const email = normalizeEmail(body.email);
      const result = await prisma.$transaction(async (tx) => {
        const existingUser = await tx.user.findUnique({ where: { email } });
        if (existingUser) {
          const existingMember = await tx.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId: req.params.id, userId: existingUser.id } },
          });
          if (existingMember) throw conflict("User is already a workspace member");
          const member = await tx.workspaceMember.create({
            data: { workspaceId: req.params.id, userId: existingUser.id, role: body.role },
            include: { user: { select: userSelect } },
          });
          await recordWsActivity(tx, req.params.id, req.userId, "member.added", "member", existingUser.id, {
            userId: existingUser.id,
            role: body.role,
            viaInvitation: true,
          });
          return { status: "member_added" as const, member };
        }
        const { raw, hash } = newInviteToken();
        const invitation = await tx.invitation.upsert({
          where: { workspaceId_email: { workspaceId: req.params.id, email } },
          update: {
            role: inviteRoleMap[body.role ?? "member"],
            tokenHash: hash,
            invitedById: req.userId,
            expiresAt: new Date(Date.now() + INVITE_TTL_MS),
            acceptedAt: null,
            revokedAt: null,
          },
          create: {
            workspaceId: req.params.id,
            email,
            role: inviteRoleMap[body.role ?? "member"],
            tokenHash: hash,
            invitedById: req.userId,
            expiresAt: new Date(Date.now() + INVITE_TTL_MS),
          },
        });
        const workspace = await tx.workspace.findUniqueOrThrow({
          where: { id: req.params.id },
          select: { name: true },
        });
        const inviter = await tx.user.findUniqueOrThrow({
          where: { id: req.userId },
          select: { name: true, email: true },
        });
        const link = `${config.webOrigin}/register?invite=${raw}&email=${encodeURIComponent(email)}`;
        await enqueueSendEmail(tx, {
          to: email,
          subject: `${inviter.name} invited you to join ${workspace.name} on DevPulse`,
          body: [
            `Hi,`,
            ``,
            `${inviter.name} (${inviter.email}) invited you to join "${workspace.name}" on DevPulse.`,
            ``,
            `Create your account to accept the invitation:`,
            link,
            ``,
            `This link expires in 7 days and can be used once.`,
          ].join("\n"),
          dedupeKey: `send_email:ws-invite:${invitation.id}:${hash.slice(0, 16)}`,
        });
        await recordWsActivity(tx, req.params.id, req.userId, "invitation.created", "invitation", invitation.id, {
          role: body.role ?? "member",
        });
        return { status: "invited" as const, invitation };
      });
      if (result.status === "member_added") {
        return reply.status(201).send({ status: result.status, member: serializeWorkspaceMember(result.member) });
      }
      return reply.status(201).send({ status: result.status, invitation: serializeInvitation(result.invitation) });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/workspaces/:id/invitations",
    base,
    async (req, reply) => {
      const role = await requireWorkspaceMembership(prisma, req.params.id, req.userId);
      requireWorkspaceRoleAtLeast(role, "admin");
      const invitations = await prisma.invitation.findMany({
        where: {
          workspaceId: req.params.id,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        orderBy: [{ createdAt: "desc" }],
      });
      return reply.send({ items: invitations.map(serializeInvitation) });
    },
  );

  app.delete<{ Params: { id: string; invitationId: string } }>(
    "/api/v1/workspaces/:id/invitations/:invitationId",
    base,
    async (req, reply) => {
      const role = await requireWorkspaceMembership(prisma, req.params.id, req.userId);
      requireWorkspaceRoleAtLeast(role, "admin");
      const invitation = await prisma.invitation.findFirst({
        where: { id: req.params.invitationId, workspaceId: req.params.id },
      });
      if (!invitation) throw notFound("Invitation not found");
      if (invitation.acceptedAt) throw conflict("Invitation already accepted");
      if (!invitation.revokedAt) {
        await prisma.$transaction(async (tx) => {
          await tx.invitation.update({ where: { id: invitation.id }, data: { revokedAt: new Date() } });
          await recordWsActivity(tx, req.params.id, req.userId, "invitation.revoked", "invitation", invitation.id, {});
        });
      }
      return reply.status(204).send();
    },
  );

  /* ---------- Merged workspace activity feed (Step 7m) ---------- */

  app.get<{ Params: { id: string } }>(
    "/api/v1/workspaces/:id/activity",
    base,
    async (req, reply) => {
      await requireWorkspaceMembership(prisma, req.params.id, req.userId);
      const query = req.query as { cursor?: string; limit?: string };
      const limit = parseLimit(query.limit);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const cursorWhereDesc = cursor ? cursorWhere(cursor, "desc") : {};
      const [wsRows, projectRows] = await Promise.all([
        prisma.workspaceActivity.findMany({
          where: { workspaceId: req.params.id, ...cursorWhereDesc },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: limit + 1,
        }),
        prisma.projectActivity.findMany({
          where: { project: { workspaceId: req.params.id }, ...cursorWhereDesc },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: limit + 1,
        }),
      ]);
      type FeedItem = {
        id: string; source: "workspace" | "project"; type: string;
        actorId: string | null; subjectType: string | null; subjectId: string | null;
        metadata: unknown; projectId: string | null; createdAt: Date;
      };
      const merged: FeedItem[] = [
        ...wsRows.map((r) => ({ ...r, source: "workspace" as const, projectId: null })),
        ...projectRows.map((r) => ({ ...r, source: "project" as const })),
      ].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1),
      );
      const items = merged.slice(0, limit).map((r) => ({
        id: r.id,
        source: r.source,
        type: r.type,
        actorId: r.actorId,
        subjectType: r.subjectType,
        subjectId: r.subjectId,
        metadata: r.metadata,
        projectId: r.projectId,
        createdAt: r.createdAt.toISOString(),
      }));
      const last = merged[limit - 1];
      const nextCursor =
        merged.length > limit && last
          ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
          : null;
      return reply.send({ items, nextCursor });
    },
  );
}
