# web (Next.js, port 3000)
App Router, TypeScript, Tailwind, TanStack Query. API contract: CONTRACTS §1; live updates: §4. Env (browser-safe only): `NEXT_PUBLIC_API_URL` (core-api), `NEXT_PUBLIC_WS_URL` (ws-service). No secrets, no internal tokens, ever — in browser code or bundle.

## Layout
app/{(auth),projects,projects/[id],issues/[id]} ; src/lib/{api.ts,ws.ts,query-keys.ts} ; components/

## Rules
- Access token in memory; refresh via httpOnly cookie. No tokens in localStorage; never log tokens. **Single-flight refresh:** concurrent 401s share one `POST /auth/refresh`, then retry each request once.
- All server state via TanStack Query with the frozen keys `['projects']`, `['project',id]`, `['issues',projectId,filters]`, `['issue',id]`, `['comments',issueId]` — Phase 4 invalidation depends on these exact keys.
- Every screen needs loading, empty and error states. Members page + owner-only Project Settings (`githubRepoFullName`) per CONTRACTS §1 matrix.
- `useProjectEvents(projectId)`: fetch a fresh `POST /auth/ws-ticket` before **every** (re)connect (tickets are 60s/single-use — never reuse, never put the access JWT in the URL); subscribe; on `event` or `resync` → invalidate affected keys and refetch; reconnect with exponential backoff; refetch on reconnect unconditionally (events can be missed — refetch is the correctness mechanism).
- Optimistic updates only for simple actions (status change); roll back on error.
- Sanitize rendering: no `dangerouslySetInnerHTML` on user/GitHub-mirrored text without DOMPurify; escape titles/bodies; validate URLs before rendering as links.
- Accessibility basics: labels, focus states, keyboard-usable forms.
- Tests: single-flight refresh (double-401 storm ⇒ one refresh call), `useProjectEvents` reconnect+refetch and resync invalidation, optimistic rollback, XSS payload in title/comment renders escaped.
