import { timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { Config } from "./config.js";
import {
  ApiError,
  conflict,
  errorBody,
  notFound,
  rateLimited,
  unauthorized,
  validationError,
} from "./lib/errors.js";
import { verifySignature } from "./lib/hmac.js";
import { createLogger, pinoOptions } from "./lib/logger.js";
import { resolveRequestId } from "./lib/correlation.js";
import { RateLimiter } from "./lib/rateLimit.js";
import {
  getByDelivery,
  getById,
  insertEvent,
  listEvents,
  serializeEvent,
  updateStatus,
  type GithubEvent,
} from "./lib/store.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export interface ReadinessChecks {
  checkPostgres: () => Promise<boolean>;
}

export interface CoreSyncResult {
  status: number;
  body: unknown;
}

export type CoreSyncFn = (
  payload: Record<string, unknown>,
  requestId?: string,
) => Promise<CoreSyncResult>;

export interface AppDeps {
  checks: ReadinessChecks;
  pool?: Pool;
  config?: Config;
  fetchSync?: CoreSyncFn;
  fetchPrSync?: CoreSyncFn;
}

function defaultCoreSync(config: Config, path = "/internal/v1/github/issues-sync"): CoreSyncFn {
  return async (payload, requestId) => {
    const res = await fetch(`${config.coreApiUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-token": config.webhookInternalToken,
        // Entry-point correlation: the same request id the forge/GitHub
        // delivery arrived with traces webhook-api → core-api logs.
        ...(requestId ? { "x-request-id": requestId } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    const body = await res.json().catch(() => undefined);
    return { status: res.status, body };
  };
}

function tokenMatches(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function encodeCursor(row: GithubEvent): string {
  return Buffer.from(
    JSON.stringify({ createdAt: row.received_at.toISOString(), id: row.id }),
    "utf8",
  ).toString("base64url");
}

function decodeCursor(raw: string): { receivedAt: Date; id: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw validationError("Invalid cursor");
  }
  const obj = parsed as { createdAt?: unknown; id?: unknown };
  if (typeof obj.createdAt !== "string" || typeof obj.id !== "string") {
    throw validationError("Invalid cursor");
  }
  const receivedAt = new Date(obj.createdAt);
  if (Number.isNaN(receivedAt.getTime())) throw validationError("Invalid cursor");
  return { receivedAt, id: obj.id };
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: { ...pinoOptions(deps.config?.logLevel), base: { service: "webhook-api" } },
    genReqId: (req) => resolveRequestId(req.headers["x-request-id"]),
    requestIdLogLabel: "request_id",
  });
  const logger = createLogger({ service: "webhook-api", level: deps.config?.logLevel });

  // Hardening headers on every response (mirrors core-api).
  app.addHook("onSend", async (_req, reply) => {
    if (!reply.getHeader("x-content-type-options")) reply.header("x-content-type-options", "nosniff");
    if (!reply.getHeader("x-frame-options")) reply.header("x-frame-options", "DENY");
    if (!reply.getHeader("referrer-policy")) reply.header("referrer-policy", "no-referrer");
    if (!reply.getHeader("cache-control")) reply.header("cache-control", "no-store");
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.status).send(errorBody(err));
    }
    // Fastify framework errors (e.g. 413 from the body-limit parser) carry a
    // numeric statusCode; surface 4xx as-is instead of masking them as 500.
    const statusCode = (err as { statusCode?: unknown }).statusCode;
    if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      const code = statusCode === 413 ? "VALIDATION_ERROR" : "INTERNAL";
      const message =
        statusCode === 413
          ? "Payload too large"
          : err instanceof Error
            ? err.message
            : "Request failed";
      return reply.status(statusCode).send(errorBody(new ApiError(code as never, message)));
    }
    const message = err instanceof Error ? err.message : String(err);
    logger.error("unhandled_error", { message, request_id: _req.id });
    return reply
      .status(500)
      .send(errorBody(new ApiError("INTERNAL", "Internal server error")));
  });
  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send(errorBody(notFound())),
  );

  app.get("/healthz", async () => ({ status: "ok" }));

  app.get("/readyz", async (_req, reply) => {
    const selected = deps.config?.readyzChecks ?? ["postgres"];
    const checks: Record<string, boolean> = {};
    if (selected.includes("postgres")) {
      try {
        checks.postgres = await deps.checks.checkPostgres();
      } catch {
        checks.postgres = false;
      }
    }
    const ready = Object.values(checks).every(Boolean);
    return reply
      .status(ready ? 200 : 503)
      .send({ status: ready ? "ok" : "error", checks });
  });

  if (deps.pool && deps.config) {
    registerWebhookRoutes(app, {
      pool: deps.pool,
      config: deps.config,
      fetchSync: deps.fetchSync ?? defaultCoreSync(deps.config),
      fetchPrSync:
        deps.fetchPrSync ?? defaultCoreSync(deps.config, "/internal/v1/github/pull-requests-sync"),
    });
  }

  return app;
}

interface WebhookDeps {
  pool: Pool;
  config: Config;
  fetchSync: CoreSyncFn;
  fetchPrSync: CoreSyncFn;
}

interface ProcessOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
}

async function processEvent(
  deps: WebhookDeps,
  row: GithubEvent,
): Promise<ProcessOutcome> {
  const { pool, config, fetchSync, fetchPrSync } = deps;
  const payload = row.payload as Record<string, unknown>;
  const sender = payload?.sender as { login?: unknown } | undefined;
  const senderLogin: string | undefined = typeof sender?.login === "string" ? sender.login : undefined;
  // Forgejo/Gitea deliveries are normalized at intake with a `_forgejo` marker
  // on the stored payload (raw_body stays byte-exact); GitHub payloads have none.
  const isForge = payload?._forgejo === true;

  if (config.githubBotLogin && senderLogin === config.githubBotLogin) {
    await updateStatus(pool, row.id, "processed", "ignored:bot", null);
    return { httpStatus: 200, body: { status: "processed", reason: "ignored:bot" } };
  }
  if (row.event_type === "pull_request") {
    const action = typeof payload?.action === "string" ? payload.action : undefined;
    if (!["opened", "reopened", "closed", "edited"].includes(action ?? "")) {
      const reason = `ignored:action=${action ?? "missing"}`;
      await updateStatus(pool, row.id, "processed", reason, null);
      return { httpStatus: 200, body: { status: "processed", reason } };
    }
    const pr = payload?.pull_request as
      | { number?: unknown; title?: unknown; body?: unknown; html_url?: unknown; state?: unknown; merged?: unknown }
      | undefined;
    const repository = payload?.repository as { full_name?: unknown } | undefined;
    const repoFullName = typeof repository?.full_name === "string" ? repository.full_name : undefined;
    if (!pr || typeof pr.number !== "number" || !repoFullName) {
      await updateStatus(pool, row.id, "failed", "malformed", "missing pull_request/repository fields");
      return { httpStatus: 200, body: { status: "failed", reason: "malformed" } };
    }
    const prPayload: Record<string, unknown> = {
      repoFullName,
      source: isForge ? "forgejo" : "github",
      prNumber: pr.number,
      title: typeof pr.title === "string" ? pr.title : "",
      body: typeof pr.body === "string" ? pr.body : "",
      url: typeof pr.html_url === "string" ? pr.html_url : "",
      state: pr.merged === true ? "merged" : pr.state === "closed" ? "closed" : "open",
      action: action ?? "",
      occurredAt: new Date().toISOString(),
    };
    let prResult: CoreSyncResult;
    try {
      prResult = await fetchPrSync(prPayload, row.request_id ?? undefined);
    } catch {
      await updateStatus(pool, row.id, "failed", null, "core PR sync request failed");
      return { httpStatus: 502, body: { status: "failed" } };
    }
    if (prResult.status === 200 || prResult.status === 201) {
      await updateStatus(pool, row.id, "processed", null, null);
      return { httpStatus: 200, body: { status: "processed" } };
    }
    const prBody = prResult.body as { error?: { details?: { reason?: string } } } | undefined;
    if (prResult.status === 404 && prBody?.error?.details?.reason === "unlinked") {
      await updateStatus(pool, row.id, "failed", "unlinked", "unlinked");
      return { httpStatus: 200, body: { status: "failed", reason: "unlinked" } };
    }
    await updateStatus(pool, row.id, "failed", null, `core PR sync failed: HTTP ${prResult.status}`);
    return { httpStatus: 502, body: { status: "failed" } };
  }
  if (row.event_type !== "issues") {
    await updateStatus(pool, row.id, "processed", "ignored:event_type", null);
    return { httpStatus: 200, body: { status: "processed", reason: "ignored:event_type" } };
  }
  const action = typeof payload?.action === "string" ? payload.action : undefined;
  if (!["opened", "reopened", "closed", "edited"].includes(action ?? "")) {
    const reason = `ignored:action=${action ?? "missing"}`;
    await updateStatus(pool, row.id, "processed", reason, null);
    return { httpStatus: 200, body: { status: "processed", reason } };
  }
  const issue = payload?.issue as
    | {
        node_id?: unknown;
        number?: unknown;
        title?: unknown;
        body?: unknown;
        state?: unknown;
        html_url?: unknown;
        assignee?: { login?: unknown };
      }
    | undefined;
  const repository = payload?.repository as { full_name?: unknown } | undefined;
  const repoFullName = typeof repository?.full_name === "string" ? repository.full_name : undefined;
  // GitHub issues carry node_id; Forgejo/Gitea issues do not — synthesize a
  // stable external id from repo + number for forge deliveries.
  if ((!isForge && !issue?.node_id) || !repoFullName || typeof issue?.number !== "number") {
    await updateStatus(pool, row.id, "failed", "malformed", "missing issue/repository fields");
    return { httpStatus: 200, body: { status: "failed", reason: "malformed" } };
  }

  const syncPayload: Record<string, unknown> = {
    repoFullName,
    externalSource: isForge ? "forgejo" : "github",
    externalId: issue?.node_id ? String(issue.node_id) : `forge:${repoFullName}#${issue!.number}`,
    githubNumber: issue.number,
    title: typeof issue.title === "string" ? issue.title : "",
    body: typeof issue.body === "string" ? issue.body : "",
    state: issue.state === "closed" ? "closed" : "open",
    action,
    externalUrl: typeof issue.html_url === "string" ? issue.html_url : "",
    senderLogin: senderLogin ?? "",
    assigneeLogin: typeof issue.assignee?.login === "string" ? issue.assignee.login : null,
    occurredAt: new Date().toISOString(),
  };

  let result: CoreSyncResult;
  try {
    result = await fetchSync(syncPayload, row.request_id ?? undefined);
  } catch {
    await updateStatus(pool, row.id, "failed", null, "core sync request failed");
    return { httpStatus: 502, body: { status: "failed" } };
  }
  if (result.status === 200 || result.status === 201) {
    await updateStatus(pool, row.id, "processed", null, null);
    return { httpStatus: 200, body: { status: "processed" } };
  }
  const body = result.body as { error?: { details?: { reason?: string } } } | undefined;
  if (result.status === 404 && body?.error?.details?.reason === "unlinked") {
    await updateStatus(pool, row.id, "failed", "unlinked", "unlinked");
    return { httpStatus: 200, body: { status: "failed", reason: "unlinked" } };
  }
  await updateStatus(pool, row.id, "failed", null, `core sync failed: HTTP ${result.status}`);
  return { httpStatus: 502, body: { status: "failed" } };
}

function registerWebhookRoutes(app: FastifyInstance, deps: WebhookDeps): void {
  const { pool, config } = deps;
  const limiter = new RateLimiter();

  // Raw-body parser scoped to this content type: bytes are preserved exactly
  // as sent so HMAC verification sees what GitHub signed. Registered before
  // routes; replaces Fastify's default JSON parser for application/json.
  app.addContentTypeParser(
    "application/json",
    { parseAs: "buffer", bodyLimit: 1_000_000 },
    (req, body, done) => {
      req.rawBody = body as Buffer;
      done(null, body);
    },
  );

  const requireAdmin = async (req: import("fastify").FastifyRequest): Promise<void> => {
    const provided = req.headers["x-internal-token"] as string | undefined;
    if (!tokenMatches(provided, config.adminInternalToken)) {
      throw unauthorized("Invalid internal token");
    }
  };

  const firstHeader = (req: import("fastify").FastifyRequest, names: string[]): string | undefined => {
    for (const name of names) {
      const v = req.headers[name];
      if (typeof v === "string" && v) return v;
    }
    return undefined;
  };

  // Shared intake for GitHub and Forgejo/Gitea (CONTRACTS §5 normative order:
  // rate-limit → verify HMAC over raw bytes → require delivery id → insert
  // ON CONFLICT DO NOTHING → process synchronously). Forge deliveries use
  // X-Forgejo-*/X-Gitea-* headers and the same sha256 HMAC scheme.
  const handleDelivery = async (
    req: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply,
    opts: { secret: string; forge?: boolean },
  ) => {
    if (config.rateLimitEnabled && !limiter.check(`webhook:${req.ip}`, 600, 60_000)) throw rateLimited();

    const rawBody = req.rawBody ?? Buffer.alloc(0);
    const signature = req.headers["x-hub-signature-256"] as string | undefined;
    if (!verifySignature(rawBody, signature, opts.secret)) {
      throw unauthorized("Invalid webhook signature");
    }
    const deliveryId = firstHeader(req, ["x-github-delivery", "x-forgejo-delivery", "x-gitea-delivery"]);
    if (!deliveryId) throw validationError("Missing delivery id header");

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>;
    } catch {
      throw validationError("Malformed JSON body");
    }
    const eventType = firstHeader(req, ["x-github-event", "x-forgejo-event", "x-gitea-event"]) ?? "unknown";
    const storedPayload = opts.forge ? { ...payload, _forgejo: true } : payload;

    const inserted = await insertEvent(pool, {
      deliveryId,
      eventType,
      payload: storedPayload,
      rawBody: rawBody.toString("utf8"),
      requestId: req.id,
    });
    if (!inserted) {
      const existing = await getByDelivery(pool, deliveryId);
      if (!existing) throw new ApiError("INTERNAL", "Internal server error");
      if (existing.status === "failed") {
        const outcome = await processEvent(deps, existing);
        return reply.status(outcome.httpStatus).send({ ...outcome.body, duplicate: true });
      }
      return reply
        .status(200)
        .send({ status: existing.status, duplicate: true });
    }

    const outcome = await processEvent(deps, inserted);
    return reply.status(outcome.httpStatus).send(outcome.body);
  };

  app.post("/webhooks/github", async (req, reply) =>
    handleDelivery(req, reply, { secret: config.githubWebhookSecret }),
  );

  // Forgejo/Gitea: point the forge's webhook at this URL with the forge
  // secret (FORGE_WEBHOOK_SECRET, else GITHUB_WEBHOOK_SECRET). Events:
  // issues + pull_request sync like GitHub; everything else is acked ignored.
  app.post("/webhooks/forgejo", async (req, reply) =>
    handleDelivery(req, reply, { secret: config.forgeWebhookSecret, forge: true }),
  );

  app.get("/events", { preHandler: requireAdmin }, async (req, reply) => {
    const query = req.query as { limit?: string; cursor?: string };
    const limit = query.limit === undefined ? 25 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw validationError("limit must be between 1 and 100");
    }
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const rows = await listEvents(pool, { limit, cursor });
    const items = rows.slice(0, limit).map(serializeEvent);
    const last = rows[limit - 1];
    const nextCursor = rows.length > limit && last ? encodeCursor(last) : null;
    return reply.send({ items, nextCursor });
  });

  app.post<{ Params: { id: string } }>(
    "/events/:id/reprocess",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const row = await getById(pool, req.params.id).catch(() => null);
      if (!row) throw notFound("Event not found");
      if (row.status === "processed") throw conflict("Event already processed");
      const outcome = await processEvent(deps, row);
      const fresh = await getById(pool, row.id);
      return reply.status(202).send({ status: fresh?.status ?? outcome.body.status });
    },
  );
}
