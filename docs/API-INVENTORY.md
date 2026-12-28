# DevPulse — Complete API / Hook / Event Inventory

Every externally reachable route, internal endpoint, event, job type, and hook in the
system, with its code location. Generated from the source (route registrations), not
from memory — paths at `services/core-api/src/...` are relative to that package unless
noted. Contract text lives in `docs/CONTRACTS.md`; this file is the **map**.

Legend: **Auth** = `public` (no credentials) · `JWT` (Bearer access token) ·
`owner` (JWT + project owner role) · `WS_TOK`/`WH_TOK`/`ADM_TOK` (scoped internal tokens).

---

## 1. core-api REST (port 4000) — `services/core-api/src/`

### Health (public)
| Method & path | Location |
|---|---|
| `GET /healthz` | `app.ts` (`buildApp`) |
| `GET /readyz` | `app.ts` (`buildApp`) — checks Postgres + Redis |

### Auth — `modules/auth/routes.ts`
| Method & path | Auth | Location |
|---|---|---|
| `POST /api/v1/auth/register` (+ optional `inviteToken`) | public | `modules/auth/routes.ts:68` |
| `POST /api/v1/auth/login` | public | `modules/auth/routes.ts:96` |
| `POST /api/v1/auth/refresh` | refresh cookie + same-origin | `modules/auth/routes.ts:112` |
| `POST /api/v1/auth/logout` | refresh cookie + same-origin | `modules/auth/routes.ts:128` |
| `POST /api/v1/auth/ws-ticket` | JWT | `modules/auth/routes.ts:137` |
| `POST /api/v1/invitations/accept` | JWT | `modules/auth/routes.ts:146` |
| `GET /api/v1/me` | JWT | `modules/auth/routes.ts:165` |
| `PATCH /api/v1/me/profile` (`name/title/timezone/status`) | JWT (self) | `modules/auth/routes.ts` (`profileSchema`) |

### Projects & members — `modules/projects/routes.ts` (all JWT via `base` preHandler :60)
| Method & path | Auth | Location |
|---|---|---|
| `POST /api/v1/projects` | JWT | `:62` |
| `GET /api/v1/projects` (mine only, cursor) | JWT | `:81` |
| `GET /api/v1/projects/:id` | member (404 if not) | `:102` |
| `PATCH /api/v1/projects/:id` | `project.update` (maintainer+) | `:143` |
| `DELETE /api/v1/projects/:id` | owner | `:130` |
| `GET /api/v1/projects/:id/activity` (audit log, cursor DESC) | member | `:125` |
| `GET /api/v1/projects/:id/members` | member | `:138` |
| `POST /api/v1/projects/:id/members` (existing user by email) | `members.manage` + grant hierarchy | `routes.ts` (projects) |
| `POST /api/v1/projects/:id/invitations` (invite new/existing) | `invitations.manage` + grant hierarchy | `routes.ts` (projects) |
| `POST /api/v1/projects/:id/github/test-event` | `project.update` | `routes.ts` (projects) |
| `GET /api/v1/projects/:id/invitations` (pending list) | `invitations.manage` | `routes.ts` (projects) |
| `DELETE /api/v1/projects/:id/invitations/:invitationId` | `invitations.manage` | `routes.ts` (projects) |
| `PATCH /api/v1/projects/:id/members/:userId` (role change; last-owner 409) | `members.manage` + hierarchy | `:453` |
| `DELETE /api/v1/projects/:id/members/:userId` | `members.manage`; owners 409 | `:491` |

### Issues & comments — `modules/issues/routes.ts` (JWT via `base` :53)
| Method & path | Auth | Location |
|---|---|---|
| `GET /api/v1/projects/:id/issues` (filters status/assigneeId/q, cursor) | member | `:56` |
| `POST /api/v1/projects/:id/issues` | member | `:104` |
| `GET /api/v1/issues/:id` | member of parent project | `:156` |
| `PATCH /api/v1/issues/:id` | member | `:162` |
| `DELETE /api/v1/issues/:id` | reporter / assignee / owner | `:226` |
| `GET /api/v1/issues/:id/comments` (cursor) | member | `:241` |
| `POST /api/v1/issues/:id/comments` | member | `:268` |
| `DELETE /api/v1/issues/:id/comments/:commentId` | author / owner | `:310` |
| `POST /api/v1/projects/:id/issues/:issueId/attachments` (multipart upload) | `comments.create` | `modules/attachments/routes.ts` |
| `GET /api/v1/projects/:id/issues/:issueId/attachments` (metadata list) | `issues.read` | `modules/attachments/routes.ts` |
| `GET /api/v1/attachments/:attachmentId/download` (streamed bytes) | `issues.read` | `modules/attachments/routes.ts` |
| `DELETE /api/v1/attachments/:attachmentId` | uploader / maintainer / owner | `modules/attachments/routes.ts` |
| `GET /api/v1/issues/:id/watchers` | member | `modules/issues/routes.ts` (watch endpoints) |
| `POST /api/v1/issues/:id/watch` / `DELETE /api/v1/issues/:id/watch` | member (self) | `modules/issues/routes.ts` |
| `GET /api/v1/notifications` (cursor, `unreadOnly`) | JWT (own) | `modules/notifications/routes.ts` |
| `GET /api/v1/notifications/unread-count` | JWT (own) | `modules/notifications/routes.ts` |
| `POST /api/v1/notifications/:id/read` | JWT (own; others 404) | `modules/notifications/routes.ts` |
| `POST /api/v1/notifications/read-all` | JWT (own) | `modules/notifications/routes.ts` |

### Internal (not under /api/v1) — `modules/internal/routes.ts`
| Method & path | Auth | Location |
|---|---|---|
| `GET /internal/v1/projects/:projectId/members/:userId` → `{role}`/404 | `WS_TOK` | `:47` |
| `POST /internal/v1/github/issues-sync` (upsert + notify_team job) | `WH_TOK` | `:62` |

---

## 2. webhook-api (port 4300) — `services/webhook-api/src/`

| Method & path | Auth | Location |
|---|---|---|
| `GET /healthz`, `GET /readyz` | public | `app.ts` (`buildApp`) |
| `POST /webhooks/github` (raw-body HMAC → dedupe insert → sync) | HMAC signature | route in `app.ts`; logic `processEvent` `app.ts:162` |
| `GET /events?limit=&cursor=` | `ADM_TOK` (`requireAdmin` preHandler) | `app.ts:301` |
| `POST /events/:id/reprocess` | `ADM_TOK` | `app.ts:317` |

Ingress mapping (`processEvent`, `app.ts:162`): `issues` opened/reopened→open,
closed→done, edited→update (sync via core internal); `deleted`/PR/comments/bot →
`processed` + `ignored:<why>`; unlinked repo → `failed/unlinked` + still 200;
core failure → `failed` + **502** (GitHub redelivers).

---

## 3. job-queue status API (port 4100) — `services/job-queue/src/`

| Method & path | Auth | Location |
|---|---|---|
| `GET /healthz`, `GET /readyz` | public | `app.rs:11-12` |
| `GET /jobs?status=&type=&limit=&cursor=` | `ADM_TOK` (Axum middleware) | `api/mod.rs:51` → `api/jobs.rs` `list_jobs` |
| `GET /jobs/{id}` | `ADM_TOK` | `api/mod.rs:52` → `api/jobs.rs` `get_job` |
| `POST /jobs/{id}/retry` (dead→queued) | `ADM_TOK` | `api/mod.rs:53` → `api/jobs.rs` `retry_job` |
| `GET /stats` (counts + per-minute buckets) | `ADM_TOK` | `api/mod.rs:54` → `api/stats.rs` `get_stats` |

Auth middleware: `require_admin` constant-time check, `api/mod.rs:55` (`.layer(...)`).

---

## 4. ws-service (port 4200) — `services/ws-service/src/`

| Surface | Location |
|---|---|
| `GET /healthz`, `GET /readyz` | `app.rs:11-12` |
| `GET /ws?ticket=<ws-ticket>` (upgrade; Origin + rate-limit + ticket checks before upgrade) | `connection.rs:81` (`ws_handler`) |

**Client → server messages** (`connection.rs` read loop): `subscribe {projectId}` (:239),
`unsubscribe {projectId}` (:292). **Server → client:** `subscribed` (:270),
`event {event}` (fan-out in `redis_sub.rs`), `resync` (after Redis resubscribe, `hub.rs`
`broadcast_resync`), `error {code,message}` with codes `FORBIDDEN` (:278),
`INTERNAL` (:286), `VALIDATION_ERROR` (:232/:245/:301/:311), `RATE_LIMITED` (subscribe limit).
**Close codes:** `4401` invalid/expired/replayed ticket (`CLOSE_UNAUTHORIZED`, :22),
`1001` slow-consumer/shutdown, `1009` oversized message (>1MB). Heartbeat: WS **Ping
control frames** every 30s, close if no Pong within 60s (`connection.rs` writer task).
Ticket: verify + single-use `jti` in Redis — `ticket.rs`. Membership per subscribe,
fail-closed — `membership.rs`.

---

## 5. Admin BFF (browser-facing, port 3001) — `apps/admin/src/app/api/admin/`

Every handler runs `requireSession` (`src/lib/server/proxy.ts`); mutations also run
`requireCsrf`. Upstream calls carry `ADM_TOK` server-side only (`proxyJson`).

| Method & path | Upstream | Location |
|---|---|---|
| `POST /api/admin/login` (rate-limited, sets session cookie) | — (argon2 verify) | `login/route.ts:23` |
| `POST /api/admin/logout` | — | `logout/route.ts:6` |
| `GET /api/admin/session` | — | `session/route.ts:6` |
| `GET /api/admin/jobs` (+query passthrough) | job-queue `GET /jobs` | `jobs/route.ts:6` |
| `GET /api/admin/jobs/[id]` | job-queue `GET /jobs/:id` | `jobs/[id]/route.ts:6` |
| `POST /api/admin/jobs/[id]/retry` (CSRF) | job-queue retry | `jobs/[id]/retry/route.ts:6` |
| `GET /api/admin/stats` | job-queue `GET /stats` | `stats/route.ts:6` |
| `GET /api/admin/events` | webhook-api `GET /events` | `events/route.ts:6` |
| `POST /api/admin/events/[id]/reprocess` (CSRF) | webhook-api reprocess | `events/[id]/reprocess/route.ts:6` |
| `GET /api/admin/health` (fans out to 3×`/healthz`+`/readyz`) | core/jobs/webhook health | `health/route.ts:22` |

---

## 6. Domain events (Redis pub/sub)

Channel **`devpulse.events`** (`services/core-api/src/events/publisher.ts`, `EVENTS_CHANNEL`).
Envelope `{id, version:1, type, projectId, actorId, occurredAt, payload}` (`makeEvent`).

| Event type | Published from | Consumer |
|---|---|---|
| `issue.created` | `modules/issues/routes.ts:150`; internal sync `modules/internal/routes.ts:149` | ws-service `redis_sub.rs` → room fan-out |
| `issue.updated` (payload.changes field→[old,new]) | `modules/issues/routes.ts:218`; sync `:149` | same |
| `issue.deleted` | `modules/issues/routes.ts:235` | same |
| `comment.created` (+commentId) | `modules/issues/routes.ts:300` | same |

Published **after commit**, best-effort (`publishBestEffort`, publisher.ts) — clients
refetch on event/`resync`; refetch is the correctness mechanism, not the stream.

---

## 7. Background jobs (Postgres `jobs` table)

Claimed by Rust workers (`worker/claim.rs`, SKIP LOCKED), retried with backoff
(`worker/retry.rs`), recovered by reaper (`worker/reaper.rs`), dispatched in
`worker/mod.rs:34-36`.

| Job type | Producer (trigger) | Enqueue fn | Handler |
|---|---|---|---|
| `notify_user` (`assigned`/`commented`/`status_changed`) | core-api issue create/assign/status/comment tx (`lib/jobs.ts:29`) | `enqueueNotifyUser` | `handlers/notify_user.rs:45` |
| `notify_team` | core-api GitHub sync tx | `enqueueNotifyTeam` (`lib/jobs.ts:55`) | `handlers/notify_team.rs:27` |
| `send_email` | core-api project invitations | `enqueueSendEmail` (`lib/jobs.ts:77`) | `handlers/send_email.rs:14` |

Unknown types → immediate `dead` (`unsupported_type`, `worker/mod.rs`). Terminal jobs
are retention-swept hourly (`worker/reaper.rs` `cleanup_old_jobs`, `JOB_RETENTION_DAYS`).

---

## 8. Hooks & middleware

### Fastify (core-api + webhook-api)
| Hook | Location |
|---|---|
| `authenticate` preHandler (Bearer JWT → `req.userId`) | core `plugins/authenticate.ts`; applied via `base` in projects (`routes.ts:60`) + issues (`routes.ts:53`), direct on ws-ticket/accept/me |
| Permission matrix (`ROLE_PERMISSIONS`, `requirePermission`/`hasPermission`, grant hierarchy + last-owner guard) | core `lib/authz.ts` |
| `requireToken(expected)` preHandlers (constant-time internal tokens) | core `modules/internal/routes.ts:48` (WS), `:63` (webhook) |
| `requireAdmin` preHandler (ADM_TOK) | webhook `app.ts:301`, `:317` |
| `onRoute` hook (route-snapshot collection, opt-in) | core `app.ts:41` |
| Structured logger (`createLogger`: LOG_LEVEL filter + secret redaction) | core `lib/logger.ts`; used in `app.ts`/`server.ts`/`events/publisher.ts` |
| `setErrorHandler` / `setNotFoundHandler` (contract envelope) | core `app.ts:48/:58`; webhook `app.ts:99/:122` |
| Raw-body `addContentTypeParser` (buffer, 1MB, route-scoped) | webhook `app.ts:244` |
| Multipart parser (1 file, `fileSize` = `MAX_ATTACHMENT_BYTES`) | core `app.ts` (`@fastify/multipart` registration); consumed in `modules/attachments/routes.ts` |
| Security-headers `onSend` hook (nosniff/DENY/no-referrer; no-store on `/api/*`) | core `app.ts`, webhook `app.ts` |
| CORS (allowlist+credentials) & cookie plugins | core `app.ts` (registered in `buildApp`) |
| Graceful shutdown (`SIGTERM`/`SIGINT` drain) | `src/server.ts` in both services |

### Axum (Rust)
| Middleware/loops | Location |
|---|---|
| `require_admin` token middleware (job-queue API) | `api/mod.rs:55` |
| Graceful shutdown watch → stop claiming, drain ≤30s | job-queue `main.rs` + `worker/mod.rs` |
| Graceful shutdown watch → close sockets/subscriber | ws-service `main.rs` + `redis_sub.rs` |

### Database
| Hook                                                                                                                                | Location                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `jobs_touch_updated_at` BEFORE UPDATE trigger                                                                                       | `services/job-queue/migrations/20261212000000_create_jobs.sql:29-39`                                                                          |
| Storage layer (`src/storage/`: `Db` type, `findProjectRole`, `recordActivity`/`listActivity`, `ObjectStorage` S3/MinIO + in-memory) | core `storage/db.ts`, `storage/members.ts`, `storage/activity.ts`, `storage/objectStorage.ts` (adopted incrementally: authz + activity first) |

---

## 9. Frontend hooks (React)

| Hook | Location | Purpose |
|---|---|---|
| `useAuth()` | web `src/lib/auth.tsx:67` | session state (login/register/logout) |
| `useProjectEvents(projectId)` | web `src/lib/useProjectEvents.ts:18` | WS ticket→subscribe→invalidate/refetch; reconnect w/ fresh ticket (`src/lib/ws.ts` `ProjectEventsConnection`) |
| `useQuery` / `useInfiniteQuery` / `useMutation` | all pages under `apps/web/src/app/**` | server state; keys frozen in `src/lib/query-keys.ts` (`['projects']`, `['project',id]`, `['issues',projectId,filters]`, `['issue',id]`, `['comments',issueId]`, `['members',…]`) |
| Admin polling queries (5s jobs/events; 10s health/stats) | admin `src/app/**` via `src/lib/admin-api.ts` | BFF polling, no extra realtime infra |

Single-flight refresh (the hook-like mechanism inside `apiRequest`) lives in
`apps/web/src/lib/api.ts` (`refreshSession` shared promise) — see `test/api.test.ts`.

---

## 10. Background loops & timers

| Loop | Cadence | Location |
|---|---|---|
| Job-queue worker poll/claim | 500 ms (5 workers) | `worker/mod.rs`, config `JOB_POLL_INTERVAL_MS` |
| Stale-job reaper | every 5 s loop (visibility 120 s) | `worker/reaper.rs`, `worker/mod.rs` |
| Job retention cleanup | hourly | `worker/reaper.rs` `cleanup_old_jobs` (`JOB_RETENTION_DAYS`) |
| Redis resubscribe + `resync` broadcast | backoff 250 ms → 5 s | `ws-service/src/redis_sub.rs` |
| WS heartbeat Ping frames | 30 s (60 s pong timeout) | `ws-service/src/connection.rs` |
| Admin BFF polling | 5 s / 10 s | admin pages (`refetchInterval`) |
| Alloy file discovery scan | 10 s | `infra/alloy/config.alloy` (`local.file_match` sync_period) |
| Loki compactor retention | continuous (30 d retention) | `infra/loki/loki-config.yaml` |
| WebSocket client reconnect | exp. backoff 250 ms → 5 s + jitter | web `src/lib/ws.ts` `backoffMs` |

---

## 11. Observability — Alloy → Loki → Grafana (compose profile `observability`)

| Component | Endpoint | Location |
|---|---|---|
| Alloy (tail spool files, parse fields, push) | internal `http://loki:3100/loki/api/v1/push` | `infra/alloy/config.alloy` |
| Loki (store + LogQL query) | `http://localhost:${LOKI_PORT:-3100}` (`/ready`, `/loki/api/v1/query_range`) | `infra/loki/loki-config.yaml` |
| Grafana (UI + provisioned dashboard) | `http://localhost:${GRAFANA_PORT:-3031}` | `infra/grafana/provisioning/`, `infra/grafana/dashboards/` |

Ingress is files by design in dev (CONTRACTS §7): `scripts/dev.mjs` tees stdout/stderr to
`logs/<service>.log` (rotated `<service>-<epoch>.log`); Alloy's `local.file_match` discovers
them, `discovery.relabel` derives the `service` label from the filename, and `loki.process`
parses `level`/`event`/`request_id` into structured metadata (never labels). No admin BFF
route: Grafana is an ops tool outside the browser apps.

---

## 12. Entry points / scripts

| Entry | Location |
|---|---|
| `make dev` / `pnpm dev` (all seven services; logs tee'd to `logs/`) | `scripts/dev.mjs`, `Makefile` |
| `./scripts/minio-init.sh` (MinIO + attachments/logs buckets) | `scripts/minio-init.sh` |
| `make smoke` (full-system proof) | `scripts/smoke.mjs` |
| `make check` / `make bootstrap` | `Makefile`, `scripts/bootstrap-db.sh` |
| `./scripts/check-env.sh` (secret audit) | `scripts/check-env.sh` |
| `./scripts/github-test-delivery.sh` (signed synthetic delivery) | `scripts/github-test-delivery.sh` |
| CI jobs (`node`, `rust`, `infra`) | `.github/workflows/ci.yml` |

*Line numbers drift as code changes — trust the file + handler names; re-grep
`app.(get|post|patch|delete)(` / `.route(` to refresh this map.*
