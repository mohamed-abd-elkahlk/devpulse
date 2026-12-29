# Deploying DevPulse

Production-shaped single-host deployment: Docker Compose with Caddy in front.
Dev (`make dev`) and prod differ only in packaging — same services, same env
contract (`docs/CONTRACTS.md`), config via environment variables throughout.

## Quick start

```bash
cp .env.example .env
# fill every secret with a distinct random value: openssl rand -hex 32
# set SITE_DOMAIN / ADMIN_DOMAIN to real hostnames (DNS A/AAAA → this host)

make deploy        # docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
make deploy-down   # stop (volumes/data preserved)
```

Caddy terminates TLS (automatic Let's Encrypt for real domains), routes
`/api/*` → core-api, `/webhooks/*` → webhook-api, `/ws*` → ws-service,
everything else → web, and `ADMIN_DOMAIN` → admin. `/internal/*` is blocked
at the edge. Backends publish no host ports in prod.

Optional profiles (same compose files):
`--profile observability` (Alloy/Loki/Grafana), `--profile forge` (Forgejo),
`--profile storage` (MinIO for attachments).

## Environment variables

Fail-fast: each service lists its required variables at boot and names every
missing one. With `NODE_ENV=production` the Node/Rust services also refuse
placeholder or short (<16 chars) secrets and `http://` web origins, so the
`.env.example` defaults can never silently ship.

| Variable | Used by | Notes |
|---|---|---|
| `NODE_ENV=production` | all | enables the production guards above |
| `POSTGRES_PASSWORD` | postgres, core, webhook, job-queue | required (compose `:?` guard); also used to build `DATABASE_URL` |
| `DATABASE_URL` | core, webhook, job-queue | in compose this is constructed for you; on bare metal set it directly |
| `REDIS_URL` | core, ws-service | |
| `JWT_SECRET` | core, ws-service | the one shared HS256 secret (documented limitation) |
| `WS_INTERNAL_TOKEN` | core, ws-service | |
| `WEBHOOK_INTERNAL_TOKEN` | core, webhook-api | |
| `ADMIN_INTERNAL_TOKEN` | core, webhook-api, job-queue, admin | |
| `ADMIN_SESSION_SECRET` | admin | BFF session signing |
| `GITHUB_WEBHOOK_SECRET` | webhook-api (core: test-event button only) | |
| `FORGE_WEBHOOK_SECRET` | webhook-api | optional; falls back to `GITHUB_WEBHOOK_SECRET` |
| `SITE_DOMAIN`, `ADMIN_DOMAIN` | caddy, web build args, core/ws origins | bare hostnames, e.g. `app.example.com` |
| `WEB_ORIGIN` | core, ws-service | `https://<SITE_DOMAIN>` (Origin checks) |
| `CORE_PUBLIC_URL` | core | OAuth redirect base (`https://<SITE_DOMAIN>`) |
| `GITHUB_OAUTH_CLIENT_ID/SECRET`, `GOOGLE_OAUTH_CLIENT_ID/SECRET` | core | optional; unset disables that provider (fail-closed) |
| `STORAGE_*` | core | optional; unset disables attachments (endpoints 500, rest unaffected). Set `STORAGE_ENDPOINT=http://minio:9000` + `--profile storage` for local MinIO |
| `SMTP_HOST/PORT/FROM` | job-queue | mail delivery; dev default points at Mailpit |
| `READYZ_CHECKS` | core, webhook, ws, job-queue | comma list of dependency checks gating `/readyz` (`postgres,redis` subset per service, or `none`). Default: all. Invalid values fail at boot |
| `REPLICATION_PASSWORD` | postgres, postgres-replica | streaming-replication role password (required when `--profile replication` is used; compose always wires it into the primary) |
| `MIGRATE_DATABASE_URL` | core-api | direct-to-Postgres URL for boot migrations (bypasses PgBouncer); compose sets it automatically |
| `CORE_REPLICAS`, `WEBHOOK_REPLICAS`, `WS_REPLICAS`, `JOBQUEUE_REPLICAS`, `WEB_REPLICAS`, `ADMIN_REPLICAS` | compose | per-service replica counts (default 1) — see "Scaling & replication" |
| `LOG_LEVEL` | all | `debug|info|warn|error` |
| `GRAFANA_ADMIN_PASSWORD`, `LOKI_PORT`, `GRAFANA_PORT` | observability profile | Grafana dev default is `admin` — change it |
| `HOST`, `*_PORT` (`CORE_API_PORT`, `WEBHOOK_PORT`, `WS_PORT`, `JOBQUEUE_PORT`, `PORT`) | each service | listen address/port; compose sets `0.0.0.0` + fixed ports |

## Scaling & replication

App services are stateless (JWT auth, Redis-backed rate limits/presence), so
scale them by replica count — each is an env var in the prod compose:

```bash
CORE_REPLICAS=3 WEBHOOK_REPLICAS=2 JOBQUEUE_REPLICAS=3 \
WEB_REPLICAS=2 WS_REPLICAS=2 ADMIN_REPLICAS=1 make deploy
# or ad-hoc: docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --scale core-api=3
```

- **core-api / webhook-api / job-queue / web / admin scale freely.** Safe by
  design: schedulers are slot-idempotent (recurring), webhook delivery rows are
  claimed atomically, job claiming uses `FOR UPDATE SKIP LOCKED`, and email
  sends dedupe on `dedupe_key`. Caddy resolves each service name via Docker
  DNS and load-balances across replica IPs (re-resolves periodically).
- **ws-service caveats at >1 replica:** domain-event fan-out still works (every
  replica subscribes to Redis and broadcasts locally), but typing/viewing relays
  and presence first/last-connection tracking are per-process by design — those
  hints may miss/flap across replicas. Fine for best-effort hints; the Postgres
  truth is unaffected.
- **Connection pooling (PgBouncer, in prod compose):** every replica opens its
  own Prisma/sqlx pools, so app traffic goes through PgBouncer in transaction
  mode (bounded server pool on Postgres, prepared statements tracked).
  Migrations always bypass it via `MIGRATE_DATABASE_URL` (advisory locks are
  session-level and break under transaction pooling); webhook boot migrations
  are plain DDL and pool-safe. PgBouncer client auth is `trust` — acceptable
  only because its ports are unpublished inside the compose network.
- **Read replica / HA standby (`--profile replication`):** `postgres-replica`
  streams from the primary via `pg_basebackup` (slot `replica1`, WAL streaming;
  primary runs with `wal_level=replica`). Promotion is manual:
  `docker compose exec postgres-replica pg_ctl promote` (as the `postgres` OS
  user via `docker exec -u postgres`), then repoint app `DATABASE_URL`s (and
  `REPLICATION_PASSWORD` rotation). **Reads still hit the primary** — there is
  no read/write splitting in code yet (Prisma replica datasources are the
  follow-up when read load measurably hurts; the standby today buys failover
  time, not read throughput). Test the replica path after boot:
  `SELECT * FROM pg_stat_replication;` on the primary should show it streaming.

## Boot order & migrations

Postgres/Redis → `migrate-jobs` (one-shot `psql` applying job-queue's
schema-owned SQL, runs once to completion) → core-api (runs
`prisma migrate deploy` before boot, fails closed on migration error) →
webhook-api (applies its own SQL migrations at boot) → ws-service,
job-queue, web, admin → Caddy. Healthchecks gate `depends_on`:
`/healthz` is liveness (no dependencies), `/readyz` is dependency readiness
per `READYZ_CHECKS`.

## Images

One Dockerfile per service (`services/*/Dockerfile`, `apps/*/Dockerfile`),
built from the repo root; multi-stage, non-root users, healthchecks,
digest-pinned official bases (`node:26-bookworm-slim`, Rust
`1.101.0-bookworm` matching `rust-toolchain.toml`, `debian:bookworm-slim`
runtime). Dependency manifests are copied and installed/cached (pnpm store
+ cargo registry/target BuildKit mounts) before source is copied.
Node runtimes are pruned with `pnpm deploy --prod` (no dev tools; `tsx` and
the Prisma CLI remain runtime deps because `@devpulse/shared-types` is
consumed as TS source — follow-up: compile shared-types and drop `tsx`).
Releases are tagged uniquely (`IMAGE_TAG` = git sha in CI, semver on git
tags — never `latest`); CI (`.github/workflows/ci.yml` `docker` job) builds
every image with GHA layer caching, Trivy-scans it (fails on fixable
HIGH/CRITICAL), and pushes to GHCR on tags. A weekly scheduled run rebuilds
and re-scans; **Renovate** (`renovate.json`) proposes digest/version bumps
for Dockerfiles, compose, npm and Cargo automatically.

Hardening in `docker-compose.prod.yml`: `cap_drop: [ALL]` +
`no-new-privileges` on app services, per-service CPU/memory limits,
`json-file` log rotation (10m × 5), `restart: unless-stopped`, and no
published Postgres/Redis ports (internal network only). Secrets are never
baked into images: runtime env comes from `.env`/orchestrator storage
(compose `env_file` locally); the only build args are the public
`NEXT_PUBLIC_*` URLs. When integrating a secret manager, inject the same
variable names at runtime — no code changes needed.

### Restore drill (do this before you need it)

```bash
# backup
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U devpulse devpulse > backup-$(date +%F).sql
# restore into a scratch database and verify row counts + boot core-api against it
docker compose -f docker-compose.yml exec -T postgres \
  psql -U devpulse -d postgres -c "CREATE DATABASE devpulse_restore"
docker compose -f docker-compose.yml exec -T postgres \
  psql -U devpulse -d devpulse_restore < backup-$(date +%F).sql
```

## Operations

- **Status:** `docker compose ps` (health), `curl -k https://$SITE_DOMAIN/api/v1/projects` (expect 401 JSON through Caddy).
- **Logs/traces:** Grafana (:3031 with `--profile observability`) — trace one request by its `request_id` field; container stdout also lands in the host spool files under `logs/` when run via `make dev`.
- **Backups:** back up the `pgdata` volume (all app data + jobs) and `lokidata` if you need log history; `caddy_data` holds TLS state (loss = re-issue certificates).
- **Updates:** `git pull && make deploy` (rebuilds changed images; migrations run at boot; one-shot `migrate-jobs` is idempotent DDL).
- **Known limits:** ws-service rooms are per-process (documented) — running 2+ replicas needs Redis-backed fan-out beyond the current pub/sub relay; attachments need the `storage` profile or external S3; single-host Compose is the supported prod topology today (no orchestrator manifests yet).
