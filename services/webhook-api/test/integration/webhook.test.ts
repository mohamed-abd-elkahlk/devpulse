import { createHmac, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { buildApp, type CoreSyncFn, type CoreSyncResult } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { applyMigrations } from "../../src/lib/store.js";

const SECRET = "whsec-test-secret";
const ADMIN_TOKEN = "admin-token";

function testDatabaseUrl(): string {
  // Dedicated DB, NOT the shared devpulse_test: the node suites run in
  // parallel in CI, and creating github_events in core's DB makes core's
  // `prisma migrate deploy` fail with P3005 (schema not empty), while
  // core's resetDb would wipe this suite's tables mid-run.
  const raw = process.env.TEST_DATABASE_URL
    ?? process.env.DATABASE_URL?.replace(/\/[^/?]+(\?.*)?$/, "/devpulse_test$1")
    ?? "postgres://devpulse:devpulse@localhost:5432/devpulse_test";
  return raw.replace(/\/([^/?]+)(\?.*)?$/, (_m, db: string, q?: string) =>
    `/${db.endsWith("_webhook") ? db : `${db}_webhook`}${q ?? ""}`,
  );
}

/** Create the webhook test database on the same server if it doesn't exist. */
async function ensureTestDatabase(): Promise<void> {
  const target = new URL(testDatabaseUrl());
  const dbName = target.pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(dbName)) throw new Error(`unsafe test database name: ${dbName}`);
  target.pathname = "/postgres";
  const admin = new Pool({ connectionString: target.toString() });
  try {
    const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (!rowCount) await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }
}

const sign = (body: Buffer): string =>
  `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

let pool: Pool;
let app: ReturnType<typeof buildApp>;
let syncCalls: Array<Record<string, unknown>> = [];
let prSyncCalls: Array<Record<string, unknown>> = [];
let syncRequestIds: Array<string | undefined> = [];
let prSyncRequestIds: Array<string | undefined> = [];
let syncResponder: CoreSyncFn = async () => ({ status: 201, body: { issueId: "i1", created: true } });

function issuePayload(action = "opened", overrides: Record<string, unknown> = {}) {
  return {
    action,
    issue: {
      node_id: "I_kwDOExample",
      number: 42,
      title: "Mirrored bug",
      body: "from github",
      state: action === "closed" ? "closed" : "open",
      html_url: "https://github.com/devpulse/demo/issues/42",
      ...(overrides.issue as Record<string, unknown> | undefined),
    },
    repository: { full_name: "devpulse/demo" },
    sender: { login: "octocat" },
    ...Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== "issue")),
  };
}

async function send(
  raw: string | Buffer,
  opts: { event?: string; delivery?: string; signature?: string | false; requestId?: string } = {},
) {
  const body = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-github-event": opts.event ?? "issues",
    "x-github-delivery": opts.delivery ?? randomUUID(),
    ...(opts.requestId ? { "x-request-id": opts.requestId } : {}),
  };
  if (opts.signature !== false) {
    headers["x-hub-signature-256"] = opts.signature ?? sign(body);
  }
  return app.inject({ method: "POST", url: "/webhooks/github", headers, payload: body });
}

async function rows(): Promise<Array<Record<string, unknown>>> {
  const res = await pool.query("SELECT * FROM github_events ORDER BY received_at DESC, id DESC");
  return res.rows as Array<Record<string, unknown>>;
}

beforeAll(async () => {
  await ensureTestDatabase();
  pool = new Pool({ connectionString: testDatabaseUrl() });
  await pool.query("DROP TABLE IF EXISTS github_events CASCADE");
  const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "db", "migrations");
  await applyMigrations(pool, migrationsDir);
  const config = loadConfig({
    DATABASE_URL: testDatabaseUrl(),
    GITHUB_WEBHOOK_SECRET: SECRET,
    ADMIN_INTERNAL_TOKEN: ADMIN_TOKEN,
    WEBHOOK_INTERNAL_TOKEN: "wh-token",
    GITHUB_BOT_LOGIN: "devpulse-bot",
  });
  app = buildApp({
    checks: { checkPostgres: async () => true },
    pool,
    config,
    fetchSync: async (payload, requestId) => {
      syncCalls.push(payload);
      syncRequestIds.push(requestId);
      return syncResponder(payload);
    },
    fetchPrSync: async (payload, requestId) => {
      prSyncCalls.push(payload);
      prSyncRequestIds.push(requestId);
      return { status: 200, body: { linked: 1, closed: [42] } };
    },
  });
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE github_events RESTART IDENTITY CASCADE");
  syncCalls = [];
  prSyncCalls = [];
  syncRequestIds = [];
  prSyncRequestIds = [];
  syncResponder = async () => ({ status: 201, body: { issueId: "i1", created: true } });
});

describe("signature gate (verify BEFORE persist)", () => {
  it("rejects tampered body / wrong secret / missing header with no row inserted", async () => {
    const good = Buffer.from(JSON.stringify(issuePayload()));
    const tampered = await send(Buffer.from(JSON.stringify(issuePayload("closed"))), {
      signature: sign(good),
    });
    expect(tampered.statusCode).toBe(401);

    const wrongSecret = await send(good, {
      signature: `sha256=${createHmac("sha256", "nope").update(good).digest("hex")}`,
    });
    expect(wrongSecret.statusCode).toBe(401);

    const missing = await send(good, { signature: false });
    expect(missing.statusCode).toBe(401);

    expect(await rows()).toHaveLength(0);
    expect(syncCalls).toHaveLength(0);
  });

  it("rejects a signature over re-serialized JSON", async () => {
    const raw = Buffer.from('{ "action" : "opened", "issue": {"number": 42} }');
    const reserialized = Buffer.from(JSON.stringify(JSON.parse(raw.toString())));
    const res = await send(reserialized, { signature: sign(raw) });
    expect(res.statusCode).toBe(401);
    expect(await rows()).toHaveLength(0);
  });

  it("rejects missing delivery id with 400 and oversized bodies with 413, storing nothing", async () => {
    const noDelivery = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issues",
        "x-hub-signature-256": sign(Buffer.from("{}")),
      },
      payload: "{}",
    });
    expect(noDelivery.statusCode).toBe(400);

    const big = Buffer.alloc(1_000_001, 0x78);
    const oversized = await send(big, { signature: sign(big) });
    expect(oversized.statusCode).toBe(413);
    expect(await rows()).toHaveLength(0);
  });
});

describe("sync happy paths + mapping", () => {
  it("opened syncs with mapped payload and marks processed", async () => {
    const res = await send(JSON.stringify(issuePayload("opened")));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "processed" });
    expect(syncCalls).toHaveLength(1);
    expect(syncCalls[0]).toMatchObject({
      repoFullName: "devpulse/demo",
      externalId: "I_kwDOExample",
      githubNumber: 42,
      title: "Mirrored bug",
      state: "open",
      action: "opened",
      senderLogin: "octocat",
    });
    const stored = await rows();
    expect(stored[0]!.status).toBe("processed");
  });

  it("closed maps to state=closed; edited syncs as edited", async () => {
    await send(JSON.stringify(issuePayload("closed")));
    expect(syncCalls[0]).toMatchObject({ state: "closed", action: "closed" });
    await send(JSON.stringify(issuePayload("edited")));
    expect(syncCalls[1]).toMatchObject({ action: "edited" });
  });

  it("non-issues events, bot senders, and deleted actions are processed-but-ignored", async () => {
    const pr = await send(JSON.stringify(issuePayload()), { event: "push" });
    expect(pr.statusCode).toBe(200);
    const bot = await send(
      JSON.stringify(issuePayload("opened", { sender: { login: "devpulse-bot" } })),
    );
    expect(bot.statusCode).toBe(200);
    const deleted = await send(JSON.stringify(issuePayload("deleted")));
    expect(deleted.statusCode).toBe(200);

    expect(syncCalls).toHaveLength(0);
    const reasons = (await rows()).map((r) => r.reason).sort();
    expect(reasons).toEqual(["ignored:action=deleted", "ignored:bot", "ignored:event_type"]);
  });
});

describe("pull_request forwarding (Step 7h)", () => {
  it("merged PRs forward to core PR sync with merged state", async () => {
    const payload = {
      action: "closed",
      pull_request: {
        number: 7,
        title: "Fix it",
        body: "Fixes #42",
        html_url: "https://github.com/devpulse/demo/pull/7",
        state: "closed",
        merged: true,
      },
      repository: { full_name: "devpulse/demo" },
      sender: { login: "octocat" },
    };
    const res = await send(JSON.stringify(payload), { event: "pull_request" });
    expect(res.statusCode).toBe(200);
    expect(prSyncCalls).toHaveLength(1);
    expect(prSyncCalls[0]).toMatchObject({
      repoFullName: "devpulse/demo",
      prNumber: 7,
      state: "merged",
      title: "Fix it",
    });
    expect(syncCalls).toHaveLength(0);
    const all = await rows();
    expect(all[0]).toMatchObject({ status: "processed" });
  });
});

describe("dedupe + failure lifecycle", () => {
  it("duplicate of processed is a no-op (sync called once)", async () => {
    const delivery = randomUUID();
    const body = JSON.stringify(issuePayload());
    const first = await send(body, { delivery });
    const second = await send(body, { delivery });
    expect(first.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ status: "processed", duplicate: true });
    expect(syncCalls).toHaveLength(1);
    expect(await rows()).toHaveLength(1);
  });

  it("core 500 → 502 + failed row; GitHub redelivery reprocesses to success", async () => {
    let attempts = 0;
    syncResponder = async () => {
      attempts += 1;
      return attempts === 1
        ? { status: 500, body: { error: { code: "INTERNAL", message: "boom" } } }
        : { status: 200, body: { issueId: "i1", created: false } };
    };
    const delivery = randomUUID();
    const body = JSON.stringify(issuePayload());
    const first = await send(body, { delivery });
    expect(first.statusCode).toBe(502);
    expect((await rows())[0]!.status).toBe("failed");

    const second = await send(body, { delivery });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ status: "processed", duplicate: true });
    expect(attempts).toBe(2);
    expect((await rows())[0]!.status).toBe("processed");
  });

  it("unlinked repo → failed/unlinked but still 200 to GitHub", async () => {
    syncResponder = async (): Promise<CoreSyncResult> => ({
      status: 404,
      body: { error: { code: "NOT_FOUND", message: "no project", details: { reason: "unlinked" } } },
    });
    const res = await send(JSON.stringify(issuePayload()));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "failed", reason: "unlinked" });
    expect((await rows())[0]!.reason).toBe("unlinked");
  });

  it("core unreachable → 502 + failed row with recorded error", async () => {
    syncResponder = async () => {
      throw new Error("ECONNREFUSED");
    };
    const res = await send(JSON.stringify(issuePayload()));
    expect(res.statusCode).toBe(502);
    const row = (await rows())[0]!;
    expect(row.status).toBe("failed");
    expect(row.error).toContain("core sync request failed");
  });
});

describe("edge cases", () => {
  it("concurrent duplicate deliveries store one row and sync once", async () => {
    const delivery = randomUUID();
    const body = JSON.stringify(issuePayload());
    const [a, b] = await Promise.all([
      send(body, { delivery }),
      send(body, { delivery }),
    ]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(await rows()).toHaveLength(1);
    expect(syncCalls).toHaveLength(1);
  });

  it("malformed JSON with a valid signature is 400 and stores nothing", async () => {
    const res = await send("{not json");
    expect(res.statusCode).toBe(400);
    expect(await rows()).toHaveLength(0);
    expect(syncCalls).toHaveLength(0);
  });

  it("missing issue node_id is recorded failed/malformed with 200", async () => {
    const payload = issuePayload("opened", { issue: { node_id: undefined } });
    // JSON.stringify drops undefined keys — simulate a payload without node_id
    const body = JSON.stringify({
      ...payload,
      issue: { ...(payload.issue as Record<string, unknown>), node_id: undefined },
    });
    const res = await send(body);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "failed", reason: "malformed" });
    expect(syncCalls).toHaveLength(0);
  });

  it("unhandled actions (assigned) are processed-but-ignored", async () => {
    const res = await send(JSON.stringify(issuePayload("assigned")));
    expect(res.statusCode).toBe(200);
    expect(syncCalls).toHaveLength(0);
    expect((await rows())[0]!.reason).toBe("ignored:action=assigned");
  });

  it("stale received rows can be rescued via reprocess", async () => {
    const delivery = randomUUID();
    await pool.query(
      `INSERT INTO github_events (delivery_id, event_type, payload, raw_body, status)
       VALUES ($1, 'issues', $2::jsonb, $3, 'received')`,
      [delivery, JSON.stringify(issuePayload()), "{}"],
    );
    const row = (await rows())[0]!;
    const res = await app.inject({
      method: "POST",
      url: `/events/${row.id}/reprocess`,
      headers: { "x-internal-token": ADMIN_TOKEN },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ status: "processed" });
    expect(syncCalls).toHaveLength(1);
  });

  it("events list never exposes raw_body", async () => {
    await send(JSON.stringify(issuePayload()));
    const res = await app.inject({
      method: "GET",
      url: "/events",
      headers: { "x-internal-token": ADMIN_TOKEN },
    });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { items: Array<Record<string, unknown>> }).items;
    expect(items[0]?.raw_body).toBeUndefined();
    expect(items[0]?.rawBody).toBeUndefined();
  });
});

describe("admin events API", () => {
  it("invalid event id is 404, not 500", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/events/not-a-uuid/reprocess",
      headers: { "x-internal-token": ADMIN_TOKEN },
    });
    expect(res.statusCode).toBe(404);
  });

  it("requires the admin token, paginates newest-first, validates cursor/limit", async () => {
    await send(JSON.stringify(issuePayload()));
    await send(JSON.stringify(issuePayload()));

    const noToken = await app.inject({ method: "GET", url: "/events" });
    expect(noToken.statusCode).toBe(401);
    const wrong = await app.inject({
      method: "GET",
      url: "/events",
      headers: { "x-internal-token": "nope" },
    });
    expect(wrong.statusCode).toBe(401);

    const page1 = await app.inject({
      method: "GET",
      url: "/events?limit=1",
      headers: { "x-internal-token": ADMIN_TOKEN },
    });
    expect(page1.statusCode).toBe(200);
    const body1 = page1.json() as { items: Array<{ id: string }>; nextCursor: string | null };
    expect(body1.items).toHaveLength(1);
    expect(body1.nextCursor).toBeTruthy();

    const page2 = await app.inject({
      method: "GET",
      url: `/events?limit=1&cursor=${body1.nextCursor}`,
      headers: { "x-internal-token": ADMIN_TOKEN },
    });
    const body2 = page2.json() as { items: Array<{ id: string }> };
    expect(body2.items).toHaveLength(1);
    expect(body2.items[0]?.id).not.toBe(body1.items[0]?.id);

    const badLimit = await app.inject({
      method: "GET",
      url: "/events?limit=0",
      headers: { "x-internal-token": ADMIN_TOKEN },
    });
    expect(badLimit.statusCode).toBe(400);
    const badCursor = await app.inject({
      method: "GET",
      url: "/events?cursor=garbage!!!",
      headers: { "x-internal-token": ADMIN_TOKEN },
    });
    expect(badCursor.statusCode).toBe(400);
  });

  it("reprocess rescues a failed row (202), conflicts on processed, 404s unknown", async () => {
    syncResponder = async () => ({ status: 500, body: { error: { code: "INTERNAL", message: "x" } } });
    await send(JSON.stringify(issuePayload()));
    const failed = (await rows())[0]!;
    expect(failed.status).toBe("failed");

    syncResponder = async () => ({ status: 201, body: { issueId: "i1", created: true } });
    const reprocessed = await app.inject({
      method: "POST",
      url: `/events/${failed.id}/reprocess`,
      headers: { "x-internal-token": ADMIN_TOKEN },
    });
    expect(reprocessed.statusCode).toBe(202);
    expect(reprocessed.json()).toMatchObject({ status: "processed" });

    const again = await app.inject({
      method: "POST",
      url: `/events/${failed.id}/reprocess`,
      headers: { "x-internal-token": ADMIN_TOKEN },
    });
    expect(again.statusCode).toBe(409);

    const unknown = await app.inject({
      method: "POST",
      url: `/events/${randomUUID()}/reprocess`,
      headers: { "x-internal-token": ADMIN_TOKEN },
    });
    expect(unknown.statusCode).toBe(404);
  });
});

describe("forgejo/gitea intake (POST /webhooks/forgejo)", () => {
  const forgeIssuePayload = (action = "opened") => ({
    action,
    issue: {
      // No node_id on Forgejo/Gitea.
      number: 7,
      title: "Forge bug",
      body: "from forgejo",
      state: action === "closed" ? "closed" : "open",
      html_url: "https://forge.example.com/team/demo/issues/7",
    },
    repository: { full_name: "team/demo" },
    sender: { login: "forger" },
  });

  const sendForge = (raw: Buffer, opts: { delivery?: string | false; signature?: string | false; event?: string; requestId?: string } = {}) => {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-forgejo-event": opts.event ?? "issues",
      ...(opts.requestId ? { "x-request-id": opts.requestId } : {}),
    };
    if (opts.delivery !== false) headers["x-forgejo-delivery"] = opts.delivery ?? randomUUID();
    if (opts.signature !== false) headers["x-hub-signature-256"] = opts.signature ?? sign(raw);
    return app.inject({ method: "POST", url: "/webhooks/forgejo", headers, payload: raw });
  };

  it("normalizes a forge issue (synthesized externalId, forgejo source) into core sync", async () => {
    const res = await sendForge(Buffer.from(JSON.stringify(forgeIssuePayload())));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "processed" });
    expect(syncCalls).toHaveLength(1);
    // No inbound x-request-id → a generated one is forwarded to core + stored.
    expect(syncRequestIds[0]).toBeTruthy();
    expect((await rows())[0]).toMatchObject({ request_id: syncRequestIds[0] });
    expect(syncCalls[0]).toMatchObject({
      repoFullName: "team/demo",
      externalSource: "forgejo",
      externalId: "forge:team/demo#7",
      githubNumber: 7,
      title: "Forge bug",
    });
  });

  it("rejects bad signature with no row and missing delivery id with 400", async () => {
    const body = Buffer.from(JSON.stringify(forgeIssuePayload()));
    const bad = await sendForge(body, {
      signature: `sha256=${createHmac("sha256", "nope").update(body).digest("hex")}`,
    });
    expect(bad.statusCode).toBe(401);
    expect(await rows()).toHaveLength(0);

    const noDelivery = await sendForge(body, { delivery: false });
    expect(noDelivery.statusCode).toBe(400);
    expect(await rows()).toHaveLength(0);
  });

  it("forwards forge pull_request merges with source=forgejo", async () => {
    const payload = {
      action: "closed",
      pull_request: {
        number: 9,
        title: "Fixes #3",
        body: "",
        html_url: "https://forge.example.com/team/demo/pulls/9",
        state: "closed",
        merged: true,
      },
      repository: { full_name: "team/demo" },
      sender: { login: "forger" },
    };
    const res = await sendForge(Buffer.from(JSON.stringify(payload)), { event: "pull_request" });
    expect(res.statusCode).toBe(200);
    expect(prSyncCalls).toHaveLength(1);
    expect(prSyncCalls[0]).toMatchObject({ source: "forgejo", prNumber: 9, state: "merged" });
  });

  it("forwards an inbound x-request-id to core sync unchanged", async () => {
    const res = await sendForge(Buffer.from(JSON.stringify(forgeIssuePayload())), {
      requestId: "trace-forge-12345678",
    });
    expect(res.statusCode).toBe(200);
    expect(syncRequestIds[0]).toBe("trace-forge-12345678");
    expect((await rows())[0]).toMatchObject({ request_id: "trace-forge-12345678" });
  });

  it("acks non-issue/PR forge events as ignored", async () => {
    const res = await sendForge(Buffer.from(JSON.stringify({ ref: "refs/heads/main" })), { event: "push" });
    expect(res.json()).toMatchObject({ status: "processed", reason: "ignored:event_type" });
    expect(syncCalls).toHaveLength(0);
  });
});
