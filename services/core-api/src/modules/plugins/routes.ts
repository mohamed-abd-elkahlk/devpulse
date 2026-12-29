import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { conflict, notFound, validationError } from "../../lib/errors.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { PLUGIN_PANEL_PLACEMENTS, PLUGIN_SCOPES, WEBHOOK_EVENTS } from "../../lib/enums.js";

/**
 * Plugins (saved-for-later backlog #6): project-installed, manifest-driven
 * extensions. SECURITY POSTURE: no plugin code ever executes server-side.
 * A plugin receives (a) HMAC-signed webhook events delivered through the
 * existing subscription pipeline (each plugin mirrors a WebhookSubscription
 * row carrying the same secret/events/url) and (b) API access via scoped
 * `dp_plg_…` tokens that can never exceed the manifest permissions and are
 * pinned to the plugin's project (enforced in app.ts). Panels are config
 * only; the web app renders them as sandboxed iframes with no credentials.
 * Maintainer+ installs/manages; the signing secret and raw tokens are
 * shown exactly once at creation.
 */

const panelSchema = z
  .object({
    key: z.string().min(1).max(50).regex(/^[a-z][a-z0-9_-]*$/),
    title: z.string().min(1).max(100),
    placement: z.enum(PLUGIN_PANEL_PLACEMENTS),
    url: z.string().url().max(2000),
  })
  .strict();

const manifestCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    version: z.string().regex(/^\d+\.\d+\.\d+$/, "version must be semver X.Y.Z"),
    description: z.string().max(2000).default(""),
    webhookUrl: z.string().url().max(2000).nullable().optional(),
    events: z.array(z.enum(WEBHOOK_EVENTS)).max(10).default([]),
    permissions: z.array(z.enum(PLUGIN_SCOPES)).min(1).max(10),
    panels: z.array(panelSchema).max(5).default([]),
  })
  .strict();

const pluginPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    webhookUrl: z.string().url().max(2000).nullable().optional(),
    events: z.array(z.enum(WEBHOOK_EVENTS)).max(10).optional(),
    permissions: z.array(z.enum(PLUGIN_SCOPES)).min(1).max(10).optional(),
  })
  .strict();

const tokenCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    scopes: z.array(z.enum(PLUGIN_SCOPES)).min(1).max(10),
    expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
  })
  .strict();

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export function registerPluginRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma } = deps;
  const authenticate = makeAuthenticate(deps.config.jwtSecret);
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

  const serializePlugin = (
    p: {
      id: string; projectId: string; userId: string; name: string; version: string;
      description: string; manifest: unknown; webhookUrl: string | null; events: unknown;
      permissions: unknown; panels: unknown; enabled: boolean; subscriptionId: string | null;
      createdAt: Date; updatedAt: Date; _count?: { tokens: number };
    },
    secretOnce?: string,
  ) => ({
    id: p.id,
    projectId: p.projectId,
    installerId: p.userId,
    name: p.name,
    version: p.version,
    description: p.description,
    manifest: p.manifest,
    webhookUrl: p.webhookUrl,
    events: p.events,
    permissions: p.permissions,
    panels: p.panels,
    enabled: p.enabled,
    subscriptionId: p.subscriptionId,
    tokenCount: p._count?.tokens ?? 0,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    ...(secretOnce ? { secret: secretOnce } : {}),
  });

  const pluginInProject = async (projectId: string, pluginId: string) => {
    const plugin = await prisma.plugin.findFirst({
      where: { id: pluginId, projectId },
      include: { _count: { select: { tokens: true } } },
    });
    if (!plugin) throw notFound("Plugin not found");
    return plugin;
  };

  /** Keep the mirror webhook subscription in sync with plugin url/events/enabled/secret. */
  const syncSubscription = async (
    tx: Prisma.TransactionClient,
    plugin: { id: string; projectId: string; userId: string; webhookUrl: string | null; events: string[]; secret: string; enabled: boolean; subscriptionId: string | null },
  ) => {
    if (!plugin.webhookUrl) {
      if (plugin.subscriptionId) {
        await tx.webhookSubscription.delete({ where: { id: plugin.subscriptionId } });
      }
      return null;
    }
    if (plugin.subscriptionId) {
      await tx.webhookSubscription.update({
        where: { id: plugin.subscriptionId },
        data: { url: plugin.webhookUrl, secret: plugin.secret, events: plugin.events, enabled: plugin.enabled },
      });
      return plugin.subscriptionId;
    }
    const sub = await tx.webhookSubscription.create({
      data: {
        projectId: plugin.projectId,
        userId: plugin.userId,
        url: plugin.webhookUrl,
        secret: plugin.secret,
        events: plugin.events,
        enabled: plugin.enabled,
      },
    });
    return sub.id;
  };

  /* ---------- Plugin CRUD ---------- */

  app.post<{ Params: { id: string } }>("/api/v1/projects/:id/plugins", base, async (req, reply) => {
    await writeRole(req);
    const body = parseBody(manifestCreateSchema, req.body);
    const events = body.events ?? [];
    if (events.length > 0 && !body.webhookUrl) {
      throw validationError("webhookUrl is required when subscribing to events");
    }
    const secret = randomBytes(32).toString("hex");
    try {
      const created = await prisma.$transaction(async (tx) => {
        const plugin = await tx.plugin.create({
          data: {
            projectId: req.params.id,
            userId: req.userId,
            name: body.name,
            version: body.version,
            description: body.description,
            manifest: body as unknown as Prisma.InputJsonValue,
            webhookUrl: body.webhookUrl ?? null,
            secret,
            events,
            permissions: body.permissions,
            panels: body.panels as unknown as Prisma.InputJsonValue,
          },
          include: { _count: { select: { tokens: true } } },
        });
        const subscriptionId = await syncSubscription(tx, {
          id: plugin.id,
          projectId: plugin.projectId,
          userId: plugin.userId,
          webhookUrl: plugin.webhookUrl,
          events,
          secret: plugin.secret,
          enabled: plugin.enabled,
          subscriptionId: null,
        });
        if (subscriptionId !== plugin.subscriptionId) {
          return tx.plugin.update({
            where: { id: plugin.id },
            data: { subscriptionId },
            include: { _count: { select: { tokens: true } } },
          });
        }
        return plugin;
      });
      return reply.status(201).send(serializePlugin(created, secret));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Plugin name already installed in this project");
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>("/api/v1/projects/:id/plugins", base, async (req, reply) => {
    await readRole(req);
    const rows = await prisma.plugin.findMany({
      where: { projectId: req.params.id },
      orderBy: [{ createdAt: "asc" }],
      include: { _count: { select: { tokens: true } } },
    });
    return reply.send({ items: rows.map((p) => serializePlugin(p)) });
  });

  app.get<{ Params: { id: string; pluginId: string } }>(
    "/api/v1/projects/:id/plugins/:pluginId",
    base,
    async (req, reply) => {
      await readRole(req);
      const plugin = await pluginInProject(req.params.id, req.params.pluginId);
      return reply.send(serializePlugin(plugin));
    },
  );

  app.patch<{ Params: { id: string; pluginId: string } }>(
    "/api/v1/projects/:id/plugins/:pluginId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(pluginPatchSchema, req.body);
      const existing = await pluginInProject(req.params.id, req.params.pluginId);
      const webhookUrl = body.webhookUrl !== undefined ? body.webhookUrl : existing.webhookUrl;
      const events = body.events ?? ((existing.events as string[]) ?? []);
      if (events.length > 0 && !webhookUrl) {
        throw validationError("webhookUrl is required when subscribing to events");
      }
      const updated = await prisma.$transaction(async (tx) => {
        const plugin = await tx.plugin.update({
          where: { id: existing.id },
          data: {
            ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
            ...(body.webhookUrl !== undefined ? { webhookUrl: body.webhookUrl } : {}),
            ...(body.events !== undefined ? { events: body.events } : {}),
            ...(body.permissions !== undefined ? { permissions: body.permissions } : {}),
          },
          include: { _count: { select: { tokens: true } } },
        });
        const subscriptionId = await syncSubscription(tx, {
          id: plugin.id,
          projectId: plugin.projectId,
          userId: plugin.userId,
          webhookUrl: plugin.webhookUrl,
          events: (plugin.events as string[]) ?? [],
          secret: plugin.secret,
          enabled: plugin.enabled,
          subscriptionId: plugin.subscriptionId,
        });
        if (subscriptionId !== plugin.subscriptionId) {
          return tx.plugin.update({
            where: { id: plugin.id },
            data: { subscriptionId },
            include: { _count: { select: { tokens: true } } },
          });
        }
        return plugin;
      });
      return reply.send(serializePlugin(updated));
    },
  );

  app.delete<{ Params: { id: string; pluginId: string } }>(
    "/api/v1/projects/:id/plugins/:pluginId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await pluginInProject(req.params.id, req.params.pluginId);
      await prisma.$transaction(async (tx) => {
        if (existing.subscriptionId) {
          await tx.webhookSubscription.delete({ where: { id: existing.subscriptionId } }).catch(() => undefined);
        }
        await tx.plugin.delete({ where: { id: existing.id } });
      });
      return reply.status(204).send();
    },
  );

  app.post<{ Params: { id: string; pluginId: string } }>(
    "/api/v1/projects/:id/plugins/:pluginId/rotate-secret",
    base,
    async (req, reply) => {
      await writeRole(req);
      parseBody(z.object({}).strict(), req.body ?? {});
      const existing = await pluginInProject(req.params.id, req.params.pluginId);
      const secret = randomBytes(32).toString("hex");
      const updated = await prisma.$transaction(async (tx) => {
        const plugin = await tx.plugin.update({
          where: { id: existing.id },
          data: { secret },
          include: { _count: { select: { tokens: true } } },
        });
        await syncSubscription(tx, {
          id: plugin.id,
          projectId: plugin.projectId,
          userId: plugin.userId,
          webhookUrl: plugin.webhookUrl,
          events: (plugin.events as string[]) ?? [],
          secret: plugin.secret,
          enabled: plugin.enabled,
          subscriptionId: plugin.subscriptionId,
        });
        return plugin;
      });
      return reply.send(serializePlugin(updated, secret));
    },
  );

  /* ---------- Scoped tokens ---------- */

  const serializeToken = (t: {
    id: string; pluginId: string; userId: string; name: string; scopes: unknown;
    expiresAt: Date | null; revokedAt: Date | null; lastUsedAt: Date | null; createdAt: Date;
  }) => ({
    id: t.id,
    pluginId: t.pluginId,
    issuerId: t.userId,
    name: t.name,
    scopes: t.scopes,
    expiresAt: t.expiresAt?.toISOString() ?? null,
    revokedAt: t.revokedAt?.toISOString() ?? null,
    lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
  });

  app.post<{ Params: { id: string; pluginId: string } }>(
    "/api/v1/projects/:id/plugins/:pluginId/tokens",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(tokenCreateSchema, req.body);
      const plugin = await pluginInProject(req.params.id, req.params.pluginId);
      const manifestScopes = (plugin.permissions as string[]) ?? [];
      const exceeds = body.scopes.filter((s) => !manifestScopes.includes(s));
      if (exceeds.length > 0) {
        throw validationError(`Scopes exceed manifest permissions: ${exceeds.join(", ")}`);
      }
      const raw = `dp_plg_${randomBytes(24).toString("base64url")}`;
      const created = await prisma.pluginToken.create({
        data: {
          pluginId: plugin.id,
          userId: req.userId,
          name: body.name,
          tokenHash: createHash("sha256").update(raw).digest("hex"),
          scopes: body.scopes,
          ...(body.expiresInDays ? { expiresAt: new Date(Date.now() + body.expiresInDays * 86_400_000) } : {}),
        },
      });
      return reply.status(201).send({ ...serializeToken(created), token: raw });
    },
  );

  app.get<{ Params: { id: string; pluginId: string } }>(
    "/api/v1/projects/:id/plugins/:pluginId/tokens",
    base,
    async (req, reply) => {
      await readRole(req);
      const plugin = await pluginInProject(req.params.id, req.params.pluginId);
      const rows = await prisma.pluginToken.findMany({
        where: { pluginId: plugin.id },
        orderBy: [{ createdAt: "desc" }],
      });
      return reply.send({ items: rows.map(serializeToken) });
    },
  );

  app.delete<{ Params: { id: string; pluginId: string; tokenId: string } }>(
    "/api/v1/projects/:id/plugins/:pluginId/tokens/:tokenId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const plugin = await pluginInProject(req.params.id, req.params.pluginId);
      const token = await prisma.pluginToken.findFirst({
        where: { id: req.params.tokenId, pluginId: plugin.id },
      });
      if (!token) throw notFound("Plugin token not found");
      if (!token.revokedAt) {
        await prisma.pluginToken.update({
          where: { id: token.id },
          data: { revokedAt: new Date() },
        });
      }
      return reply.status(204).send();
    },
  );
}
