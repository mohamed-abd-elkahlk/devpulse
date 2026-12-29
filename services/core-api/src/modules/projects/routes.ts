import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import { PROJECT_ROLES, PROJECT_VISIBILITIES, TERMINOLOGIES } from "@devpulse/shared-types";
import { defaultKeyPrefix } from "../../lib/issueKeys.js";
import {
  INVITE_TTL_MS,
  newInviteToken,
  normalizeEmail,
} from "../../auth/invitations.js";
import type { Config } from "../../config.js";
import {
  assertCanGrantRole,
  assertCanManageMember,
  requireMembership,
  requirePermission,
  requireWorkspaceMembership,
} from "../../lib/authz.js";
import { ApiError, conflict, forbidden, notFound, validationError } from "../../lib/errors.js";
import { cacheKey, type RedisCache } from "../../lib/cache.js";
import { enqueueSendEmail } from "../../lib/jobs.js";
import { cursorWhere, decodeCursor, encodeCursor, parseLimit } from "../../lib/pagination.js";
import {
  serializeActivity,
  serializeInvitation,
  serializeMember,
  serializeProject,
} from "../../lib/serialize.js";
import { listActivity, recordActivity } from "../../storage/activity.js";
import { copyProjectSettings } from "../../lib/copySettings.js";
import {
  effectiveWorkspaceBaselineRole,
  findExplicitProjectRole,
  findWorkspaceRole,
} from "../../storage/members.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

const repoSchema = z
  .string()
  .regex(/^[\w.-]+\/[\w.-]+$/, "githubRepoFullName must look like owner/repo")
  .max(200)
  .nullable()
  .optional();

/** Baseline role workspace members receive on a workspace-visible project.
 *  "owner" is deliberately excluded: baseline access never grants ownership. */
const workspaceDefaultRoleSchema = z.enum(["maintainer", "member", "commenter", "viewer"]);
const createProjectSchema = z.object({
  name: z.string().min(1).max(100),
  githubRepoFullName: repoSchema,
  forgeRepoFullName: repoSchema,
  workspaceId: z.string().uuid().nullable().optional(),
  visibility: z.enum(PROJECT_VISIBILITIES).default("private"),
  workspaceDefaultRole: workspaceDefaultRoleSchema.default("member"),
  templateFromProjectId: z.string().uuid().optional(),
  keyPrefix: z
    .string()
    .regex(/^[A-Z0-9]{2,4}$/, "keyPrefix must be 2-4 uppercase letters/digits")
    .optional(),
  terminology: z.enum(TERMINOLOGIES).default("issue"),
});
const patchProjectSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    githubRepoFullName: repoSchema,
    forgeRepoFullName: repoSchema,
    keyPrefix: z
      .string()
      .regex(/^[A-Z0-9]{2,4}$/, "keyPrefix must be 2-4 uppercase letters/digits")
      .nullable()
      .optional(),
    terminology: z.enum(TERMINOLOGIES).optional(),
    archived: z.boolean().optional(),
    visibility: z.enum(PROJECT_VISIBILITIES).optional(),
    workspaceDefaultRole: workspaceDefaultRoleSchema.optional(),
  })
  .strict();
const roleSchema = z.enum(PROJECT_ROLES);
const addMemberSchema = z.object({
  email: z.string().email().max(254),
  role: roleSchema.default("member"),
});
const inviteSchema = z.object({
  email: z
    .string()
    .email()
    .max(254)
    .transform((v) => normalizeEmail(v)),
  role: roleSchema.default("member"),
});

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export function registerProjectRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config; cache?: RedisCache },
): void {
  const { prisma, config, cache } = deps;
  const projectKey = (id: string) => cacheKey("project", id);
  const membersKey = (id: string) => cacheKey("project-members", id);
  const PROJECT_TTL_SEC = 300;
  const MEMBERS_TTL_SEC = 60;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  app.post("/api/v1/projects", base, async (req, reply) => {
    const body = parseBody(createProjectSchema, req.body);
    if (body.visibility === "workspace" && !body.workspaceId) {
      throw validationError("visibility=workspace requires a workspaceId");
    }
    if (body.workspaceId) {
      // Non-members get the same 404 as a missing workspace (no enumeration).
      await requireWorkspaceMembership(prisma, body.workspaceId, req.userId);
    }
    if (body.templateFromProjectId) {
      const sourceRole = await requireMembership(prisma, body.templateFromProjectId, req.userId);
      requirePermission(sourceRole, "project.read");
    }
    try {
      const project = await prisma.$transaction(async (tx) => {
        const created = await tx.project.create({
          data: {
            name: body.name,
            githubRepoFullName: body.githubRepoFullName ?? null,
            forgeRepoFullName: body.forgeRepoFullName ?? null,
            workspaceId: body.workspaceId ?? null,
            visibility: body.visibility,
            workspaceDefaultRole: body.workspaceDefaultRole,
            keyPrefix: body.keyPrefix ?? defaultKeyPrefix(body.name),
            terminology: body.terminology,
          },
        });
        await tx.projectMember.create({
          data: { projectId: created.id, userId: req.userId, role: "owner" },
        });
        // Preset issue types (Step 7d); migration backfills existing projects.
        await tx.projectIssueType.createMany({
          data: [
            { projectId: created.id, name: "Bug", icon: "bug" },
            { projectId: created.id, name: "Story", icon: "story" },
            { projectId: created.id, name: "Task", icon: "task" },
          ],
        });
        if (body.templateFromProjectId) {
          await copyProjectSettings(tx, body.templateFromProjectId, created.id);
        }
        await recordActivity(tx, {
          projectId: created.id,
          actorId: req.userId,
          type: "project.created",
          subjectType: "project",
          subjectId: created.id,
          metadata: { githubRepoLinked: created.githubRepoFullName !== null },
        });
        return created;
      });
      return reply.status(201).send(serializeProject(project));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Repository already linked to a project");
      throw err;
    }
  });

  app.get("/api/v1/projects", base, async (req, reply) => {
    const query = req.query as { cursor?: string; limit?: string; archived?: string; includeArchived?: string };
    const limit = parseLimit(query.limit);
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const archivedFilter =
      query.archived === "true"
        ? { archivedAt: { not: null } }
        : query.includeArchived === "true"
          ? {}
          : { archivedAt: null };
    const rows = await prisma.project.findMany({
      where: {
        ...archivedFilter,
        // Explicit members, plus workspace-visible projects in my workspaces.
        OR: [
          { members: { some: { userId: req.userId } } },
          {
            visibility: "workspace",
            workspace: { is: { members: { some: { userId: req.userId } } } },
          },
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
  });

  app.get<{ Params: { id: string } }>("/api/v1/projects/:id", base, async (req, reply) => {
    await requireMembership(prisma, req.params.id, req.userId);
    const cached = await cache?.get<ReturnType<typeof serializeProject>>(projectKey(req.params.id));
    if (cached) return reply.send(cached);
    const project = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!project) throw notFound("Project not found");
    const payload = serializeProject(project);
    await cache?.set(projectKey(req.params.id), payload, PROJECT_TTL_SEC);
    return reply.send(payload);
  });

  /** Activity/audit log (member-only; non-members 404 like every project route). */
  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/activity",
    base,
    async (req, reply) => {
      await requireMembership(prisma, req.params.id, req.userId);
      const query = req.query as { cursor?: string; limit?: string };
      const limit = parseLimit(query.limit);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const { rows, nextCursor } = await listActivity(prisma, req.params.id, { limit, cursor });
      return reply.send({ items: rows.map(serializeActivity), nextCursor });
    },
  );

  app.patch<{ Params: { id: string } }>("/api/v1/projects/:id", base, async (req, reply) => {
    const role = await requireMembership(prisma, req.params.id, req.userId);
    requirePermission(role, "project.update");
    const body = parseBody(patchProjectSchema, req.body);
    try {
      const project = await prisma.$transaction(async (tx) => {
        if (
          body.visibility !== undefined ||
          body.workspaceDefaultRole !== undefined ||
          body.archived !== undefined
        ) {
          // Visibility widening is owner-only: explicit project owner or
          // workspace owner. Baseline maintainers must not widen access.
          // Archiving likewise requires the effective owner role.
          const current = await tx.project.findUniqueOrThrow({
            where: { id: req.params.id },
            select: { workspaceId: true, archivedAt: true },
          });
          if (body.archived !== undefined && (body.archived !== (current.archivedAt !== null)) && role !== "owner") {
            throw forbidden("Only the project owner can archive or unarchive this project");
          }
          const explicit = await findExplicitProjectRole(tx, req.params.id, req.userId);
          const wsRole = current.workspaceId
            ? await findWorkspaceRole(tx, current.workspaceId, req.userId)
            : null;
          if (explicit !== "owner" && wsRole !== "owner") {
            throw forbidden("Only the project owner or workspace owner can change visibility");
          }
          if (body.visibility === "workspace" && !current.workspaceId) {
            throw conflict("Project is not in a workspace");
          }
        }
        const updated = await tx.project.update({
          where: { id: req.params.id },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.githubRepoFullName !== undefined
              ? { githubRepoFullName: body.githubRepoFullName }
              : {}),
            ...(body.forgeRepoFullName !== undefined
              ? { forgeRepoFullName: body.forgeRepoFullName }
              : {}),
            ...(body.visibility !== undefined ? { visibility: body.visibility } : {}),
            ...(body.workspaceDefaultRole !== undefined
              ? { workspaceDefaultRole: body.workspaceDefaultRole }
              : {}),
            ...(body.keyPrefix !== undefined ? { keyPrefix: body.keyPrefix ?? "" } : {}),
            ...(body.terminology !== undefined ? { terminology: body.terminology } : {}),
            ...(body.archived !== undefined
              ? { archivedAt: body.archived ? new Date() : null }
              : {}),
          },
        });
        const changedFields = (Object.keys(body) as Array<keyof typeof body>).filter(
          (k) => body[k] !== undefined,
        );
        if (changedFields.length > 0) {
          await recordActivity(tx, {
            projectId: updated.id,
            actorId: req.userId,
            type: "project.updated",
            subjectType: "project",
            subjectId: updated.id,
            metadata: { changedFields },
          });
        }
        return updated;
      });
      await cache?.del(projectKey(req.params.id), membersKey(req.params.id));
      return reply.send(serializeProject(project));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Repository already linked to a project");
      throw err;
    }
  });

  app.delete<{ Params: { id: string } }>("/api/v1/projects/:id", base, async (req, reply) => {
    const role = await requireMembership(prisma, req.params.id, req.userId);
    requirePermission(role, "project.delete", "Only the project owner can delete this project");
    await prisma.project.delete({ where: { id: req.params.id } });
    await cache?.del(projectKey(req.params.id), membersKey(req.params.id));
    return reply.status(204).send();
  });

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/members",
    base,
    async (req, reply) => {
      await requireMembership(prisma, req.params.id, req.userId);
      const cachedMembers = await cache?.get<{ items: unknown[] }>(membersKey(req.params.id));
      if (cachedMembers) return reply.send(cachedMembers);
      const userSelect = {
        id: true, email: true, name: true, title: true, timezone: true, status: true, lastSeenAt: true, avatarKey: true,
      } as const;
      const members = await prisma.projectMember.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
        include: { user: { select: userSelect } },
      });
      // Workspace-visible projects also list workspace members who receive
      // baseline access (effective role, source:"workspace"); explicit
      // project members always win and are listed once, as direct.
      type MemberRow = {
        projectId: string;
        userId: string;
        role: (typeof members)[number]["role"];
        source: "direct" | "workspace";
        createdAt: Date;
        user: (typeof members)[number]["user"];
      };
      const rows: MemberRow[] = members.map((m) => ({ ...m, source: "direct" as const }));
      const project = await prisma.project.findUnique({
        where: { id: req.params.id },
        select: { workspaceId: true, visibility: true, workspaceDefaultRole: true },
      });
      if (project?.workspaceId && project.visibility === "workspace") {
        const explicitIds = new Set(members.map((m) => m.userId));
        const wsMembers = await prisma.workspaceMember.findMany({
          where: { workspaceId: project.workspaceId, userId: { notIn: [...explicitIds] } },
          orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
          include: { user: { select: userSelect } },
        });
        for (const wm of wsMembers) {
          rows.push({
            projectId: req.params.id,
            userId: wm.userId,
            role: effectiveWorkspaceBaselineRole(wm.role, project.workspaceDefaultRole),
            source: "workspace",
            createdAt: wm.createdAt,
            user: wm.user,
          });
        }
      }
      // Directory workload: open (not-done) issues assigned per member, one grouped query.
      const workload = await prisma.issue.groupBy({
        by: ["assigneeId"],
        where: {
          projectId: req.params.id,
          assigneeId: { in: rows.map((m) => m.userId) },
          status: { not: "done" },
        },
        _count: { _all: true },
      });
      const openByUser = new Map(
        workload
          .filter((w) => w.assigneeId !== null)
          .map((w) => [w.assigneeId as string, w._count._all]),
      );
      const payload = {
        items: rows.map((m) => ({
          ...serializeMember(m),
          openIssuesAssigned: openByUser.get(m.userId) ?? 0,
        })),
      };
      await cache?.set(membersKey(req.params.id), payload, MEMBERS_TTL_SEC);
      return reply.send(payload);
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/members",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "members.manage");
      const body = parseBody(addMemberSchema, req.body);
      assertCanGrantRole(role, body.role ?? "member");
      const target = await prisma.user.findUnique({ where: { email: body.email } });
      if (!target) throw notFound("User not found");
      const existing = await prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId: req.params.id, userId: target.id } },
      });
      if (existing) throw conflict("User is already a project member");
      const member = await prisma.$transaction(async (tx) => {
        const created = await tx.projectMember.create({
          data: { projectId: req.params.id, userId: target.id, role: body.role },
        });
        await recordActivity(tx, {
          projectId: req.params.id,
          actorId: req.userId,
          type: "member.added",
          subjectType: "member",
          subjectId: target.id,
          metadata: { userId: target.id, role: body.role },
        });
        return created;
      });
      await cache?.del(membersKey(req.params.id));
      return reply.status(201).send(serializeMember(member));
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/invitations",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "invitations.manage");
      const body = parseBody(inviteSchema, req.body);
      assertCanGrantRole(role, body.role ?? "member");

      const result = await prisma.$transaction(async (tx) => {
        const existingUser = await tx.user.findUnique({ where: { email: body.email } });
        if (existingUser) {
          const existingMember = await tx.projectMember.findUnique({
            where: {
              projectId_userId: { projectId: req.params.id, userId: existingUser.id },
            },
          });
          if (existingMember) throw conflict("User is already a project member");
          const member = await tx.projectMember.create({
            data: { projectId: req.params.id, userId: existingUser.id, role: body.role },
          });
          await recordActivity(tx, {
            projectId: req.params.id,
            actorId: req.userId,
            type: "member.added",
            subjectType: "member",
            subjectId: existingUser.id,
            metadata: { userId: existingUser.id, role: body.role },
          });
          return { status: "member_added" as const, member };
        }

        const { raw, hash } = newInviteToken();
        const invitation = await tx.invitation.upsert({
          where: { projectId_email: { projectId: req.params.id, email: body.email } },
          update: {
            role: body.role,
            tokenHash: hash,
            invitedById: req.userId,
            expiresAt: new Date(Date.now() + INVITE_TTL_MS),
            acceptedAt: null,
            revokedAt: null,
          },
          create: {
            projectId: req.params.id,
            email: body.email,
            role: body.role,
            tokenHash: hash,
            invitedById: req.userId,
            expiresAt: new Date(Date.now() + INVITE_TTL_MS),
          },
        });
        const project = await tx.project.findUniqueOrThrow({
          where: { id: req.params.id },
          select: { name: true },
        });
        const inviter = await tx.user.findUniqueOrThrow({
          where: { id: req.userId },
          select: { name: true, email: true },
        });
        const link = `${config.webOrigin}/register?invite=${raw}&email=${encodeURIComponent(body.email)}`;
        await enqueueSendEmail(tx, {
          to: body.email,
          subject: `${inviter.name} invited you to join ${project.name} on DevPulse`,
          body: [
            `Hi,`,
            ``,
            `${inviter.name} (${inviter.email}) invited you to join "${project.name}" on DevPulse.`,
            ``,
            `Create your account to accept the invitation:`,
            link,
            ``,
            `This link expires in 7 days and can be used once.`,
            `If you did not expect this invitation, you can ignore this email.`,
          ].join("\n"),
          dedupeKey: `send_email:invite:${invitation.id}:${hash.slice(0, 16)}`,
        });
        await recordActivity(tx, {
          projectId: req.params.id,
          actorId: req.userId,
          type: "invitation.created",
          subjectType: "invitation",
          subjectId: invitation.id,
          metadata: { role: body.role },
        });
        return { status: "invited" as const, invitation };
      });

      if (result.status === "member_added") {
        await cache?.del(membersKey(req.params.id));
        return reply
          .status(201)
          .send({ status: result.status, member: serializeMember(result.member) });
      }
      return reply
        .status(201)
        .send({ status: result.status, invitation: serializeInvitation(result.invitation) });
    },
  );

  /**
   * Owner "send test event" (Settings UI): builds a synthetic GitHub issue
   * delivery, signs it with GITHUB_WEBHOOK_SECRET, and POSTs it through the
   * real webhook-api ingress — so the button proves HMAC + dedupe + sync +
   * notify end-to-end without needing GitHub/smee. Disabled (500) when the
   * secret is not configured on core-api.
   */
  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/github/test-event",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.update");
      if (!config.githubWebhookSecret) {
        throw new ApiError(
          "INTERNAL",
          "Test deliveries are not configured (GITHUB_WEBHOOK_SECRET unset on core-api)",
        );
      }
      const project = await prisma.project.findUniqueOrThrow({
        where: { id: req.params.id },
        select: { githubRepoFullName: true },
      });
      if (!project.githubRepoFullName) {
        throw conflict("Link a GitHub repository first (Project Settings)");
      }
      const stamp = Date.now();
      const payload = {
        action: "opened",
        issue: {
          node_id: `I_test_${stamp}`,
          number: 900,
          title: "Test delivery from DevPulse Settings",
          body: "Sent by the owner test-event button to verify the GitHub link.",
          state: "open",
          html_url: `https://github.com/${project.githubRepoFullName}/issues/900`,
        },
        repository: { full_name: project.githubRepoFullName },
        sender: { login: "devpulse-test" },
      };
      const rawBody = Buffer.from(JSON.stringify(payload));
      const signature = `sha256=${createHmac("sha256", config.githubWebhookSecret).update(rawBody).digest("hex")}`;
      let upstream: Response;
      try {
        upstream = await fetch(`${config.webhookApiUrl}/webhooks/github`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": signature,
            "x-github-event": "issues",
            "x-github-delivery": `settings-test-${stamp}`,
            "x-request-id": req.id,
          },
          body: rawBody,
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        return reply
          .status(502)
          .send({ error: { code: "INTERNAL", message: "Webhook service unreachable" } });
      }
      const body: unknown = await upstream.json().catch(() => ({ status: upstream.status }));
      return reply.status(upstream.status).send(body);
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/invitations",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "invitations.manage");
      const invitations = await prisma.invitation.findMany({
        where: {
          projectId: req.params.id,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      return reply.send({ items: invitations.map(serializeInvitation) });
    },
  );

  app.delete<{ Params: { id: string; invitationId: string } }>(
    "/api/v1/projects/:id/invitations/:invitationId",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "invitations.manage");
      const invitation = await prisma.invitation.findFirst({
        where: { id: req.params.invitationId, projectId: req.params.id },
      });
      if (!invitation) throw notFound("Invitation not found");
      if (invitation.acceptedAt) throw conflict("Invitation already accepted");
      if (!invitation.revokedAt) {
        await prisma.$transaction(async (tx) => {
          await tx.invitation.update({
            where: { id: invitation.id },
            data: { revokedAt: new Date() },
          });
          await recordActivity(tx, {
            projectId: req.params.id,
            actorId: req.userId,
            type: "invitation.revoked",
            subjectType: "invitation",
            subjectId: invitation.id,
            metadata: { role: invitation.role },
          });
        });
      }
      return reply.status(204).send();
    },
  );

  /**
   * Role change (promote/demote). Hierarchy-guarded (assertCanManageMember);
   * demoting the last owner is a 409, checked inside the same transaction as
   * the update + activity row so the guard cannot race a concurrent demotion.
   */
  app.patch<{ Params: { id: string; userId: string } }>(
    "/api/v1/projects/:id/members/:userId",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "members.manage");
      const body = parseBody(z.object({ role: roleSchema }).strict(), req.body);
      const updated = await prisma.$transaction(async (tx) => {
        const target = await tx.projectMember.findUnique({
          where: { projectId_userId: { projectId: req.params.id, userId: req.params.userId } },
        });
        if (!target) throw notFound("Member not found");
        assertCanManageMember(role, target.role, body.role);
        if (target.role === body.role) return target;
        if (target.role === "owner") {
          const ownerCount = await tx.projectMember.count({
            where: { projectId: req.params.id, role: "owner" },
          });
          if (ownerCount <= 1) throw conflict("Cannot demote the last project owner");
        }
        const next = await tx.projectMember.update({
          where: { projectId_userId: { projectId: req.params.id, userId: req.params.userId } },
          data: { role: body.role },
        });
        await recordActivity(tx, {
          projectId: req.params.id,
          actorId: req.userId,
          type: "member.role_changed",
          subjectType: "member",
          subjectId: req.params.userId,
          metadata: { userId: req.params.userId, fromRole: target.role, toRole: body.role },
        });
        return next;
      });
      await cache?.del(membersKey(req.params.id));
      return reply.send(serializeMember(updated));
    },
  );

  app.delete<{ Params: { id: string; userId: string } }>(
    "/api/v1/projects/:id/members/:userId",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "members.manage");
      const target = await prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId: req.params.id, userId: req.params.userId } },
      });
      if (!target) throw notFound("Member not found");
      if (target.role === "owner") throw conflict("Cannot remove a project owner");
      assertCanManageMember(role, target.role);
      await prisma.$transaction(async (tx) => {
        await tx.projectMember.delete({
          where: { projectId_userId: { projectId: req.params.id, userId: req.params.userId } },
        });
        await recordActivity(tx, {
          projectId: req.params.id,
          actorId: req.userId,
          type: "member.removed",
          subjectType: "member",
          subjectId: req.params.userId,
          metadata: { userId: req.params.userId, role: target.role },
        });
      });
      await cache?.del(membersKey(req.params.id));
      return reply.status(204).send();
    },
  );
}
