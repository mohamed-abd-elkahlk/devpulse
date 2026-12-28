# admin (Next.js, port 3001)
Next.js, TypeScript, Tailwind, Recharts. Reads job-queue (CONTRACTS §3 status API) and webhook-api GET /events — **only through the BFF below**. Server-only env: `ADMIN_INTERNAL_TOKEN`, `JOBQUEUE_URL`, `WEBHOOK_URL`; credentials: per-person platform admins in core-api (`viewer/operator/platform_admin`, CONTRACTS §6; login verifies via core internal endpoint); `ADMIN_USERNAME`/`ADMIN_PASSWORD_HASH` are bootstrap-only until the first DB admin exists; `ADMIN_SESSION_SECRET` signs sessions.

## Layout
app/{login,page.tsx,jobs,events,health} ; app/api/admin/{jobs,jobs/[id],jobs/[id]/retry,stats,events,events/[id]/reprocess,health} ; src/lib/{bff,session}.ts (server-only) ; components/

## Rules
- Browser code NEVER calls job-queue/webhook-api directly and never receives `ADMIN_INTERNAL_TOKEN` or upstream URLs (no `NEXT_PUBLIC_*` for either; BFF modules behind `server-only` imports).
- Every BFF handler verifies the admin session itself and returns 401 otherwise (middleware alone is not the defense), fetches upstream with `cache:'no-store'`, and sets `Cache-Control: no-store`. TanStack Query polls only BFF routes (5s).
- Mutations (retry dead job, reprocess event) additionally require: valid session + same-origin `Origin` + CSRF header. Login rate-limited ≤5/min/IP.
- Session cookie: `HttpOnly; SameSite=Strict; Path=/` (`Secure` outside localhost), signed with `ADMIN_SESSION_SECRET`, rotated on login, carries `{sub, adminId, role}`. Roles gate handlers (viewer read-only; operator retry/reprocess; platform_admin admin management) and every mutation writes an audit row via core-api. Disabled-mid-session admins keep their role until expiry (documented limitation).
- Show `last_error`/payloads redacted+truncated (they can contain emails — job payloads are visible to the single admin identity by design; state it in README limitations).
- Views: jobs table (filter by status/type, view last_error, retry dead jobs), webhook events log (+reprocess failed), throughput chart from `/stats`, health cards (BFF → each service `/healthz`+`/readyz`).
- Tests: unauthenticated BFF → 401 on every route; token absent from client bundle and all BFF responses; retry/reprocess without session or CSRF header → 401/403; login rate-limit.
