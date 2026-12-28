# ws-service

Realtime fan-out: one Redis subscription (`devpulse.events`) → per-project rooms → browser WebSockets.

## Hub design decision (Phase 4A)

`Hub` is a `std::sync::RwLock<HashMap<ProjectId, HashMap<ConnId, ConnHandle>>>`
(`src/hub.rs`, with the full rationale there). Chosen over an actor task because
subscribe/broadcast/cleanup are short synchronous map operations; the lock is never
held across an `.await` — sender clones are taken under a read lock and `try_send`
happens after release into each connection's bounded (256) channel.

Failure behaviour (CONTRACTS §4):
- Slow consumer (full channel): unregistered + socket closed (`1001`), never blocks the hub.
- Core-api down at subscribe: fail closed with `INTERNAL`; 404 → `FORBIDDEN`.
- Redis outage: backoff resubscribe (250ms → 5s cap), then `{type:"resync"}` to all rooms;
  clients refetch — refetch, not the stream, is the correctness mechanism.
- Heartbeat: Ping control frames every 30s; no Pong within 60s closes the socket.
- Ticket replay/expired/invalid: close `4401` (single-use `jti` consumed in Redis).

Known limitations: membership changes mid-session apply on reconnect; single-instance
in-memory rooms; presence deferred.

## Run / test

```bash
# env from repo-root .env (REDIS_URL, JWT_SECRET, WS_INTERNAL_TOKEN, CORE_API_URL, WEB_ORIGIN)
cargo run --manifest-path services/ws-service/Cargo.toml          # :4200, /healthz /readyz /ws
cargo test --manifest-path services/ws-service/Cargo.toml         # unit + ws integration (needs Redis)
```
