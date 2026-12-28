# job-queue (Rust)
tokio + axum + sqlx (Postgres) + serde + tracing. Port 4100. Contract: CONTRACTS §0, §3. Env: `DATABASE_URL`, `ADMIN_INTERNAL_TOKEN`, `SMTP_HOST/PORT/FROM`, worker constants (§3 defaults; all overridable by env).

## Layout
src/{main.rs,config.rs,db.rs,worker/{mod,claim,retry,reaper}.rs,handlers/{mod,notify_user,notify_team,send_email}.rs,api/{mod,jobs,stats}.rs} ; migrations/  — schema-only jobs migration is authored in Phase 1 (before this worker exists). `digest` handler is Deferred (CONTRACTS §3): do not create it in v1.

## Rules
- Claim query exactly as in CONTRACTS (FOR UPDATE SKIP LOCKED, `ORDER BY run_at, created_at, id`, single statement). Multiple worker tasks/processes must never run the same job concurrently.
- Status API auth is yours to enforce: `GET /jobs`, `GET /jobs/:id`, `POST /jobs/:id/retry`, `GET /stats` require `ADMIN_INTERNAL_TOKEN` constant-time; missing/wrong/empty-env → 401 fail-closed. Test all three. `/healthz`+`/readyz` (PG) unauthenticated.
- Delivery is AT-LEAST-ONCE. Every handler must be idempotent; use payload ids / dedupe_key. Handlers are exhaustive (`notify_user`, `notify_team`, `send_email`): unknown type → `dead, last_error='unsupported_type'`. Handlers NEVER read core-api tables — payloads carry email/title/recipient snapshots.
- attempts increments ON CLAIM (= current attempt). Failure: `attempts>=max → dead` (+completed_at) else requeue `min(cap, base*2^(attempts-1))+jitter`. Reaper requeues stale `running` WITHOUT incrementing. Retry resets attempts/locks/completed_at, keeps last_error. Constants in config with CONTRACTS §3 defaults (visibility 120s, poll 500ms, 5 workers).
- Graceful shutdown: stop claiming, let in-flight finish (≤30s), then exit.
- No unwrap() in non-test code; thiserror/anyhow; tracing fields allowlist (job id, type, attempt — never payloads/emails/secrets).
- sqlx decision (Phase 0, revisit only with recorded reason): `query_as` with explicit row structs — no compile-time DB dependency; unit tests must pass without `DATABASE_URL`. Do not adopt offline `query!` unless CI caches `.sqlx/` deliberately.
- Tests: sqlx::test against `TEST_DATABASE_URL`. Required: concurrent claim (no double-processing), failing handler → dead after max_attempts, stale job recovered, unknown type → dead, duplicate enqueue via dedupe_key sends one email.
