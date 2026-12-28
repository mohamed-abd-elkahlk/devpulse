# webhook-api
Fastify + TypeScript + pg. Port 4300. Contract: CONTRACTS §0, §5. Env: `GITHUB_WEBHOOK_SECRET`, `FORGE_WEBHOOK_SECRET` (optional; forgejo/gitea intake falls back to the GitHub secret), `GITHUB_BOT_LOGIN`, `CORE_API_URL`, `WEBHOOK_INTERNAL_TOKEN` (outbound), `ADMIN_INTERNAL_TOKEN` (inbound `/events`), `DATABASE_URL`.

## Layout
src/{config.ts,server.ts,routes/github.ts,lib/{hmac,store,sync}.ts} ; db/migrations/ (numbered SQL, own boot script) ; test/

## Rules
- HMAC over RAW bytes only: Fastify `parseAs:'buffer'` parser (bodyLimit 1MB) scoped to `POST /webhooks/github`; global JSON parser must never run first on this route. Check length before `crypto.timingSafeEqual`; strip/require `sha256=`.
- Normative order (CONTRACTS §5): size → verify (401, NO row on mismatch) → require delivery id (400) → insert `ON CONFLICT (delivery_id) DO NOTHING` → process synchronously (5s core timeout) → 200/502. Duplicate handling depends on stored status; never persist unverified bodies.
- Mapping/lifecycle exactly per CONTRACTS §5: only `issues` syncs; PR/comment/bot events → `processed, reason='ignored:…'`; unlinked repo → `failed/unlinked` + still 200 to GitHub; core failure → `failed` + 502 (GitHub redelivers, reprocessing is idempotent). Store `raw_body`; errors redacted ≤500 chars, never secrets/payloads in logs or error column.
- You NEVER insert into `jobs` and never read core tables: notification happens inside core-api's sync transaction (`notify_team` producer matrix, CONTRACTS §3).
- `GET /events` + `POST /events/:id/reprocess` require `ADMIN_INTERNAL_TOKEN` constant-time (fail closed on empty env). `/healthz`+`/readyz` (PG). Rate-limit inbound (≤600/min/IP).
- Call core-api only through `/internal` with `WEBHOOK_INTERNAL_TOKEN` + timeout; record failures on the event row. Graceful shutdown drain ≤10s.
- Tests (write first): valid sig, tampered body, wrong secret, missing/malformed header, differing-length sig, re-serialized-JSON body must FAIL, oversized body, missing delivery id, concurrent duplicate delivery, unlinked repo, core-down ⇒ failed+502.
- Dev: expose locally via smee.io or ngrok; document in service README.
