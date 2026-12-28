# DevPulse

> A lightweight project/issue tracker with live collaboration, background job processing,
> and GitHub integration — built as six small services that each demonstrate one backend
> skill while working together as one product: transactional job enqueueing (Postgres queue),
> best-effort realtime updates (Redis pub/sub → WebSocket rooms), and HMAC-verified GitHub
> webhook mirroring, all observable from an operator dashboard.

**Run it:**

```bash
cp .env.example .env && docker compose up -d && make dev   # dev stack → http://localhost:3000
make deploy                                                  # prod stack (Caddy TLS) → docs/DEPLOY.md
```

**Demo:** [`docs/demo/live-update.webm`](docs/demo/live-update.webm) — side-by-side, recorded
by the Playwright realtime spec (`PW_RECORD=1`): the owner creates an issue and the member's
tab shows it without reloading; the member comments and the owner's tab updates live.
Sequence diagram: [`docs/diagrams/live-update-sequence.html`](docs/diagrams/live-update-sequence.html).
The full 60–90s walkthrough (assign → Mailpit email → dead-job retry → GitHub issue →
admin chart) lands with Phases 5–7.

![DevPulse project page: create form, filters, and List/Board/Table/Calendar/Timeline views](docs/screenshots/project.png)

![DevPulse issue page: edit form with status, priority, links, and metadata sidebar](docs/screenshots/issue.png)

## Quick start

```bash
cp .env.example .env        # fill secrets: openssl rand -hex 32 (distinct value per secret)
docker compose up -d        # postgres, redis, mailpit (dev SMTP UI: http://localhost:8025)
```

Then bootstrap databases (`make bootstrap` creates `devpulse_test`) and migrate in
ownership order — Prisma (core-api), then the job-queue-owned `jobs` SQL (Phase 1):

```bash
set -a && . ./.env && set +a
pnpm install
pnpm --filter @devpulse/core-api exec prisma migrate deploy
docker compose exec -T postgres psql -U devpulse -d devpulse \
  -f - < services/job-queue/migrations/20261212000000_create_jobs.sql
pnpm --filter @devpulse/core-api run seed   # demo@devpulse.local / devpulse-demo-pass (+ teammate)
```

Run services:

```bash
pnpm --filter @devpulse/core-api run dev                                  # :4000 (tsx watch)
pnpm --filter @devpulse/web run dev                                       # :3000 product UI
pnpm --filter @devpulse/admin run dev                                     # :3001 operator dashboard (admin / devpulse-admin-pass)
pnpm --filter @devpulse/webhook-api run dev                               # :4300 GitHub ingress
cargo run --manifest-path services/job-queue/Cargo.toml &                 # :4100 worker + status API
cargo run --manifest-path services/ws-service/Cargo.toml &                # :4200 realtime rooms
curl localhost:4000/healthz localhost:4100/healthz localhost:4200/healthz localhost:4300/healthz
make check   # Node lint+typecheck+tests (core 38, webhook 4, web 9) + Rust tests (8)
pnpm --filter @devpulse/web run test:e2e   # Playwright journey: owner/member/outsider browser contexts
```

**web (Phase 2):** login/signup with single-flight refresh (memory-only token), project/
issue/comment CRUD, member management, owner-only project settings incl. GitHub repo
linking, frozen TanStack keys (`src/lib/query-keys.ts`) that Phase 4 live invalidation
will reuse. The app works end-to-end against core-api today; realtime arrives in Phase 4.

**core-api surface (Phase 1, frozen by `test/endpoint-snapshot.test.ts`):** auth
(register/login/refresh/logout/ws-ticket/me), projects + members, issues + comments with
cursor pagination, internal membership lookup + GitHub issues-sync. Creating/assigning an
issue enqueues `notify_user` in the same transaction (watch it: `SELECT type,status,payload FROM jobs`).

**job-queue (Phase 3):** Postgres-backed workers claim jobs with
`SELECT ... FOR UPDATE SKIP LOCKED`, retry with capped exponential backoff + jitter,
dead-letter at `max_attempts`, and a reaper recovers crashed jobs. Handlers send real
email via SMTP (Mailpit UI at :8025 shows it); state machine diagram:
[`docs/diagrams/job-lifecycle.html`](docs/diagrams/job-lifecycle.html)
(source `job-lifecycle.json`). Status API (`GET /jobs`, `/stats`, dead-job retry) is
token-gated for the Phase 6 admin BFF.

**admin (Phase 6):** operator dashboard reachable only through session-gated BFF
route handlers in the Next.js server (the internal token never reaches the browser):
job queue table with dead-job retry, webhook event log with reprocess, `/stats`
throughput chart, and per-service health cards. Login: `admin` / `devpulse-admin-pass`
(dev hash in `.env.example`).

**webhook-api (Phase 5):** raw-body HMAC verified before anything is persisted
(bad signatures store nothing), delivery dedupe, synchronous sync into core-api with
502-on-failure redelivery semantics, and a token-gated event log for the admin BFF.
Sequence diagram: [`docs/diagrams/webhook-sequence.html`](docs/diagrams/webhook-sequence.html).
Real-GitHub setup (smee.io/ngrok): `services/webhook-api/README.md`.

Full-system proof: `make smoke` boots all six services against a throwaway database and
walks the whole story (assign → Mailpit email → job `succeeded` in admin → WS second tab →
signed webhook → kill worker mid-batch → reaper recovery → SIGTERM sweep + secret-in-logs
scan). It passes clean; run it from a fresh clone as the first health check.

Verified at Phase 1 exit: seeded fresh DB → login → assign issue → exactly one queued
`notify_user` job with the recipient snapshot; rollback ⇒ neither issue nor job; full suite
serial against `devpulse_test` (dev DB untouched by tests). Phase 3 exit adds: live worker
processed the queued job and delivered mail to Mailpit; a malformed job dead-lettered at
2 attempts, admin retry requeued it, and it dead-lettered again; SIGTERM drained cleanly.
Earlier Phase 0 verification (compose boot, health endpoints, fail-fast env, SIGTERM) still
applies to all four services.

## Deploying (production-shaped, single host)

Full guide: [`docs/DEPLOY.md`](docs/DEPLOY.md). One-command prod stack
(Docker images per service + Caddy TLS edge, migrations at boot):

```bash
cp .env.example .env
# fill REAL distinct secrets (never the placeholders):  openssl rand -hex 32  (per secret)
# set SITE_DOMAIN / ADMIN_DOMAIN to real hostnames
./scripts/check-env.sh        # audit: required vars, distinct/non-placeholder secrets, argon2id hash
make deploy                   # docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

Bare-metal alternative (no Docker): `docker compose up -d` for infra, Prisma +
job-queue SQL migrations, `pnpm --filter … run build`, `cargo build --release`,
run the six binaries behind your own reverse proxy; `make smoke` is the
full-system regression gate (throwaway DB; stop dev servers first).

- **Secrets:** every service fails fast at boot naming any missing required var
  (`scripts/check-env.sh` audits distinctness/non-placeholder values; it never prints values).
  Restart processes after rotating any secret — internal tokens must stay in sync across services.
- **TLS:** terminate HTTPS at your reverse proxy (Caddy/nginx) in front of web/admin/core;
  use `wss://` for the WebSocket service in production (`NEXT_PUBLIC_WS_URL`) and set
  `NODE_ENV=production` so cookies get `Secure`. Webhook ingress stays behind the same
  HMAC verification — never expose it without the secret.
- **SMTP:** point `SMTP_HOST/SMTP_PORT` (and `SMTP_FROM`) at a real provider; Mailpit is dev-only.
- **Backups:** `docker compose exec postgres pg_dump -U devpulse devpulse > backup.sql`
  (single shared DB; logical table ownership by convention — see ARCHITECTURE.md).
- **GitHub/GitLab webhooks in production:** point the provider at your public
  `https://<host>/webhooks/github` path (reverse proxy to :4300) instead of smee.io.

## Architecture

Ports, ownership, and data flow: `docs/ARCHITECTURE.md`. Interactive system map:
[`docs/diagrams/system-architecture.html`](docs/diagrams/system-architecture.html)
(open locally; sources in `docs/diagrams/*.json` rebuild it). Wire contracts (REST,
events, jobs, WS, webhook, admin BFF): **`docs/CONTRACTS.md` is the source of truth.**

| Service | Port | Stack | What it demonstrates |
|---|---|---|---|
| core-api | 4000 | Node, Fastify, Prisma, Postgres, zod, argon2, JWT | REST + authz matrix, refresh rotation, transactional outbox-style job enqueue |
| job-queue | 4100 | Rust, tokio, axum, sqlx | `SKIP LOCKED` claiming, backoff/jitter, dead-letter, stale-job reaper |
| ws-service | 4200 | Rust, tokio, axum ws, Redis | Room hub, ticket auth, fail-closed membership, backpressure |
| webhook-api | 4300 | Node, Fastify, pg | Raw-body HMAC verify-before-persist, delivery dedupe, event mapping |
| web | 3000 | Next.js, TanStack Query | CRUD UI + WS invalidation/refetch realtime strategy |
| admin | 3001 | Next.js, Recharts, BFF | Operator view: job/event observability behind a session-gated BFF |

Three flows that carry the whole story: **assign issue** → job INSERT in the same transaction →
SKIP LOCKED claim → SMTP/Mailpit. **Comment/status change** → publish after commit → Redis →
room broadcast → client invalidates + refetches. **GitHub issue** → HMAC verify → dedupe →
core-api internal sync (same-tx `notify_team` job) → appears in DevPulse + admin event log.

## Logging & request tracing

Logging runs on Grafana Alloy → Loki → Grafana (compose profile `observability`;
the old home-grown log-service/indexer is gone). `make dev` (one command:
`node scripts/dev.mjs`) starts every service and tees each service's stdout/stderr
into spool files `logs/<service>.log` — the files exist only because dev services
run on the host, not in containers; **Alloy** tails them, **Loki** stores them
(only the low-cardinality `service` label; `request_id`/`level`/`event` are
structured metadata), and **Grafana** (:3031, "DevPulse Logs" dashboard) is the
query UI. Loggers per runtime: Fastify's built-in **Pino** in
core-api/webhook-api, **Pino** server-side in the Next.js apps (web + admin BFF;
no browser log collection), and Rust **tracing + tracing-subscriber JSON** in
ws-service/job-queue. One-command observability setup:

```bash
docker compose --profile observability up -d   # alloy + loki (:3100) + grafana (:3031)
make dev                                       # services tee stdout → logs/*.log → Alloy → Loki
```

**Correlation:** every entry point mints or accepts one `request_id` —
the browser sends `x-request-id` per API call, webhook deliveries carry it per
delivery (webhook-api stores it on the event row and forwards it to core-api), and
the admin BFF forwards it upstream. Fastify `genReqId` honours well-formed inbound
ids and replaces malformed ones with UUIDs; core-api binds the id to the async
context so app logs, published WS events (`requestId`), enqueued job payloads
(`request_id`), and ws-tickets (`reqId` claim) all carry it. ws-service additionally
logs a per-socket `connection_id`. Ids are log **fields** (structured metadata in
Loki), never labels — unique ids as labels would explode Loki's index. Trace any
request end-to-end in Grafana Explore, or via LogQL:

```bash
curl -G http://localhost:3100/loki/api/v1/query_range \
  --data-urlencode 'query={service=~".+"} |= "<request_id>"'
```

![Logging architecture: services tee JSON logs to files tailed by Alloy into Loki, queried in Grafana](docs/logging-architecture.png)

_Architecture (sources: `docs/logging-architecture.json`, rendered HTML alongside it)._

![One live request traced across webhook-api, core-api and ws-service by a single request_id](docs/logging-trace-proof.png)

_Proof: one live `trace-proof-…` request — signed webhook delivery → core-api sync →
Redis event relay — plus the WS leg (ticket `reqId` claim, subscribe membership check
with forwarded `x-request-id`, per-socket `connection_id`), queried back from Loki
by the `request_id` field._

## Why these choices (honest trade-offs)

- **Postgres queue, not Kafka/Redis/SQS:** the queue sharing Postgres with the business write is
  what makes enqueue atomic (no dual-write) with zero new infra. Cost: polling latency, table
  growth/vacuum management. Revisit only on measured pain — nothing here is benchmarked.
- **Rust for queue/WS, Node for APIs:** at this scale Node would work for all of it. Rust was a
  deliberate learning goal for long-lived workers/sockets and compile-checked SQL. No speed or
  connection-count claims are made (none measured).
- **Best-effort realtime, not an outbox:** Redis pub/sub + refetch-on-reconnect/resync is simple
  and heals almost everything; the residual gap (crash between commit and PUBLISH) is stated below.
- **Monorepo, shared `jobs` table exception:** one reviewable place for contracts+code, at the
  cost of two toolchains and one declared schema coupling (job-queue owns `jobs`; core-api only
  INSERTs). Logical ownership on one dev DB — not DB-per-service isolation.
- **Split internal tokens + admin BFF:** least-privilege per caller; the browser-facing admin
  reaches internal APIs only through session+CSRF-gated server handlers. Cost: an extra hop.

Per-service: core-api optimizes for correct authz/validation (the boring essential); webhook-api
is isolated so untrusted ingress never touches core secrets; job-queue exists to make failure
semantics (retry/dead/reaper) visible and testable; ws-service isolates fan-out backpressure from
the API; web's realtime is just query invalidation; admin proves the status APIs stand alone.

## Deferred (explicit, with re-entry triggers)

| Item | Why deferred | Revisit when |
|---|---|---|
| Presence | Needs shared state across ws instances | Multi-instance ws deployment |
| Daily digest job | Needs a scheduler owner + fan-out design | A named scheduler (core cron or job-queue timer) is designed |
| `send_email` job type | No producer in v1 (handlers send directly) | Password-reset flow exists |
| Membership cache | 60s post-removal window vs negligible subscribe cost | A `member.removed` eviction event exists |
| Project/member domain events | Clients refetch on subscribe/reconnect today | Live member-list updates are required |
| RS256 token signing | Key management out of scope for single-host dev | ws-service runs on a less-trusted host |
| Transactional outbox for Redis events | Best-effort + refetch heals; audit shows no measured loss pain | A lost event causes a real user-visible bug |
| Bidirectional GitHub sync | Needs GitHub App auth + conflict policy | Two-way sync becomes a product requirement |

## Known limitations (stated before you have to ask)

- Realtime is best-effort: no replay, no ordering guarantee, no transactional outbox (yet).
  Membership revocation takes effect on next subscribe/reconnect; in-memory presence is deferred.
- Single-instance WS rooms; scaling = more instances subscribed to Redis (presence/backpressure
  beyond drop-slow-client are unsolved).
- Postgres-queue polling/index/vacuum limits; duplicate email is possible inside the at-least-once
  crash window (handlers are idempotent, SMTP is not).
- Shared HS256 secret (ws host compromise can forge signatures — `aud`/`typ` separation mitigates
  routing, RS256 is the documented upgrade); shared-secret internal tokens (rotation = restart all
  holders); single global GitHub webhook secret; demo-grade single-admin auth, no per-admin audit.
- Mailpit is dev-only SMTP. No alerting beyond the admin dashboard. No performance numbers:
  this project claims correctness properties (tested), never throughput.

## Claims we do NOT make

Not measured, not claimed: "Rust is faster", any connection/throughput figures, "production-ready",
"exactly-once", unqualified "secure". What *is* claimed is listed per phase in `docs/BUILD_PLAN.md`
acceptance criteria, each backed by a named test.

## Repo map & verification

`docs/` (ARCHITECTURE, CONTRACTS, BUILD_PLAN, PROMPTS, API-INVENTORY — every route/hook/event/job with its file location, ROADMAP — what's next: live GitHub/GitLab sync, prod hardening, UI/UX, with files per step — **EXPLORE** — guided code-reading,
per-technology deep dives, break-it exercises, interview Q&A) · `services/` (core-api, webhook-api,
job-queue, ws-service) · `apps/` (web, admin) · root `CLAUDE.md` = canonical agent/owner rules
(`AGENTS.md` points to it). Webhook dev tunnel: smee.io/ngrok (Phase 5). Test commands per
phase: see BUILD_PLAN exit gates (real-Postgres integration, `sqlx::test`, signed webhook fixtures).
