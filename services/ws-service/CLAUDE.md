# ws-service (Rust)
tokio + axum (ws) + redis (pub/sub) + jsonwebtoken + tracing. Port 4200. Contract: CONTRACTS §0, §2, §4. Env: `JWT_SECRET`, `WS_INTERNAL_TOKEN`, `CORE_API_URL`, `REDIS_URL`, `WEB_ORIGIN`.

## Layout
src/{main.rs,config.rs,hub.rs,connection.rs,redis_sub.rs,membership.rs} ; tests/

## Rules
- Verify the 60s **ws-ticket** before upgrading (never the core access JWT in a URL): signature, `typ=ws-ticket`, `aud=ws-service`, exp; consume `jti` single-use via Redis `SET NX EX 60`; replay/invalid → close 4401. Check `Origin == WEB_ORIGIN`. Shared HS256 limitation is documented in CONTRACTS §1 — never claim more.
- NEVER log the request URI/query (it carries the ticket), Authorization, or tokens. `/healthz`+`/readyz` (Redis) unauthenticated.
- On `subscribe`, check membership via core-api internal endpoint (`WS_INTERNAL_TOKEN`) **every time in v1 — no cache**; 2s timeout, any error → fail closed (`INTERNAL`, no subscription). No membership → `FORBIDDEN`. Member removed mid-session keeps the room until reconnect (documented limitation).
- Design state deliberately: a Hub holding project_id → set of connection senders. Decide Mutex/RwLock vs. an actor task owning the map with an mpsc command channel; document the choice in the service README. Duplicate subscribe = idempotent success.
- Never hold a lock across an .await. Bounded per-connection channels (256); a full queue **closes** the slow socket (fires client reconnect-refetch) — never silently drop frames, never block the hub.
- On disconnect: remove from ALL rooms (no leaks). Test it. Heartbeat = WS Ping control frames every 30s, close if no Pong in 60s (no app-level ping/pong in MVP). Max message 1MB → close 1009.
- Single Redis subscription per process, fan out internally; reconnect with capped jittered backoff and broadcast `{type:"resync"}` to all rooms after every resubscribe (clients refetch — CONTRACTS §4).
- Presence is shipped (CONTRACTS §1/§4): room `presence` frames on subscribe/last-leave; report first/last connection per user in-process to core-api `POST /internal/v1/presence` (`WS_INTERNAL_TOKEN`), best-effort. Never block the socket loop on the report (spawn it).
- Graceful shutdown: reject new upgrades, notify clients, close Redis sub, drain ≤10s.
- Tests: two clients in one room receive an event; non-member and core-down rejected (fail closed); expired/replayed ticket → 4401; disconnect removes room entry; slow client is closed, not stuck.
