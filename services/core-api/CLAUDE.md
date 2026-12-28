# core-api
Fastify + TypeScript + Prisma + Postgres + zod. Port 4000. Contract: docs/CONTRACTS.md §0–§3. Env: root `.env.example` (fail fast naming missing vars).

## Layout
src/{config,plugins,modules/{auth,projects,issues,comments,internal},lib,events}/ ; prisma/schema.prisma ; test/

## Rules
- Validate every request body/query/params with zod (bounds in CONTRACTS §1; reject unknown fields); map failures to the standard error format+mapping.
- Authorization is NOT optional: every project/issue/comment route follows the CONTRACTS §1 matrix (non-member → 404). Centralize in one helper, test every matrix cell incl. cross-project IDOR.
- Passwords: argon2id (m=19MiB,t=2,p=1), 12–128 chars. Never log passwords/tokens/emails. Refresh tokens: opaque, SHA-256-hashed, family rotation, ≤10s reuse grace, >10s reuse revokes family (CONTRACTS §1). Access JWT: HS256 pinned, iss/aud/typ/jti, **no email claim**. Rate-limit auth endpoints (429 RATE_LIMITED).
- CORS: allowlist `WEB_ORIGIN` with credentials only, never wildcard; Origin-check refresh/logout/ws-ticket POSTs. `/healthz` liveness + `/readyz` (PG+Redis).
- Issue `number` is per-project and race-safe (counter on Project in the same transaction, not MAX()+1). `reporterId` null for GitHub-mirrored issues.
- `jobs` is owned by job-queue sqlx migrations (schema-only migration authored in Phase 1): Prisma schema must NEVER declare it. Enqueue via `$executeRaw` tagged templates (parameterized, explicit columns) inside an interactive `$transaction`; producer matrix + dedupe_key formats per CONTRACTS §3 — never enqueue from webhook-api, snapshots only (`to`, titles, member emails), handlers never read your tables.
- `POST /auth/ws-ticket` issues 60s single-use tickets (aud `ws-service`); publish Redis events AFTER commit (`version:1` envelope, CONTRACTS §2 payload matrix). Publish failure: log+count, never fail the request.
- Internal routes are NOT under `/api/v1`: membership lookup takes `WS_INTERNAL_TOKEN`, issues-sync takes `WEBHOOK_INTERNAL_TOKEN`, both constant-time, fail-closed on empty env.
- Graceful shutdown: stop accepting → drain ≤10s → close Prisma/Redis. Structured logs, redaction list in CONTRACTS §0.
- Tests: vitest + real Postgres (docker, `TEST_DATABASE_URL`). Cover authz negatives, rollback⇒no-job/no-event, refresh reuse, concurrent numbering — not just happy paths.
