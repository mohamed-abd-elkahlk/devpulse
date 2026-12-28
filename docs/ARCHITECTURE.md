# Architecture

## Services & ports
| Service | Port | Owns | Talks to |
|---|---|---|---|
| core-api (Node) | 4000 | users, projects, members, issues, comments, refresh tokens (Prisma schema) | Postgres, Redis (publish) |
| job-queue (Rust) | 4100 | `jobs` table (sqlx migrations) | Postgres, SMTP |
| ws-service (Rust) | 4200 | nothing persistent; in-memory rooms, ticket `jti` single-use set in Redis | Redis (subscribe), core-api (membership check, `WS_INTERNAL_TOKEN`) |
| webhook-api (Node) | 4300 | `github_events` table (own SQL migrations) | core-api `/internal` issues-sync (`WEBHOOK_INTERNAL_TOKEN`), Postgres |
| alloy (Grafana) | — (internal) | tails `logs/*.log` spool files, parses JSON fields | Loki `:3100` (push) |
| loki (Grafana) | 3100 | log storage: `service` label only; request_id/level as structured metadata | filesystem chunks + TSDB (volume) |
| grafana | 3031 | query UI + provisioned DevPulse Logs dashboard | Loki (`http://loki:3100`) |
| web (Next.js) | 3000 | UI | core-api, ws-service (60s single-use ticket, never the access JWT in a URL) |
| admin (Next.js) | 3001 | UI + **BFF route handlers** | browser → BFF (server) → job-queue status API + webhook `/events` (`ADMIN_INTERNAL_TOKEN`, server-side only) |

Full env-var list: `.env.example`. Ports/internal-token scoping: CONTRACTS §0.

## Data flow
```
web ──REST──▶ core-api ──(same DB tx) INSERT jobs──▶ Postgres ◀── job-queue workers (SKIP LOCKED)
                  │
                  └─(after commit) PUBLISH devpulse.events ──▶ Redis ──▶ ws-service ──WS──▶ web
GitHub ─HMAC webhook─▶ webhook-api ──/internal──▶ core-api ──(same tx) INSERT notify_team──▶ jobs
admin browser ──▶ admin BFF (server, session+CSRF) ──▶ job-queue GET /jobs,/stats · webhook-api GET /events
```
(Mark the core-api→`jobs` edge dashed-red in the README diagram: it is the one declared
cross-service schema coupling. See decision 1.)

## Migration ownership (one shared dev DB — logical ownership only)

| Tables | Owner | Tool | Runner |
|---|---|---|---|
| core tables + `refresh_tokens` | core-api | Prisma | `prisma migrate deploy` |
| `jobs` | job-queue | sqlx migrations | `sqlx migrate run` |
| `github_events` | webhook-api | plain numbered SQL in `db/migrations/` | its own boot script |

Fresh-DB bootstrap order: `docker compose up -d` → Prisma migrate → sqlx migrate → webhook migrate → seed.
No service ever migrates another service's tables. Shared DB credentials per-service in dev would
be real isolation; here ownership is by convention + this table (stated limitation).

## Key decisions (and the honest reasoning)
1. **Jobs are enqueued inside the same DB transaction as the business write.** Because the queue is Postgres-backed,
   core-api inserts into `jobs` in the same transaction as the issue change. This avoids the dual-write problem
   (issue saved but job lost, or vice versa). Table ownership: job-queue owns the schema; core-api only INSERTs
   via raw SQL against the documented columns in CONTRACTS.md. The price is schema coupling — declared, frozen
   by CONTRACTS, and the only DB-per-service exception. The `jobs` migration is authored in Phase 1 (schema
   only) so this works from the first core-api commit; the worker arrives in Phase 3.
2. **Real-time events are best-effort.** Redis pub/sub is fire-and-forget. If a client misses an event, it refetches
   on reconnect. Do not build exactly-once delivery. Say this in the README — it is a defensible trade-off.
   Known gap, stated: the publish-after-commit step itself can be lost (crash between commit and PUBLISH;
   core down while ws↔Redis healthy). ws-service broadcasts `resync` after any Redis (re)subscribe so
   clients refetch; an outbox table is the documented upgrade path, not built in v1.
3. **WS auth is mandatory and short-lived.** Browsers can't set WS headers, so instead of putting the
   15-min access JWT in the URL, core-api issues a 60s single-use `ws-ticket` (aud `ws-service`);
   ws-service consumes its `jti` in Redis. Per-room authorization via project membership, checked
   against core-api on every subscribe in v1 (no cache — subscribe is infrequent), fail-closed on timeout.
4. **Service-to-service auth is split by caller.** Three scoped tokens (`WS_`, `WEBHOOK_`, `ADMIN_
   INTERNAL_TOKEN`), constant-time compared, each checked only by its target routes. The admin
   BFF is the only holder of the admin token and the only bridge from browser to internal APIs;
   the token never reaches the browser. One shared token would let the least-trusted caller
   (the BFF) forge GitHub mirrors — splitting removes that blast radius for ~zero cost.
5. **Why Rust for queue/WS** — be honest: at portfolio scale Node would work. Real reasons to cite: predictable
   memory/latency with many idle connections, no GC pauses, and a deliberate learning goal. Don't invent benchmarks.
6. **Webhook loop prevention**: issues mirrored from GitHub carry `externalSource='github'` + `externalId`;
   changes originating from the webhook must not be pushed back to GitHub. In v1 there is no outbound
   GitHub sync at all (prevention-by-scope) plus a bot-sender filter (`GITHUB_BOT_LOGIN`).
7. **Handlers never read other services' tables.** Notifications carry email/title/recipient snapshots
   taken in the producer's transaction (CONTRACTS §3 producer matrix). This is what makes
   `notify_team` implementable without a users lookup in the Rust worker — and why
   `generate_daily_digest` (which fundamentally needs a scheduler + fan-out over users) is deferred.
8. **Deferred, explicitly:** presence, daily-digest scheduler, `send_email` producer, membership
   caching, project/member domain events, RS256 JWT signing, per-repo webhook secrets,
   bidirectional GitHub sync. Each needs a named owner/design before
   it re-enters a contract. (Issue attachments/object storage are built:
   MinIO dev / S3 prod behind core-api streaming — ROADMAP Step 6.)
