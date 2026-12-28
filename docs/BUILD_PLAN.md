# Build Plan
Mark each box only when the acceptance criteria are demonstrably met (verification output shown, README section updated).
Estimates are solo-learner planning ranges, not commitments. Diagrams are created in their phase (archify), not batched at the end.

## Phase 0 — Foundation (1–2 days) ✅ done
- [x] pnpm workspace + folders; `docker compose up -d` works (Postgres/Redis/Mailpit with healthchecks, `${POSTGRES_PASSWORD:-…}` interpolation); `.env.example` enumerates every var in CONTRACTS §0; `.gitignore` covers `.env*` (except example)
- [x] DB bootstrap documented+scripted in ARCHITECTURE order (Prisma → sqlx jobs → webhook); `devpulse_test` test-DB strategy (per-suite truncation, `TEST_DATABASE_URL`) — `scripts/bootstrap-db.sh` verified creating `devpulse_test`
- [x] `GET /healthz` + `/readyz` stubs per backend service (CONTRACTS §0 semantics); fail-fast on missing required env var (named) — verified live against Postgres/Redis, boot failure names vars, SIGTERM drains
- [x] Version pinning: `.nvmrc`, `rust-toolchain.toml`, compose images pinned to minor
- [x] GitHub Actions: lint + typecheck + test for Node, `cargo test` for Rust, CI Postgres/Redis services; CI fails on a zero-test suite — every CI step also run locally green; first remote run on push
**Accept:** fresh clone → `cp .env.example .env && docker compose up -d` → all four backends answer `/healthz`; removing a required var fails that service's boot naming it; CI green with ≥1 real test per suite.
*Stop here you still have: a runnable, convention-clean monorepo skeleton.*

## Phase 1 — core-api (+ contract stubs other phases depend on) ✅ done
Entry gate: CONTRACTS §1/§3 decisions frozen (authz matrix, refresh model, pagination, producer matrix).
- [x] Prisma schema: User, Project (`githubRepoFullName` unique-nullable), ProjectMember, Issue (per-project `number` counter, partial-unique external key, nullable `reporterId`), Comment, RefreshToken (CONTRACTS §1)
- [x] **Schema-only `jobs` sqlx migration** from CONTRACTS §3 (incl. `completed_at`); `enqueueJob` raw-SQL insert inside the Prisma interactive `$transaction`; Prisma schema must NOT declare `jobs` (`services/job-queue/migrations/20261212000000_create_jobs.sql`, applied to dev + test DBs)
- [x] Auth (argon2id, JWT access + opaque hashed refresh w/ family + 10s reuse grace, logout, rate limits), `POST /auth/ws-ticket`, zod bounds, CONTRACTS error format+mapping, CORS allowlist + Origin checks
- [x] Project/member/issue/comment endpoints per authz matrix (non-member → 404), cursor pagination per CONTRACTS orders
- [x] Internal endpoints: membership lookup (`WS_INTERNAL_TOKEN`), GitHub issues-sync (`WEBHOOK_INTERNAL_TOKEN`, incl. `notify_team` enqueue in-tx); publish-after-commit Redis events (§2 payload matrix)
- [x] Seed (demo users/project/members); endpoint-table snapshot as the frozen contract (generated OpenAPI is Phase 7 stretch) — `test/endpoint-snapshot.test.ts`
- [x] Integration tests against real test Postgres: authz matrix negatives, refresh-reuse family revoke, 20 concurrent creates unique numbers, rollback ⇒ no job/no event, commit ⇒ one job + one event, Redis-down commit still succeeds (38 tests, serial files — shared test DB)
**Accept:** full flow via tests; committed assignment ⇒ exactly one queued `notify_user` row with correct `to` snapshot; rolled-back write ⇒ neither change nor job nor Redis event; endpoint snapshot in CI. Verified live: seeded login → assign ⇒ `notify_user queued to=mate@devpulse.local` in dev DB.
*Learning piece: JWT middleware + refresh rotation — skeleton/explain first per CLAUDE.md, breaking tests required.*
*Stop here you still have: a defensible REST API with transactional job enqueueing.*

## Phase 2 — web (non-realtime) ✅ done
- [x] Login/signup (single-flight refresh on 401, token in memory only), project list, issue list (filters), detail, comments, create/edit; loading/empty/error states
- [x] Members page (add by email, list, remove) + owner-only Project Settings (`githubRepoFullName` set/clear)
- [x] Frozen TanStack keys: `['projects']`, `['project',id]`, `['issues',projectId,filters]`, `['issue',id]`, `['comments',issueId]` (Phase 4 invalidation depends on these); no `dangerouslySetInnerHTML` on user/GitHub text
**Accept:** automated journey register → create project → add second user → issue CRUD/filter → comment → second user sees it, outsider doesn't; parallel 401s trigger exactly one refresh. Verified: Playwright journey (3 browser contexts vs production build) + unit/component tests (single-flight storm, states, XSS).
*Stop here you still have: a standalone CRUD portfolio piece (the MVP checkpoint).*

## Phase 3 — job-queue ✅ done
Entry gate: `jobs` rows already accumulating from Phase 1; constants pinned via env (CONTRACTS §3: base 1s/cap 60s/jitter≤500ms, visibility 120s, poll 500ms, 5 workers).
- [x] sqlx migrations continued (worker-ready); worker loop with SKIP LOCKED claim; graceful shutdown (stop claiming → drain ≤30s)
- [x] Retry/backoff per pinned formula; `dead` at `attempts>=max`; stale-job reaper (no attempt increment); unknown type → `dead`/`unsupported_type`
- [x] Handlers: `notify_user`, `notify_team` (SMTP → Mailpit; recipient snapshots only, no core-table reads); status API + `/stats` by `completed_at`
- [x] Diagram (archify `lifecycle`): job states incl. reaper + admin retry — `docs/diagrams/job-lifecycle.html` (showcase-validated; visual-check pass at 1440/1600/1920/2048)
**Accept:** assign ⇒ email in Mailpit; always-failing handler ends `dead` after max_attempts; kill worker mid-job ⇒ reaper recovers; N workers claim one job ⇒ processed once; `cargo test` passes the three required tests (concurrent claim, dead-letter, stale recovery). Verified live: queued Phase-1 job processed → mail in Mailpit; malformed job dead at 2 attempts → admin retry → dead again; SIGTERM drains (port freed).
*Learning pieces: claim query, retry/reaper — skeleton + failing tests first, owner fills in.*
*Stop here you still have: backend + async email, demoable without any frontend realtime.*

## Phase 4 — realtime ✅ done, in two halves
**4A ws-service:** JWT ticket verify before upgrade (close 4401, single-use `jti` in Redis), Origin check, per-subscribe membership (no cache, fail-closed 2s), room hub, Redis subscriber→broadcast, `resync` on Redis resubscribe, slow-client close, Ping-frame heartbeat, disconnect cleanup. *(Learning piece: hub shared-state design explained before code — RwLock hub + why-block in `src/hub.rs`, decision recorded in `services/ws-service/README.md`.)*
**4B web:** `useProjectEvents(projectId)` — fetch ws-ticket, connect, subscribe, invalidate frozen query keys on event/`resync`; reconnect backoff + refetch on every reconnect.
**Accept:** automated two-client test (same project receives, other-project/non-member don't, expired/replayed ticket → 4401, disconnect empties rooms) — Rust integration (5 tests) + Playwright realtime spec (2 contexts, no-reload updates both directions); 9.3s side-by-side demo video at `docs/demo/live-update.webm`, linked in README.
Diagram (archify `sequence`): live-update flow incl. 4401/FORBIDDEN/resync paths — `docs/diagrams/live-update-sequence.html` (showcase-validated, visual-check pass).

## Phase 5 — webhook-api ✅ done (signed-fixture gate; real-repo run is owner's checklist)
Entry gate: issues-sync live since Phase 1, repo-link UI since Phase 2; mapping table frozen in CONTRACTS §5.
- [x] Raw-body HMAC **tests first** (valid, tampered, wrong secret, missing/malformed header, different-length sig, re-serialized JSON must fail, oversized body, missing delivery id)
- [x] Verify-before-persist order, dedupe race-safe insert, synchronous processing, 502-on-core-failure, duplicate-by-status rules, `github_events` migrations, `/events` + reprocess (admin token), bot/unhandled → `processed/ignored:<why>`, unlinked → `failed/unlinked` + 200
- [x] Dev setup doc (smee.io/ngrok) in service README (`services/webhook-api/README.md`)
**Accept:** synthetic signed fixtures cover every mapping + duplicate + tamper (primary gate, in CI); real repo issue via smee appears in DevPulse + event log (manual demo checklist in service README — pending owner's GitHub repo; offline equivalent verified live: signed curl delivery → mirrored issue #4 + `notify_team` job → worker emailed both members in Mailpit, bad signature → 401 with no row).
Diagram (archify `sequence`): GitHub → verify → dedupe → sync → notify_team — `docs/diagrams/webhook-sequence.html` (showcase-validated, visual-check pass).

## Phase 6 — admin ✅ done
- [x] BFF route handlers exactly as CONTRACTS §6 (session per-handler, `no-store`, CSRF on retry/reprocess, login rate limit); browser bundle contains no internal token (tested: token only in upstream fetch headers server-side, response bodies asserted token-free)
- [x] Jobs table (filter status/type, `last_error`, retry dead), webhook event log (+reprocess), `/stats` throughput chart (Recharts), health cards via BFF `/healthz`+`/readyz`
**Accept:** unauthenticated BFF → 401; retrying a real dead job transitions it exactly once and a worker processes it; all views show real Phase 3–5 data. Verified: BFF unit tests (7) + Playwright admin journey (login → health cards → dead-job retry consumed by worker → unlinked event + reprocess) against production builds of all six services.

## Phase 7 — Polish & hardening ✅ done
- [x] Cross-service smoke (`make smoke`): clean bootstrap → seed → login → assign → Mailpit email → job `succeeded` in admin → WS second tab → signed webhook fixture → kill worker mid-job → reaper recovers → SIGTERM all services cleanly (`scripts/smoke.mjs`, throwaway `devpulse_smoke` DB)
- [x] Graceful-shutdown + no-secrets-in-logs sweep across services (asserted inside smoke against every service's captured logs, incl. issued tokens); README verified verbatim: pitch, demo video (`docs/demo/live-update.webm`), archify architecture diagram (`docs/diagrams/system-architecture.html`, showcase-validated + visual-check pass), service table, honest trade-offs + known limitations + claims-we-do-not-make, per-service "why this tech"
- [x] Deferred list restated in README (presence, digest, send_email producer, RS256, outbox, membership cache, project/member events, bidirectional sync) — each with its trigger to revisit
**Accept:** smoke passes from a clean database with no manual steps (2 consecutive PASS runs; exits 0 for every service on SIGTERM); every README command executed as written — which caught and fixed an unquoted `$argon2id$…` hash in `.env.example` breaking shell `source .env` under `set -u` (now single-quoted).
