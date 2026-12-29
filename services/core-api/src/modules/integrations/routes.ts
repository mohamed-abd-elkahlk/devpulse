import { issueKeyFor } from "../../lib/issueKeys.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient, WebhookDelivery, WebhookSubscription } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import { WEBHOOK_EVENTS } from "@devpulse/shared-types";
import type { Config } from "../../config.js";
import { ISSUE_PRIORITIES } from "@devpulse/shared-types";
import {
  getProjectRole,
  hasPermission,
  requireMembership,
  requirePermission,
} from "../../lib/authz.js";
import { findWorkspaceRole } from "../../storage/members.js";
import { serializeIssue } from "../../lib/serialize.js";
import { notFound, rateLimited, unauthorized, validationError } from "../../lib/errors.js";
import { cursorWhere, decodeCursor, encodeCursor, parseLimit } from "../../lib/pagination.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { recordActivity } from "../../storage/activity.js";
import { enqueueWebhookDeliveries } from "../../lib/webhooks.js";

/**
 * Integrations (Step 7h): outgoing webhook subscriptions + delivery log,
 * generic inbound hooks (secret-gated public ingress with idempotency),
 * and PR↔issue links. PAT authentication lives in app.ts (onRequest
 * conversion to a short-lived JWT); token CRUD lives in auth routes.
 */

const serializeSubscription = (s: WebhookSubscription, secret?: string) => ({
  id: s.id,
  projectId: s.projectId,
  url: s.url,
  events: s.events,
  enabled: s.enabled,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
  ...(secret !== undefined ? { secret } : {}),
});

const serializeDelivery = (d: WebhookDelivery) => ({
  id: d.id,
  subscriptionId: d.subscriptionId,
  projectId: d.projectId,
  eventType: d.eventType,
  status: d.status,
  statusCode: d.statusCode,
  error: d.error,
  attempts: d.attempts,
  nextAttemptAt: d.nextAttemptAt.toISOString(),
  createdAt: d.createdAt.toISOString(),
  updatedAt: d.updatedAt.toISOString(),
});

function hashEqual(provided: string, expectedHashHex: string): boolean {
  const providedHash = createHash("sha256").update(provided).digest();
  const expected = Buffer.from(expectedHashHex, "hex");
  return providedHash.length === expected.length && timingSafeEqual(providedHash, expected);
}

export function registerIntegrationRoutes(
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

  /* ---------- Outgoing subscriptions ---------- */

  const subscriptionCreateSchema = z
    .object({
      url: z.string().url().max(2000),
      events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(10),
      enabled: z.boolean().default(true),
    })
    .strict();
  const subscriptionPatchSchema = z
    .object({
      url: z.string().url().max(2000).optional(),
      events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(10).optional(),
      enabled: z.boolean().optional(),
    })
    .strict();

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/webhooks",
    base,
    async (req, reply) => {
      await readRole(req);
      const subs = await prisma.webhookSubscription.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ createdAt: "asc" }],
      });
      return reply.send({ items: subs.map((s) => serializeSubscription(s)) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/webhooks",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(subscriptionCreateSchema, req.body);
      const secret = randomBytes(24).toString("hex");
      const created = await prisma.webhookSubscription.create({
        data: {
          projectId: req.params.id,
          userId: req.userId,
          url: body.url,
          secret,
          events: body.events,
          enabled: body.enabled,
        },
      });
      return reply.status(201).send(serializeSubscription(created, secret));
    },
  );

  app.patch<{ Params: { id: string; subId: string } }>(
    "/api/v1/projects/:id/webhooks/:subId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(subscriptionPatchSchema, req.body);
      const existing = await prisma.webhookSubscription.findFirst({
        where: { id: req.params.subId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Webhook subscription not found");
      const updated = await prisma.webhookSubscription.update({
        where: { id: existing.id },
        data: {
          ...(body.url !== undefined ? { url: body.url } : {}),
          ...(body.events !== undefined ? { events: body.events } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        },
      });
      return reply.send(serializeSubscription(updated));
    },
  );

  app.delete<{ Params: { id: string; subId: string } }>(
    "/api/v1/projects/:id/webhooks/:subId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await prisma.webhookSubscription.findFirst({
        where: { id: req.params.subId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Webhook subscription not found");
      await prisma.webhookSubscription.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/webhook-deliveries",
    base,
    async (req, reply) => {
      await readRole(req);
      const query = req.query as { cursor?: string; limit?: string };
      const limit = parseLimit(query.limit);
      const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
      const rows = await prisma.webhookDelivery.findMany({
        where: {
          projectId: req.params.id,
          ...(cursor ? cursorWhere(cursor, "desc") : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
      });
      const items = rows.slice(0, limit).map(serializeDelivery);
      const last = rows[limit - 1];
      const nextCursor =
        rows.length > limit && last
          ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
          : null;
      return reply.send({ items, nextCursor });
    },
  );

  /* ---------- Inbound hooks (management) ---------- */

  const serializeHook = (h: { id: string; projectId: string; name: string; enabled: boolean; createdAt: Date; updatedAt: Date }, secret?: string) => ({
    id: h.id,
    projectId: h.projectId,
    name: h.name,
    enabled: h.enabled,
    createdAt: h.createdAt.toISOString(),
    updatedAt: h.updatedAt.toISOString(),
    ...(secret !== undefined ? { secret } : {}),
  });

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/integrations/inbound",
    base,
    async (req, reply) => {
      await readRole(req);
      const hooks = await prisma.inboundHook.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ createdAt: "asc" }],
      });
      return reply.send({ items: hooks.map((h) => serializeHook(h)) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/integrations/inbound",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(
        z.object({ name: z.string().min(1).max(100), enabled: z.boolean().default(true) }).strict(),
        req.body,
      );
      const secret = randomBytes(32).toString("hex");
      const created = await prisma.inboundHook.create({
        data: {
          projectId: req.params.id,
          userId: req.userId,
          name: body.name,
          secretHash: createHash("sha256").update(secret).digest("hex"),
          enabled: body.enabled,
        },
      });
      return reply.status(201).send(serializeHook(created, secret));
    },
  );

  app.delete<{ Params: { id: string; hookId: string } }>(
    "/api/v1/projects/:id/integrations/inbound/:hookId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await prisma.inboundHook.findFirst({
        where: { id: req.params.hookId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Inbound hook not found");
      await prisma.inboundHook.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  /* ---------- Inbound ingress (public, secret-gated) ---------- */

  const hookWindows = new Map<string, { count: number; resetAt: number }>();
  const hookAllowed = (hookId: string): boolean => {
    const now = Date.now();
    const win = hookWindows.get(hookId);
    if (!win || now > win.resetAt) {
      hookWindows.set(hookId, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    win.count++;
    return win.count <= 60;
  };

  const inboundBodySchema = z
    .object({
      action: z.enum(["create", "comment", "resolve"]).optional(),
      title: z.string().min(1).max(200).optional(),
      body: z.string().max(10_000).optional(),
      issueNumber: z.number().int().positive().optional(),
      priority: z.enum(ISSUE_PRIORITIES).optional(),
      data: z.unknown().optional(),
    })
    .passthrough();

  app.post<{ Params: { hookId: string } }>(
    "/api/v1/integrations/inbound/:hookId",
    async (req, reply) => {
      const hook = await prisma.inboundHook.findUnique({ where: { id: req.params.hookId } });
      const provided = req.headers["x-webhook-secret"] as string | undefined;
      if (!hook || !hook.enabled || !provided || !hashEqual(provided, hook.secretHash)) {
        throw unauthorized("Invalid webhook secret");
      }
      if (config.rateLimitEnabled && !hookAllowed(hook.id)) throw rateLimited();
      const parsed = inboundBodySchema.safeParse(req.body);
      if (!parsed.success) throw validationError("Invalid inbound payload");

      // Sentry-shaped payloads: {data:{issue:{title},event:{message|culprit}}}
      const sentry = (parsed.data.data ?? null) as
        | { issue?: { title?: string }; event?: { message?: string; culprit?: string } }
        | null;
      const sentryTitle = sentry?.issue?.title;
      const action = parsed.data.action ?? (sentryTitle ? "create" : undefined);
      if (!action) throw validationError("action is required");
      const title = parsed.data.title ?? sentryTitle;
      const bodyText =
        parsed.data.body ??
        sentry?.event?.message ??
        sentry?.event?.culprit ??
        "";

      const idemKey = (req.headers["idempotency-key"] as string | undefined) ?? null;
      if (idemKey) {
        const existing = await prisma.inboundDelivery.findFirst({
          where: { hookId: hook.id, idemKey },
        });
        if (existing) {
          return reply.send({ duplicate: true, issueId: existing.issueId });
        }
      }

      try {
        const result = await prisma.$transaction(async (tx) => {
          let issueId: string;
          if (action === "create") {
            if (!title) throw validationError("title is required for create");
            const updated = await tx.project.update({
              where: { id: hook.projectId },
              data: { issueCounter: { increment: 1 } },
              select: { issueCounter: true, keyPrefix: true },
            });
            const created = await tx.issue.create({
              data: {
                projectId: hook.projectId,
                number: updated.issueCounter,
                issueKey: issueKeyFor(updated.keyPrefix, updated.issueCounter),
                title,
                description: bodyText,
                priority: parsed.data.priority ?? "none",
                reporterId: null,
              },
            });
            issueId = created.id;
            await recordActivity(tx, {
              projectId: hook.projectId,
              actorId: null,
              type: "issue.created",
              subjectType: "issue",
              subjectId: created.id,
              metadata: { issueNumber: created.number, inboundHookId: hook.id },
            });
            await enqueueWebhookDeliveries(tx, hook.projectId, "issue.created", {
              event: "issue.created",
              issue: { id: created.id, number: created.number, title: created.title, status: created.status },
            });
          } else {
            if (!parsed.data.issueNumber) throw validationError("issueNumber is required");
            const issue = await tx.issue.findFirst({
              where: { projectId: hook.projectId, number: parsed.data.issueNumber },
            });
            if (!issue) throw notFound("Issue not found");
            issueId = issue.id;
            if (action === "comment") {
              if (!parsed.data.body) throw validationError("body is required for comment");
              const comment = await tx.comment.create({
                data: { issueId: issue.id, authorId: hook.userId, body: parsed.data.body },
              });
              await recordActivity(tx, {
                projectId: hook.projectId,
                actorId: hook.userId,
                type: "comment.created",
                subjectType: "comment",
                subjectId: comment.id,
                metadata: { issueNumber: issue.number, inboundHookId: hook.id },
              });
              await enqueueWebhookDeliveries(tx, hook.projectId, "comment.created", {
                event: "comment.created",
                issue: { id: issue.id, number: issue.number, title: issue.title, status: issue.status },
                comment: { id: comment.id, body: comment.body, authorId: comment.authorId },
              });
            } else {
              await tx.issue.update({ where: { id: issue.id }, data: { status: "done" } });
              await recordActivity(tx, {
                projectId: hook.projectId,
                actorId: null,
                type: "issue.updated",
                subjectType: "issue",
                subjectId: issue.id,
                metadata: { issueNumber: issue.number, changedFields: ["status"], inboundHookId: hook.id },
              });
              await enqueueWebhookDeliveries(tx, hook.projectId, "issue.updated", {
                event: "issue.updated",
                issue: { id: issue.id, number: issue.number, title: issue.title, status: "done" },
                changes: { status: [issue.status, "done"] },
              });
            }
          }
          await tx.inboundDelivery.create({
            data: { hookId: hook.id, idemKey, action, issueId },
          });
          return { issueId };
        });
        return reply.status(201).send({ issueId: result.issueId, action });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002" && idemKey) {
          const existing = await prisma.inboundDelivery.findFirst({
            where: { hookId: hook.id, idemKey },
          });
          return reply.send({ duplicate: true, issueId: existing?.issueId ?? null });
        }
        throw err;
      }
    },
  );

  /* ---------- PR links (read) ---------- */

  app.get<{ Params: { id: string } }>(
    "/api/v1/issues/:id/pull-requests",
    base,
    async (req, reply) => {
      const issue = await prisma.issue.findUnique({ where: { id: req.params.id } });
      if (!issue) throw notFound("Issue not found");
      const role = await requireMembership(prisma, issue.projectId, req.userId);
      requirePermission(role, "issues.read");
      const links = await prisma.pullRequestLink.findMany({
        where: { issueId: issue.id },
        orderBy: [{ createdAt: "desc" }],
      });
      return reply.send({
        items: links.map((l) => ({
          id: l.id,
          prNumber: l.prNumber,
          prTitle: l.prTitle,
          prUrl: l.prUrl,
          state: l.state,
          createdAt: l.createdAt.toISOString(),
          updatedAt: l.updatedAt.toISOString(),
        })),
      });
    },
  );

  /* ---------- Public share links (Step 7m) ---------- */

  const createShare = async (
    projectId: string,
    target: { issueId?: string; pageId?: string },
    userId: string,
    expiresInDays?: number,
  ) => {
    const raw = randomBytes(24).toString("base64url");
    const created = await prisma.shareLink.create({
      data: {
        projectId,
        issueId: target.issueId ?? null,
        pageId: target.pageId ?? null,
        tokenHash: createHash("sha256").update(raw).digest("hex"),
        expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 86_400_000) : null,
        createdById: userId,
      },
    });
    return {
      id: created.id,
      url: `/api/v1/public/shared/${raw}`,
      expiresAt: created.expiresAt?.toISOString() ?? null,
      createdAt: created.createdAt.toISOString(),
    };
  };

  const shareBodySchema = z
    .object({ expiresInDays: z.number().int().min(1).max(365).optional() })
    .strict();

  app.post<{ Params: { id: string } }>("/api/v1/issues/:id/share", base, async (req, reply) => {
    const issue = await prisma.issue.findUnique({ where: { id: req.params.id } });
    if (!issue) throw notFound("Issue not found");
    const role = await requireMembership(prisma, issue.projectId, req.userId);
    requirePermission(role, "issues.update");
    const body = parseBody(shareBodySchema, req.body ?? {});
    const share = await createShare(issue.projectId, { issueId: issue.id }, req.userId, body.expiresInDays);
    return reply.status(201).send(share);
  });

  app.post<{ Params: { id: string } }>("/api/v1/pages/:id/share", base, async (req, reply) => {
    const page = await prisma.page.findUnique({ where: { id: req.params.id } });
    if (!page) throw notFound("Page not found");
    if (page.scope === "project" && page.projectId) {
      const role = await requireMembership(prisma, page.projectId, req.userId);
      requirePermission(role, "issues.update");
      const body = parseBody(shareBodySchema, req.body ?? {});
      return reply.status(201).send(await createShare(page.projectId, { pageId: page.id }, req.userId, body.expiresInDays));
    }
    if (page.scope === "workspace" && page.workspaceId) {
      const wsRole = await findWorkspaceRole(prisma, page.workspaceId, req.userId);
      if (!wsRole) throw notFound("Page not found");
      // Shares are anchored to a project (revocation/expiry ownership);
      // workspace pages are not publicly shareable in v1.
      throw validationError("Share links require a project page");
    }
    throw notFound("Page not found");
  });

  app.delete<{ Params: { id: string } }>(
    "/api/v1/share-links/:id",
    base,
    async (req, reply) => {
      const link = await prisma.shareLink.findUnique({ where: { id: req.params.id } });
      if (!link) throw notFound("Share link not found");
      const role = await getProjectRole(prisma, link.projectId, req.userId);
      const isCreator = link.createdById === req.userId;
      const isMaintainer = role !== null && hasPermission(role, "project.update");
      if (!isCreator && !isMaintainer) throw notFound("Share link not found");
      await prisma.shareLink.delete({ where: { id: link.id } });
      return reply.status(204).send();
    },
  );

  app.get<{ Params: { token: string } }>(
    "/api/v1/public/shared/:token",
    async (req, reply) => {
      const tokenHash = createHash("sha256").update(req.params.token).digest("hex");
      const link = await prisma.shareLink.findUnique({ where: { tokenHash } });
      if (
        !link ||
        link.revokedAt ||
        (link.expiresAt !== null && link.expiresAt.getTime() <= Date.now())
      ) {
        throw notFound("Share link not found");
      }
      if (link.issueId) {
        const issue = await prisma.issue.findUnique({
          where: { id: link.issueId },
          include: {
            issueLabels: { include: { label: true } },
            reviewers: { select: { userId: true } },
            votes: { select: { userId: true } },
          },
        });
        if (!issue) throw notFound("Share link not found");
        return reply.send({
          kind: "issue",
          issue: serializeIssue(issue, issue.issueLabels.map((x) => x.label), issue.reviewers.map((r) => r.userId), {
            count: issue.votes.length,
            votedByMe: false,
          }),
        });
      }
      if (link.pageId) {
        const page = await prisma.page.findUnique({ where: { id: link.pageId } });
        if (!page) throw notFound("Share link not found");
        return reply.send({
          kind: "page",
          page: {
            id: page.id,
            title: page.title,
            bodyMd: page.bodyMd,
            locked: page.locked,
            updatedAt: page.updatedAt.toISOString(),
          },
        });
      }
      throw notFound("Share link not found");
    },
  );
}
