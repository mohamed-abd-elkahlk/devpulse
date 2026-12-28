# DevPulse — Code Exploration & Learning Guide

How to read this codebase, understand every technology in it, and prove to
yourself you understand it by running and breaking its tests.

## 0. Three ways to use this guide

| Mode | Time | Do this |
|---|---|---|
| **Tour** | 30 min | §1 setup → §2 mental model → run `make smoke` and watch it → skim §3 golden thread |
| **Working knowledge** | 1 day | §2 → §3 → one service deep-dive from §4 (your choice) → its break-it exercises |
| **Interview-ready** | 2–3 days | All of §4 + §6 exercises + §7 questions answered out loud |

Golden rule: **never read a file without knowing which flow it belongs to.**
Every file below is tagged with the flow it serves.

---

## 1. Run it (verified commands)

```bash
cp .env.example .env
docker compose up -d                 # Postgres :5432, Redis :6379, Mailpit :1025/:8025
make bootstrap                       # creates devpulse_test DB
set -a && . ./.env && set +a
pnpm install
pnpm --filter @devpulse/core-api exec prisma migrate deploy
docker compose exec -T postgres psql -U devpulse -d devpulse \
  -f - < services/job-queue/migrations/20261212000000_create_jobs.sql
pnpm --filter @devpulse/core-api run seed
# demo logins: demo@devpulse.local / devpulse-demo-pass · admin: devpulse-admin-pass
```

Run everything the way smoke does (recommended first run — it starts all six
services against a throwaway DB and walks the whole story):

```bash
make smoke        # ~2-3 min incl. builds; ends with SIGTERM sweep + secret-in-logs scan
make check        # all unit/integration tests: JS 83 + Rust 30
```

Run services individually:

```bash
pnpm --filter @devpulse/core-api run dev        # :4000
pnpm --filter @devpulse/web run dev             # :3000
pnpm --filter @devpulse/admin run dev           # :3001
pnpm --filter @devpulse/webhook-api run dev     # :4300
cargo run --manifest-path services/job-queue/Cargo.toml   # :4100 (worker + status API)
cargo run --manifest-path services/ws-service/Cargo.toml  # :4200
```

---

## 2. Mental model (the whole system in one picture)

```
GitHub ──signed webhook──▶ webhook-api ──/internal──▶ core-api ──tx INSERT──▶ jobs (Postgres)
                                              │            │
web ──REST──▶ core-api ──publish after commit──┴──▶ Redis ──▶ ws-service ──WS──▶ web (other tab)
admin browser ──▶ admin BFF (server) ──▶ job-queue status / webhook events   │
job-queue workers ──SKIP LOCKED claim──▶ jobs ──SMTP──▶ Mailpit
```

Six services, three kinds of communication — this distinction is the interview:
1. **Sync REST** (web→core, webhook→core `/internal`, BFF→status APIs): request/response, auth matters.
2. **Async jobs** (Postgres table as queue): durable, retried, dead-lettered.
3. **Async events** (Redis pub/sub): fire-and-forget hints; clients refetch. *Not* durable.

Data ownership: core-api owns domain tables (Prisma), job-queue owns `jobs` (sqlx),
webhook-api owns `github_events` (raw SQL) — one shared dev DB, logical ownership only.

---

## 3. The golden thread (read in this order, follow one issue's life)

1. `apps/web/src/lib/api.ts` — `api.createIssue()` (browser → REST, token handling §5.7)
2. `services/core-api/src/modules/issues/routes.ts` — POST issue: membership check, counter, tx
3. `services/core-api/src/lib/jobs.ts` — **the transactional enqueue** (read the WHY block)
4. `services/core-api/src/events/publisher.ts` — publish *after* commit
5. `services/ws-service/src/redis_sub.rs` → `src/hub.rs` → `src/connection.rs` (fan-out to room)
6. `apps/web/src/lib/useProjectEvents.ts` + `src/lib/ws.ts` (invalidate → refetch)
7. `services/job-queue/src/worker/claim.rs` → `retry.rs` → `handlers/notify_user.rs` → `handlers/smtp.rs` (job → email)
8. `apps/admin/src/app/api/admin/jobs/route.ts` → `src/lib/server/proxy.ts` (operator views the job)

Then the ingress thread: `services/webhook-api/src/app.ts` (verify → dedupe → §5 mapping)
→ core `modules/internal/routes.ts` (sync + `notify_team` enqueue) → step 7 again.

Diagrams already drawn for you: `docs/diagrams/system-architecture.html`,
`live-update-sequence.html`, `webhook-sequence.html`, `job-lifecycle.html`
(sources are the sibling `.json` files — open them to see the exact claims).

---

## 4. Technology-by-technology

### 4.1 Infrastructure — Docker Compose, Postgres, Redis, Mailpit
*What:* containers for the three backing services; Postgres 16 (all durable state),
Redis 7 (pub/sub + ticket single-use set), Mailpit (fake SMTP server + web UI :8025 —
real email you can *see*, which is why tests assert on it).

| Learn | Read | Test it |
|---|---|---|
| Why a DB-backed queue needs no broker (§4.5) | `docker-compose.yml`, `docs/ARCHITECTURE.md` §decisions | `docker compose ps`; open Mailpit UI |
| Shared DB vs DB-per-service trade-off | `docs/CONTRACTS.md` §3 ownership note | `psql \d jobs` vs Prisma schema (jobs absent!) |

### 4.2 TypeScript + Fastify (core-api, webhook-api)
*What:* Node's fastest minimal framework. Key ideas used here: **plugins** (`@fastify/cors`,
`@fastify/cookie` — registered in `src/app.ts`), **hooks** (`preHandler` auth in
`src/plugins/authenticate.ts` — one place, no route can forget it), **content-type parsers**
(webhook's raw-body parser in `src/app.ts`), **error handler + 404 handler** shaping every
response into the contract envelope (`src/lib/errors.ts`).

```bash
# run just Fastify-level tests (inject(), no sockets)
pnpm --filter @devpulse/core-api exec vitest run test/health.test.ts test/endpoint-snapshot.test.ts
```

Break it: make `authenticate` sync (non-async) — watch internal-route tests hang
(Fastify 5 sync-hook stall; we hit this for real in Phase 1).

### 4.3 Prisma (schema, migrations, interactive transactions, raw SQL)
*What:* ORM + migration tool. `prisma/schema.prisma` is the domain model (note `jobs`
is deliberately *absent*). Load-bearing patterns:
- **Interactive `$transaction`** (`modules/issues/routes.ts`): counter increment + issue
  create + job INSERT commit or roll back *together* — the dual-write proof in
  `test/integration/tx-and-events.test.ts`.
- **Race-safe numbering:** `Project.issueCounter` incremented atomically — never `MAX()+1`
  (20-concurrent-creates test proves it).
- **`$executeRaw` tagged templates** (`lib/jobs.ts`): parameterized raw SQL into a table
  Prisma doesn't own. Never string-concatenate SQL.
- Migrations: `prisma migrate deploy` (CI/tests) vs `migrate diff` baseline trick we used
  for the pre-existing dev DB — see git history if curious.

```bash
pnpm --filter @devpulse/core-api exec vitest run test/integration/tx-and-events.test.ts
```

### 4.4 AuthN/Z — argon2id, hand-rolled HS256 JWT, refresh families
*Concepts:* password **hashing** (argon2id, `src/auth/passwords.ts` — slow on purpose,
cost parameters in code) vs **signing** (JWT = HMAC over claims, `src/auth/jwt.ts` — read
its WHY block: pinned `alg`, length-guarded `timingSafeEqual`, iss/aud/typ checks, no email
claim). **Refresh rotation:** opaque random token, SHA-256 at rest, family tree,
10s concurrent-refresh grace vs theft revocation (`src/auth/refresh.ts`).
**AuthZ matrix:** non-member → 404 (no existence leak), wrong role → 403
(`src/lib/authz.ts` + matrix in CONTRACTS §1).

```bash
pnpm --filter @devpulse/core-api exec vitest run test/jwt.test.ts test/integration/auth.test.ts
```

Break it: accept `alg:none` in `verify()` → jwt.test.ts must fail. Remove the 10s grace →
the race/reuse test fails. This is how you *know* you understand it.

### 4.5 Postgres job queue — SKIP LOCKED, backoff, reaper, dedupe
*Concepts:* `SELECT … FOR UPDATE SKIP LOCKED` lets N workers claim *different* rows without
blocking (`worker/claim.rs` WHY block). **At-least-once** delivery ⇒ handlers must be
idempotent; `dedupe_key` UNIQUE makes producer retries safe. Backoff boundary:
`attempts` increments **on claim**, so `attempts >= max` = dead after exactly max tries
(pure functions in `worker/retry.rs`, unit-pinned). Reaper: stale `running` rows return to
`queued` **without** incrementing attempts (`worker/reaper.rs`).

```bash
set -a && . ./.env && set +a
cargo test --manifest-path services/job-queue/Cargo.toml --test worker
```

Break it: delete `FOR UPDATE SKIP LOCKED` → concurrent-claim test fails (double-processing).
Change `2^(attempts-1)` to `2^attempts` → backoff unit test fails.

### 4.6 SMTP by hand (job-queue handlers)
*What:* `handlers/smtp.rs` is a minimal SMTP client over `TcpStream`: greeting/EHLO/
MAIL/RCPT/DATA, dot-stuffing, header sanitization (CRLF injection defence — unit-tested).
No mail library: ~120 lines you can fully explain. Mailpit is the receiving fake.

### 4.7 Rust async — tokio, axum, sqlx, channels, RwLock hub
*Concepts:* tasks (`tokio::spawn`), structured shutdown via `watch` channels
(`job-queue/src/main.rs`, `ws-service/src/main.rs`), `query_as` with explicit row structs
(no compile-time DB — unit tests run anywhere), bounded `mpsc` channels as backpressure
(slow consumer → close, never block), `RwLock` hub never held across `.await`
(`ws-service/src/hub.rs` WHY block), Axum state/middleware (`api/mod.rs` token guard).
The ws-service also hand-rolls its core-api membership HTTP call (`membership.rs`) and
verifies tickets with the `jsonwebtoken` crate (`ticket.rs`: SET NX single-use in Redis).

```bash
cargo test --manifest-path services/ws-service/Cargo.toml
```

Break it: in `hub.rs` broadcast, replace `try_send` with `.await` on the send — the
slow-consumer unit test now hangs/fails (that's why try_send + close exists).

### 4.8 Redis pub/sub + WebSocket rooms
*Concepts:* pub/sub is fire-and-forget (no replay, no ordering) — our correctness comes from
**refetch on reconnect/resync**, not from the stream (`redis_sub.rs`). Rooms = project-scoped
fan-out. Heartbeat = WS Ping *control frames*, not app messages. Ticket-in-URL is accepted
only because browsers can't set WS headers — mitigated by 60s single-use tickets
(`connection.rs`).

### 4.9 Webhook security — HMAC over raw bytes
*Concepts:* verify **before** persist (prevents delivery-ID pre-claim poisoning), raw bytes
only (re-serialized JSON breaks signatures — test pins it), constant-time compare with
length guard, dedupe on delivery ID, 502 → sender redelivers → idempotent reprocessing.
Files: `services/webhook-api/src/lib/hmac.ts`, `src/app.ts` (processEvent mapping),
`src/lib/store.ts`.

```bash
pnpm --filter @devpulse/webhook-api exec vitest run test/hmac.test.ts test/integration/webhook.test.ts
```

Break it deliberately: parse JSON first, re-stringify, verify that — every valid
delivery now 401s. (Then revert.)

### 4.10 Next.js — App Router, TanStack Query, BFF, single-flight refresh
*Concepts:* client components + React Query cache keys as the contract with realtime
(`apps/web/src/lib/query-keys.ts` — Phase 4 invalidation depends on these exact shapes);
**single-flight refresh** (`apps/web/src/lib/api.ts`: N concurrent 401s share ONE refresh
promise — without it, rotation looks like theft and logs everyone out; storm test pins it);
optimistic update with rollback (issue status select); **BFF pattern** in admin
(`apps/admin/src/lib/server/proxy.ts`: session per handler, `server-only` imports so the
token can't leak into the bundle, CSRF header + Origin on mutations); Recharts for `/stats`.

```bash
pnpm --filter @devpulse/web exec vitest run
pnpm --filter @devpulse/admin exec vitest run test/bff.test.ts
```

Break it: remove the shared `refreshInFlight` promise → api.test.ts storm test fails
(3 refreshes instead of 1). Remove `server-only` import → build warns/fails on client import.

### 4.11 Testing taxonomy (how this repo proves things)
| Layer | Where | Style |
|---|---|---|
| Pure unit | `retry.rs` tests, `test/jwt.test.ts`, `test/hmac.test.ts` | No DB/network; exact boundaries |
| Integration (real DB/Redis/Mailpit) | `test/integration/*`, `tests/worker.rs`, `tests/ws.rs` | Real Postgres via per-file reset; files run **serially** (shared test DB) |
| Component | `test/components.test.tsx`, `test/jobs-table.test.tsx` | jsdom + RTL; cleanup in setup |
| E2E (real browsers, prod builds) | `apps/*/tests/e2e` | Playwright multi-context; `PW_RECORD=1` records demo video |
| Smoke | `scripts/smoke.mjs` (`make smoke`) | All six services, kill-worker recovery, SIGTERM sweep, log secret scan |

Test-DB rules to know: `TEST_DATABASE_URL` → `devpulse_test`; PrismaClient in tests is
explicitly pinned to it (we shipped a bug where it silently used the dev DB — the fix is
in `test/helpers.ts`); TRUNCATE all tables + FLUSHDB between tests.

---

## 5. Guided exercises (break → observe → fix → revert each)

1. **Dual-write:** move the job INSERT in `lib/jobs.ts` *outside* the transaction → rollback test fails. Put it back.
2. **AuthZ:** change non-member 404 → 403 in `authz.ts` → issues matrix tests fail. Why is 404 correct here?
3. **Claim:** remove `SKIP LOCKED` → concurrent-claim test double-processes.
4. **Backoff:** off-by-one the exponent → unit test catches one extra/fewer retry.
5. **HMAC:** verify over re-serialized JSON → fixtures all 401.
6. **Single-flight:** delete the shared promise → 3 refreshes in the storm test.
7. **Slow consumer:** make hub broadcast `.await` sends → slow-consumer test hangs.
8. **BFF:** drop the session check in one route handler → BFF test catches the open proxy.
9. **Events:** publish *before* commit in an issue route → phantom-event risk (explain why the test can/can't catch it).
10. **Reaper:** make the reaper increment attempts → stale-recovery test fails (early dead-letter).

## 6. Interview questions (answer out loud, then check the cited file)

1. Why enqueue jobs in the same DB transaction? What's the remaining dual-write gap? → `lib/jobs.ts`, ARCHITECTURE decision 2.
2. How does SKIP LOCKED make multi-worker claiming safe? What breaks without it? → `claim.rs`.
3. Why attempts++ on claim — and what does that imply for crash recovery? → `retry.rs`/`reaper.rs`.
4. Walk the refresh-token rotation + theft detection. Why the 10s grace? → `auth/refresh.ts`.
5. Why can't a ws-ticket be used as an access token? → `auth/jwt.ts` (aud/typ).
6. Why verify webhooks over raw bytes, and why *before* inserting the event row? → `hmac.ts`, CONTRACTS §5.
7. GitHub redelivers on 502 — why is reprocessing safe? → dedupe + upsert key.
8. How does a missed Redis event heal? → resync + refetch (`redis_sub.rs`, `useProjectEvents.ts`).
9. What happens with a slow WebSocket consumer, and why close instead of drop? → `hub.rs`.
10. Why does the admin browser never see the internal token? → BFF (`proxy.ts`, `server-only`).
11. Why Postgres for the queue instead of Redis/Kafka? When would you switch? → ARCHITECTURE decision 1 (atomicity now, measured load later).
12. Why Rust for queue/ws — honestly? → "Node would work at this scale; learning goal + predictable idle-connection behaviour, unbenchmarked" (README says exactly this).
13. `notify_team` recipients: where do emails come from if job-queue can't read users? → snapshot in payload (`internal/routes.ts`).
14. What breaks first at 10× scale in this design? → polling load on `jobs`, single-instance ws rooms, in-memory rate limits/refresh single-flight per instance.
15. Where can duplicate emails still happen despite dedupe? → crash between SMTP accept and mark-succeeded (at-least-once window).

## 7. Command cheat sheet

```bash
make smoke                                   # full 6-service proof (~2-3 min)
make check                                   # JS 83 + Rust 30 tests, lint, typecheck
pnpm --filter @devpulse/core-api test        # needs: infra up + .env sourced
cargo test --manifest-path services/job-queue/Cargo.toml --test worker   # needs TEST_DATABASE_URL
cargo test --manifest-path services/ws-service/Cargo.toml --test ws      # needs Redis
pnpm --filter @devpulse/web run test:e2e     # journey + realtime (prod builds)
pnpm --filter @devpulse/admin run test:e2e   # admin BFF journey
PW_RECORD=1 pnpm --filter @devpulse/web exec playwright test tests/e2e/realtime.spec.ts  # re-record demo
docker compose exec -T postgres psql -U devpulse -d devpulse -c "SELECT type,status FROM jobs ORDER BY created_at DESC LIMIT 5"
```

*Demo logins (dev only): `demo@devpulse.local` / `devpulse-demo-pass` (seeded),
admin `admin` / `devpulse-admin-pass`. Diagrams: `docs/diagrams/*.html`.*
