import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { Prisma, type PrismaClient } from "./generated/prisma/client.js";
import { registerAttachmentRoutes } from "./modules/attachments/routes.js";
import { registerAuthRoutes } from "./modules/auth/routes.js";
import { registerInternalRoutes } from "./modules/internal/routes.js";
import { registerIssueRoutes } from "./modules/issues/routes.js";
import { registerLabelRoutes } from "./modules/labels/routes.js";
import { registerNotificationRoutes } from "./modules/notifications/routes.js";
import { registerPresenceRoutes } from "./modules/presence/routes.js";
import { registerPlatformAdminRoutes } from "./modules/platform-admins/routes.js";
import { registerWorkspaceRoutes } from "./modules/workspaces/routes.js";
import { registerViewRoutes } from "./modules/views/routes.js";
import { registerPlanningRoutes } from "./modules/planning/routes.js";
import { registerCustomFieldRoutes } from "./modules/custom-fields/routes.js";
import { registerPageRoutes } from "./modules/pages/routes.js";
import { registerReportRoutes } from "./modules/reports/routes.js";
import { registerTemplateRoutes } from "./modules/templates/routes.js";
import { registerAutomationRoutes } from "./modules/automation/routes.js";
import { registerIntegrationRoutes } from "./modules/integrations/routes.js";
import { registerImportRoutes } from "./modules/imports/routes.js";
import { registerMcpRoutes } from "./modules/mcp/routes.js";
import { registerSearchRoutes } from "./modules/search/routes.js";
import { registerTimesheetRoutes } from "./modules/timesheets/routes.js";
import { registerServiceDeskRoutes } from "./modules/service-desk/routes.js";
import { registerItsmRoutes } from "./modules/itsm/routes.js";
import { registerPlanRoutes } from "./modules/plans/routes.js";
import { registerCmdbRoutes } from "./modules/cmdb/routes.js";
import { registerPluginRoutes } from "./modules/plugins/routes.js";
import { createHash } from "node:crypto";
import { signAccessToken } from "./auth/jwt.js";
import { registerProjectRoutes } from "./modules/projects/routes.js";
import type { Config } from "./config.js";
import type { EventPublisher } from "./events/publisher.js";
import { ApiError, errorBody, forbidden, notFound, unauthorized, validationError } from "./lib/errors.js";
import { createLogger, pinoOptions } from "./lib/logger.js";
import { enterRequestId, resolveRequestId } from "./lib/correlation.js";
import { RateLimiter, type RateLimiterLike } from "./lib/rateLimit.js";
import type { RedisCache } from "./lib/cache.js";
import type { ObjectStorage } from "./storage/objectStorage.js";

export interface ReadinessChecks {
  checkPostgres: () => Promise<boolean>;
  checkRedis: () => Promise<boolean>;
}

export interface AppDeps {
  checks: ReadinessChecks;
  prisma?: PrismaClient;
  config?: Config;
  publisher?: EventPublisher;
  rateLimitEnabled?: boolean;
  rateLimiter?: RateLimiterLike;
  onRoute?: (route: { method: string; url: string }) => void;
  /** Attachment byte storage (MinIO/S3 in prod, in-memory in tests). Absent =
   *  attachment endpoints fail closed with 500. */
  storage?: ObjectStorage;
  /** Redis read-through cache (optional: absent = no caching). */
  cache?: RedisCache;
}

async function safely(fn: () => Promise<boolean>): Promise<boolean> {
  try {
    return await fn();
  } catch {
    return false;
  }
}

export function buildApp(deps: AppDeps): FastifyInstance {
  // Built-in Fastify Pino logging (loggerInstance): request logs + app logs
  // share one format. genReqId honours a well-formed inbound x-request-id
  // (entry-point correlation, CONTRACTS §7) and echoes it on every response.
  const app = Fastify({
    logger: { ...pinoOptions(deps.config?.logLevel), base: { service: "core-api" } },
    // NB: no requestIdHeader — Fastify would use the raw header unchecked;
    // genReqId validates it (well-formed inbound id wins, else fresh UUID).
    genReqId: (req) => resolveRequestId(req.headers["x-request-id"]),
    requestIdLogLabel: "request_id",
  });
  const logger = createLogger({ service: "core-api", level: deps.config?.logLevel });

  // Bind the request id to the async context first, so every logger inside
  // the request, plus WS-event publishing and job enqueueing, trace by it.
  app.addHook("onRequest", async (req, reply) => {
    enterRequestId(req.id);
    if (!reply.getHeader("x-request-id")) reply.header("x-request-id", req.id);
  });
  if (deps.onRoute) {
    const onRoute = deps.onRoute;
    app.addHook("onRoute", (route) => {
      for (const method of Array.isArray(route.method) ? route.method : [route.method]) {
        onRoute({ method, url: route.url });
      }
    });
  }

  // Hardening headers on every response (download route already sets nosniff;
  // the guard keeps route-set values). API bodies are never cacheable.
  app.addHook("onSend", async (req, reply) => {
    if (!reply.getHeader("x-content-type-options")) reply.header("x-content-type-options", "nosniff");
    if (!reply.getHeader("x-frame-options")) reply.header("x-frame-options", "DENY");
    if (!reply.getHeader("referrer-policy")) reply.header("referrer-policy", "no-referrer");
    if (!reply.getHeader("cache-control") && req.url.startsWith("/api/")) {
      reply.header("cache-control", "no-store");
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.status).send(errorBody(err));
    }
    // Framework body-parser errors: surface contract-shaped 400s, not 500s.
    const statusCode = (err as { statusCode?: unknown }).statusCode;
    if (statusCode === 413) {
      return reply.status(400).send(errorBody(validationError("Payload too large")));
    }
    if (statusCode === 415) {
      return reply.status(400).send(errorBody(validationError("Unsupported media type")));
    }
    // Framework body-parser errors (invalid JSON, empty body with a JSON
    // content-type, …) carry a 4xx statusCode — surface them as 400, never 500.
    if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      return reply.status(400).send(errorBody(validationError("Bad request")));
    }
    // Malformed uuid in a path/body id reaches Postgres as P2023 (Rust
    // engine) — for any client-visible resource that is indistinguishable
    // from "not found". Prisma 7's driver adapter instead rejects the
    // input client-side (PrismaClientValidationError from a different
    // runtime copy, so match on name/message rather than instanceof).
    const errCode = (err as { code?: unknown }).code;
    const errName = err instanceof Error ? err.name : "";
    const errText = err instanceof Error ? err.message : String(err);
    if (
      (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2023") ||
      errCode === "P2023" ||
      ((err instanceof Prisma.PrismaClientValidationError || errName.includes("Prisma")) &&
        /invalid input syntax for type uuid/.test(errText))
    ) {
      return reply.status(404).send(errorBody(notFound("Not found")));
    }
    const message = err instanceof Error ? err.message : String(err);
    logger.error("unhandled_error", { message, request_id: req.id });
    return reply
      .status(500)
      .send(errorBody(new ApiError("INTERNAL", "Internal server error")));
  });
  app.setNotFoundHandler((_req, reply) => {
    return reply.status(404).send(errorBody(notFound()));
  });

  app.get("/healthz", async () => ({ status: "ok" }));

  app.get("/readyz", async (_req, reply) => {
    // READYZ_CHECKS env decides which checks gate readiness (default all).
    const selected = deps.config?.readyzChecks ?? ["postgres", "redis"];
    const checks: Record<string, boolean> = {};
    if (selected.includes("postgres")) checks.postgres = await safely(deps.checks.checkPostgres);
    if (selected.includes("redis")) checks.redis = await safely(deps.checks.checkRedis);
    const ready = Object.values(checks).every(Boolean);
    return reply
      .status(ready ? 200 : 503)
      .send({ status: ready ? "ok" : "error", checks });
  });

  if (deps.prisma && deps.config && deps.publisher) {
    const { prisma, config, publisher } = deps;

    // PAT authentication (Step 7h): a `dp_pat_…` bearer token is validated
    // against its SHA-256 hash, scope-gated (read tokens cannot mutate,
    // except ws-ticket/presence heartbeat POSTs), and converted in-place
    // to a short-lived access JWT so every route's existing authn+authz
    // applies unchanged. Non-PAT requests skip the DB entirely.
    app.addHook("onRequest", async (req) => {
      // Never trust a client-supplied scope stamp; only the PAT check below sets it.
      delete req.headers["x-pat-scope"];
      const header = req.headers.authorization;
      if (!header?.startsWith("Bearer dp_pat_")) return;
      const raw = header.slice("Bearer ".length).trim();
      const tokenHash = createHash("sha256").update(raw).digest("hex");
      const token = await prisma.apiToken.findUnique({
        where: { tokenHash },
        select: { userId: true, scope: true, expiresAt: true, revokedAt: true, lastUsedAt: true },
      });
      if (!token || token.revokedAt || (token.expiresAt !== null && token.expiresAt.getTime() <= Date.now())) {
        throw unauthorized("Invalid access token");
      }
      const path = req.url.split("?")[0] ?? "";
      const writeAllowed =
        token.scope === "write" ||
        path === "/api/v1/auth/ws-ticket" ||
        path === "/api/v1/me/presence" ||
        path === "/api/v1/mcp";
      if (!writeAllowed && req.method !== "GET") {
        throw forbidden("Read-only API token");
      }
      if (!token.lastUsedAt || Date.now() - token.lastUsedAt.getTime() > 60_000) {
        await prisma.apiToken.updateMany({
          where: { tokenHash },
          data: { lastUsedAt: new Date() },
        }).catch(() => undefined);
      }
      req.headers["x-pat-scope"] = token.scope;
      req.headers.authorization = `Bearer ${signAccessToken(token.userId, config.jwtSecret)}`;
    });

    // Plugin tokens (backlog #6): a `dp_plg_…` bearer token is validated
    // against its SHA-256 hash, pinned to the plugin's project, scope-gated
    // (issues:read/write, comments:write, projects:read), and converted
    // in-place to a short-lived JWT for the issuing user so existing
    // authn+authz applies unchanged. Plugins never run server-side code:
    // they receive HMAC-signed webhook events and call this API.
    app.addHook("onRequest", async (req) => {
      delete req.headers["x-plugin-id"];
      delete req.headers["x-plugin-scopes"];
      const header = req.headers.authorization;
      if (!header?.startsWith("Bearer dp_plg_")) return;
      const raw = header.slice("Bearer ".length).trim();
      const tokenHash = createHash("sha256").update(raw).digest("hex");
      const token = await prisma.pluginToken.findUnique({
        where: { tokenHash },
        select: {
          userId: true,
          scopes: true,
          expiresAt: true,
          revokedAt: true,
          lastUsedAt: true,
          plugin: { select: { id: true, projectId: true, enabled: true } },
        },
      });
      if (!token || token.revokedAt || (token.expiresAt !== null && token.expiresAt.getTime() <= Date.now())) {
        throw unauthorized("Invalid plugin token");
      }
      if (!token.plugin.enabled) throw forbidden("Plugin is disabled");
      const scopes = (token.scopes as string[]) ?? [];
      const has = (s: string) => scopes.includes(s);
      const path = req.url.split("?")[0] ?? "";
      const projectMatch = /^\/api\/v1\/projects\/([0-9a-f-]{36})(?:\/|$)/.exec(path);
      if (projectMatch && projectMatch[1] !== token.plugin.projectId) {
        throw forbidden("Plugin is not installed on this project");
      }
      const issueMatch = /^\/api\/v1\/issues\/([0-9a-f-]{36})(?:\/|$)/.exec(path);
      if (issueMatch) {
        const issue = await prisma.issue.findUnique({
          where: { id: issueMatch[1] },
          select: { projectId: true },
        });
        if (issue && issue.projectId !== token.plugin.projectId) {
          throw forbidden("Plugin is not installed on this project");
        }
      }
      const isRead = req.method === "GET" || req.method === "HEAD";
      if (isRead) {
        if (!has("issues:read") && !has("projects:read")) throw forbidden("Plugin scope does not allow reads");
      } else if (req.method === "POST" && /^\/api\/v1\/issues\/[^/]+\/comments(?:\/|$)/.test(path)) {
        if (!has("comments:write")) throw forbidden("Plugin scope lacks comments:write");
      } else if (
        (req.method === "POST" && /^\/api\/v1\/projects\/[0-9a-f-]{36}\/issues(?:\/|$)/.test(path)) ||
        (path.startsWith("/api/v1/issues/") && req.method !== "GET")
      ) {
        if (!has("issues:write")) throw forbidden("Plugin scope lacks issues:write");
      } else {
        throw forbidden("Plugin scope does not allow this operation");
      }
      if (!token.lastUsedAt || Date.now() - token.lastUsedAt.getTime() > 60_000) {
        await prisma.pluginToken.updateMany({
          where: { tokenHash },
          data: { lastUsedAt: new Date() },
        }).catch(() => undefined);
      }
      req.headers["x-plugin-id"] = token.plugin.id;
      req.headers["x-plugin-scopes"] = scopes.join(",");
      req.headers.authorization = `Bearer ${signAccessToken(token.userId, config.jwtSecret)}`;
    });

    // Archived projects are read-only (Step 7m): block mutations under
    // /projects/:id/* (the PATCH doing the archive/unarchive itself and
    // DELETE are exempt). Issue-level paths are not covered in v1.
    app.addHook("onRequest", async (req) => {
      if (req.method === "GET" || req.method === "HEAD") return;
      const path = req.url.split("?")[0] ?? "";
      const m = /^\/api\/v1\/projects\/([0-9a-f-]{36})(?:\/.*)?$/.exec(path);
      if (!m) return;
      if (path === `/api/v1/projects/${m[1]}`) return;
      const project = await prisma.project.findUnique({
        where: { id: m[1] },
        select: { archivedAt: true },
      });
      if (project?.archivedAt) throw forbidden("Project is archived");
    });

    // Explicit methods: @fastify/cors defaults to GET,HEAD,POST, which makes
    // browsers block every PATCH/PUT/DELETE at preflight ("Failed to fetch").
    void app.register(cors, {
      origin: config.webOrigin,
      credentials: true,
      methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    });
    void app.register(cookie);
    void app.register(multipart, {
      limits: { fileSize: config.maxAttachmentBytes, files: 1 },
    });
    registerAuthRoutes(app, {
      prisma,
      config,
      rateLimiter: deps.rateLimiter ?? new RateLimiter(),
      rateLimitEnabled: deps.rateLimitEnabled ?? true,
      storage: deps.storage,
    });
    registerProjectRoutes(app, { prisma, config, cache: deps.cache });
    registerIssueRoutes(app, { prisma, config, publisher });
    registerAttachmentRoutes(app, { prisma, config, storage: deps.storage });
    registerNotificationRoutes(app, { prisma, config });
    registerPresenceRoutes(app, { prisma, config });
    registerLabelRoutes(app, { prisma, config });
    registerInternalRoutes(app, { prisma, config, publisher });
    registerPlatformAdminRoutes(app, { prisma, config });
    registerWorkspaceRoutes(app, { prisma, config });
    registerViewRoutes(app, { prisma, config });
    registerPlanningRoutes(app, { prisma, config });
    registerCustomFieldRoutes(app, { prisma, config });
    registerPageRoutes(app, { prisma, config });
    registerReportRoutes(app, { prisma, config, cache: deps.cache });
    registerIntegrationRoutes(app, { prisma, config });
    registerImportRoutes(app, { prisma, config });
    registerMcpRoutes(app, { prisma, config });
    registerSearchRoutes(app, { prisma, config });
    registerTimesheetRoutes(app, { prisma, config });
    registerServiceDeskRoutes(app, { prisma, config });
    registerItsmRoutes(app, { prisma, config });
    registerPlanRoutes(app, { prisma, config });
    registerCmdbRoutes(app, { prisma, config });
    registerPluginRoutes(app, { prisma, config });
    registerTemplateRoutes(app, { prisma, config });
    registerAutomationRoutes(app, { prisma, config });
  }

  return app;
}
