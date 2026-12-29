import { issueKeyFor } from "../../lib/issueKeys.js";
import type { FastifyInstance } from "fastify";
import type { Page, PrismaClient } from "../../generated/prisma/client.js";
import { z } from "zod";
import { PAGE_SCOPES } from "@devpulse/shared-types";
import type { Config } from "../../config.js";
import {
  getProjectRole,
  hasPermission,
  requireMembership,
  requirePermission,
  requireWorkspaceMembership,
} from "../../lib/authz.js";
import { forbidden, notFound, validationError } from "../../lib/errors.js";
import { cursorWhere, decodeCursor, encodeCursor, parseLimit } from "../../lib/pagination.js";
import { serializeIssue } from "../../lib/serialize.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { recordActivity } from "../../storage/activity.js";
import { findWorkspaceRole } from "../../storage/members.js";
import { recordNotifications } from "../../storage/notifications.js";

/**
 * Docs pages (Step 7e). Scope is explicit per page: project pages follow the
 * project's effective-role rules (baseline members included); workspace
 * pages follow workspace membership. Unreadable/nonexistent pages are both
 * 404. Edits append an immutable revision; locked pages accept edits only
 * from project.update / workspace-admin holders.
 */

const MAX_PAGE_DEPTH = 5;

const createPageSchema = z
  .object({
    scope: z.enum(PAGE_SCOPES),
    projectId: z.string().uuid().optional(),
    workspaceId: z.string().uuid().optional(),
    parentId: z.string().uuid().nullable().optional(),
    title: z.string().min(1).max(200),
    bodyMd: z.string().max(50_000).default(""),
  })
  .strict();
const patchPageSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    bodyMd: z.string().max(50_000).optional(),
    parentId: z.string().uuid().nullable().optional(),
    locked: z.boolean().optional(),
  })
  .strict();

const serializePage = (p: Page) => ({
  id: p.id,
  scope: p.scope,
  projectId: p.projectId,
  workspaceId: p.workspaceId,
  parentId: p.parentId,
  title: p.title,
  bodyMd: p.bodyMd,
  locked: p.locked,
  createdById: p.createdById,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

interface PageAccess {
  canRead: boolean;
  canEdit: boolean;
  canAdmin: boolean;
  canCreateIssue: boolean;
}

export function registerPageRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  const accessFor = async (page: Page, userId: string): Promise<PageAccess | null> => {
    if (page.scope === "project" && page.projectId) {
      const role = await getProjectRole(prisma, page.projectId, userId);
      if (!role) return null;
      return {
        canRead: hasPermission(role, "project.read"),
        canEdit: hasPermission(role, "issues.update"),
        canAdmin: hasPermission(role, "project.update"),
        canCreateIssue: hasPermission(role, "issues.create"),
      };
    }
    if (page.scope === "workspace" && page.workspaceId) {
      const wsRole = await findWorkspaceRole(prisma, page.workspaceId, userId);
      if (!wsRole) return null;
      return {
        canRead: true,
        canEdit: true,
        canAdmin: wsRole === "admin" || wsRole === "owner",
        canCreateIssue: false,
      };
    }
    return null;
  };

  const loadPage = async (pageId: string, userId: string) => {
    const page = await prisma.page.findUnique({ where: { id: pageId } });
    if (!page) throw notFound("Page not found");
    const access = await accessFor(page, userId);
    if (!access?.canRead) throw notFound("Page not found");
    return { page, access };
  };

  const assertValidParent = async (
    scope: string,
    projectId: string | null,
    workspaceId: string | null,
    pageId: string | null,
    parentId: string | null | undefined,
  ): Promise<void> => {
    if (!parentId) return;
    if (pageId && parentId === pageId) throw validationError("A page cannot be its own parent");
    const parent = await prisma.page.findUnique({
      where: { id: parentId },
      select: { id: true, scope: true, projectId: true, workspaceId: true, parentId: true },
    });
    if (
      !parent ||
      parent.scope !== scope ||
      parent.projectId !== projectId ||
      parent.workspaceId !== workspaceId
    ) {
      throw validationError("parentId must belong to the same project or workspace");
    }
    let depth = 1;
    let cursor = parent.parentId;
    const seen = new Set<string>([parent.id]);
    while (cursor) {
      if (pageId && cursor === pageId) throw validationError("parentId would create a cycle");
      if (seen.has(cursor)) break;
      seen.add(cursor);
      depth++;
      const ancestor = await prisma.page.findUnique({
        where: { id: cursor },
        select: { parentId: true },
      });
      cursor = ancestor?.parentId ?? null;
    }
    if (depth >= MAX_PAGE_DEPTH) throw validationError("Maximum page depth exceeded");
  };

  app.post("/api/v1/pages", base, async (req, reply) => {
    const body = parseBody(createPageSchema, req.body);
    if (body.scope === "project" && (body.projectId === undefined || body.workspaceId !== undefined)) {
      throw validationError("project scope requires projectId and no workspaceId");
    }
    if (body.scope === "workspace" && (body.workspaceId === undefined || body.projectId !== undefined)) {
      throw validationError("workspace scope requires workspaceId and no projectId");
    }
    if (body.scope === "project") {
      const role = await requireMembership(prisma, body.projectId!, req.userId);
      requirePermission(role, "issues.update");
    } else {
      await requireWorkspaceMembership(prisma, body.workspaceId!, req.userId);
    }
    await assertValidParent(
      body.scope,
      body.projectId ?? null,
      body.workspaceId ?? null,
      null,
      body.parentId ?? null,
    );
    const page = await prisma.$transaction(async (tx) => {
      const created = await tx.page.create({
        data: {
          scope: body.scope,
          projectId: body.projectId ?? null,
          workspaceId: body.workspaceId ?? null,
          parentId: body.parentId ?? null,
          title: body.title,
          bodyMd: body.bodyMd,
          createdById: req.userId,
        },
      });
      await tx.pageRevision.create({
        data: { pageId: created.id, editorId: req.userId, title: created.title, bodyMd: created.bodyMd },
      });
      if (created.projectId) {
        await recordActivity(tx, {
          projectId: created.projectId,
          actorId: req.userId,
          type: "page.created",
          subjectType: "page",
          subjectId: created.id,
          metadata: {},
        });
      }
      return created;
    });
    return reply.status(201).send(serializePage(page));
  });

  app.get("/api/v1/pages", base, async (req, reply) => {
    const query = req.query as { scope?: string; projectId?: string; workspaceId?: string; cursor?: string; limit?: string };
    if (query.scope !== "project" && query.scope !== "workspace") {
      throw validationError("scope query param is required");
    }
    if (query.scope === "project") {
      if (!query.projectId) throw validationError("projectId is required for project scope");
      const role = await requireMembership(prisma, query.projectId, req.userId);
      requirePermission(role, "project.read");
    } else {
      if (!query.workspaceId) throw validationError("workspaceId is required for workspace scope");
      await requireWorkspaceMembership(prisma, query.workspaceId, req.userId);
    }
    const limit = parseLimit(query.limit);
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const rows = await prisma.page.findMany({
      where: {
        scope: query.scope,
        ...(query.scope === "project" ? { projectId: query.projectId } : { workspaceId: query.workspaceId }),
        ...(cursor ? cursorWhere(cursor, "asc") : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map(serializePage);
    const last = rows[limit - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
        : null;
    return reply.send({ items, nextCursor });
  });

  app.get<{ Params: { id: string } }>("/api/v1/pages/:id", base, async (req, reply) => {
    const { page } = await loadPage(req.params.id, req.userId);
    return reply.send(serializePage(page));
  });

  app.patch<{ Params: { id: string } }>("/api/v1/pages/:id", base, async (req, reply) => {
    const body = parseBody(patchPageSchema, req.body);
    const { page, access } = await loadPage(req.params.id, req.userId);
    if (!access.canEdit) throw forbidden("Forbidden");
    if (body.locked !== undefined && body.locked !== page.locked && !access.canAdmin) {
      throw forbidden("Only project maintainers or workspace admins can lock/unlock a page");
    }
    const contentEdit =
      (body.title !== undefined && body.title !== page.title) ||
      (body.bodyMd !== undefined && body.bodyMd !== page.bodyMd) ||
      (body.parentId !== undefined && body.parentId !== page.parentId);
    if (contentEdit && page.locked && !access.canAdmin) {
      throw forbidden("Page is locked");
    }
    if (body.parentId !== undefined) {
      await assertValidParent(page.scope, page.projectId, page.workspaceId, page.id, body.parentId);
    }
    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.page.update({
        where: { id: page.id },
        data: {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.bodyMd !== undefined ? { bodyMd: body.bodyMd } : {}),
          ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
          ...(body.locked !== undefined ? { locked: body.locked } : {}),
        },
      });
      if (contentEdit) {
        await tx.pageRevision.create({
          data: { pageId: next.id, editorId: req.userId, title: next.title, bodyMd: next.bodyMd },
        });
      }
      if (page.projectId) {
        await recordActivity(tx, {
          projectId: page.projectId,
          actorId: req.userId,
          type: "page.updated",
          subjectType: "page",
          subjectId: page.id,
          metadata: { changedFields: Object.keys(body).filter((k) => body[k as keyof typeof body] !== undefined) },
        });
      }
      return next;
    });
    return reply.send(serializePage(updated));
  });

  app.delete<{ Params: { id: string } }>("/api/v1/pages/:id", base, async (req, reply) => {
    const { page, access } = await loadPage(req.params.id, req.userId);
    if (!access.canEdit) throw forbidden("Forbidden");
    if (page.locked && !access.canAdmin) throw forbidden("Page is locked");
    await prisma.page.delete({ where: { id: page.id } });
    return reply.status(204).send();
  });

  app.get<{ Params: { id: string } }>(
    "/api/v1/pages/:id/revisions",
    base,
    async (req, reply) => {
      const { page } = await loadPage(req.params.id, req.userId);
      const revisions = await prisma.pageRevision.findMany({
        where: { pageId: page.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 100,
      });
      return reply.send({
        items: revisions.map((r) => ({
          id: r.id,
          pageId: r.pageId,
          editorId: r.editorId,
          title: r.title,
          bodyMd: r.bodyMd,
          createdAt: r.createdAt.toISOString(),
        })),
      });
    },
  );

  app.post<{ Params: { id: string; revisionId: string } }>(
    "/api/v1/pages/:id/revisions/:revisionId/restore",
    base,
    async (req, reply) => {
      const { page, access } = await loadPage(req.params.id, req.userId);
      if (!access.canEdit) throw forbidden("Forbidden");
      if (page.locked && !access.canAdmin) throw forbidden("Page is locked");
      const restored = await prisma.$transaction(async (tx) => {
        const revision = await tx.pageRevision.findFirst({
          where: { id: req.params.revisionId, pageId: page.id },
        });
        if (!revision) throw notFound("Revision not found");
        const next = await tx.page.update({
          where: { id: page.id },
          data: { title: revision.title, bodyMd: revision.bodyMd },
        });
        await tx.pageRevision.create({
          data: { pageId: next.id, editorId: req.userId, title: next.title, bodyMd: next.bodyMd },
        });
        return next;
      });
      return reply.send(serializePage(restored));
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/pages/:id/convert-to-issue",
    base,
    async (req, reply) => {
      const body = parseBody(
        z.object({ title: z.string().min(1).max(200).optional() }).strict(),
        req.body ?? {},
      );
      const { page, access } = await loadPage(req.params.id, req.userId);
      if (page.scope !== "project" || !page.projectId) {
        throw validationError("Only project pages can be converted to issues");
      }
      if (!access.canCreateIssue) throw forbidden("Forbidden");
      const projectId = page.projectId;
      const issue = await prisma.$transaction(async (tx) => {
        const updated = await tx.project.update({
          where: { id: projectId },
          data: { issueCounter: { increment: 1 } },
          select: { issueCounter: true, keyPrefix: true },
        });
        const created = await tx.issue.create({
          data: {
            projectId,
            number: updated.issueCounter,
            issueKey: issueKeyFor(updated.keyPrefix, updated.issueCounter),
            title: body.title ?? page.title,
            description: page.bodyMd,
            reporterId: req.userId,
          },
        });
        await recordActivity(tx, {
          projectId,
          actorId: req.userId,
          type: "issue.created",
          subjectType: "issue",
          subjectId: created.id,
          metadata: { issueNumber: created.number, fromPageId: page.id },
        });
        return created;
      });
      return reply.status(201).send(serializeIssue(issue, [], []));
    },
  );

  /* ---------- Page comments ---------- */

  const serializeComment = (c: { id: string; pageId: string; authorId: string; body: string; mentions: string[]; createdAt: Date; updatedAt: Date }) => ({
    id: c.id,
    pageId: c.pageId,
    authorId: c.authorId,
    body: c.body,
    mentions: c.mentions,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  });

  app.get<{ Params: { id: string } }>(
    "/api/v1/pages/:id/comments",
    base,
    async (req, reply) => {
      const { page } = await loadPage(req.params.id, req.userId);
      const query = req.query as { cursor?: string; limit?: string };
      const limit = parseLimit(query.limit);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const rows = await prisma.pageComment.findMany({
        where: { pageId: page.id, ...(cursor ? cursorWhere(cursor, "asc") : {}) },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: limit + 1,
      });
      const items = rows.slice(0, limit).map(serializeComment);
      const last = rows[limit - 1];
      const nextCursor =
        rows.length > limit && last
          ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
          : null;
      return reply.send({ items, nextCursor });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/pages/:id/comments",
    base,
    async (req, reply) => {
      const body = parseBody(z.object({ body: z.string().min(1).max(5000) }).strict(), req.body);
      const { page, access } = await loadPage(req.params.id, req.userId);
      if (page.locked && !access.canAdmin) throw forbidden("Page is locked");
      const emails = [...new Set([...body.body.matchAll(/@([\w.+-]+@[\w.-]+\.[a-z]{2,})/gi)].map((m) => m[1]!.toLowerCase()))];
      const result = await prisma.$transaction(async (tx) => {
        const mentionedIds: string[] = [];
        for (const email of emails) {
          const candidate = await tx.user.findUnique({ where: { email }, select: { id: true } });
          if (!candidate || candidate.id === req.userId) continue;
          const member = page.projectId
            ? await getProjectRole(tx, page.projectId, candidate.id)
            : await findWorkspaceRole(tx, page.workspaceId!, candidate.id);
          if (member) mentionedIds.push(candidate.id);
        }
        const created = await tx.pageComment.create({
          data: { pageId: page.id, authorId: req.userId, body: body.body, mentions: mentionedIds },
        });
        if (page.projectId && mentionedIds.length > 0) {
          await recordNotifications(
            tx,
            mentionedIds.map((userId) => ({
              userId,
              type: "mentioned",
              projectId: page.projectId!,
              issueId: null,
              actorId: req.userId,
              issueNumber: null,
              message: `You were mentioned on page "${page.title}"`,
            })),
          );
        }
        return created;
      });
      return reply.status(201).send(serializeComment(result));
    },
  );

  app.delete<{ Params: { id: string; commentId: string } }>(
    "/api/v1/pages/:id/comments/:commentId",
    base,
    async (req, reply) => {
      const { page, access } = await loadPage(req.params.id, req.userId);
      const comment = await prisma.pageComment.findFirst({
        where: { id: req.params.commentId, pageId: page.id },
      });
      if (!comment) throw notFound("Comment not found");
      if (comment.authorId !== req.userId && !access.canAdmin) throw forbidden("Forbidden");
      await prisma.pageComment.delete({ where: { id: comment.id } });
      return reply.status(204).send();
    },
  );
}
