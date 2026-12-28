# Load & rate-limit tests (k6)

Framework-based load testing with [k6](https://k6.io) (official Docker image,
digest-pinned in the run commands below) — no hand-rolled parallel clients.

## Suites

| Script | What it proves |
|---|---|
| `ratelimit.js` | Every rate-limited public surface bursts to its exact limit, then 429: register 5/min/IP, login 5/min/IP:email, OTP request 5, OTP verify 10, refresh 30/min/IP:fingerprint, inbound hooks 60/min/hook, webhook ingress 600/min/IP. |
| `endpoints.js` | Staged load (`reads` + `writes` ramping scenarios), a malformed-input scenario (invalid bodies/types/UUIDs must be 4xx, never 5xx), and a coverage pass over the wider route surface. |

## Running

Start the stack under test (dev DB/Redis via compose, services from the
production images). **Disable rate limits for load runs** so simulated
traffic isn't throttled by the abuse limits (they remain on by default;
`RATE_LIMIT_ENABLED=false` logs a boot warning):

```bash
docker compose up -d postgres redis
docker run -d --name core-load -p 4000:4000 --network devpulse_default \
  --env-file .env -e NODE_ENV=development -e RATE_LIMIT_ENABLED=false \
  -e HOST=0.0.0.0 -e DATABASE_URL="postgres://devpulse:${POSTGRES_PASSWORD}@postgres:5432/devpulse" \
  -e REDIS_URL="redis://redis:6379" devpulse-core-api:test
docker run -d --name webhook-load -p 4300:4300 --network devpulse_default \
  --env-file .env -e NODE_ENV=development -e RATE_LIMIT_ENABLED=false \
  -e HOST=0.0.0.0 -e DATABASE_URL="postgres://devpulse:${POSTGRES_PASSWORD}@postgres:5432/devpulse" \
  -e CORE_API_URL="http://core-load:4000" devpulse-webhook-api:test
```

Then:

```bash
# 1) rate limits (limits ON — leave RATE_LIMIT_ENABLED unset/true in a separate stack,
#    or simply run this probe suite before disabling; each probe uses fresh keys/emails)
docker run --rm --network host -v "$PWD/loadtest:/scripts" \
  grafana/k6@sha256:3d8e5c7f1d53ec59408c2ffbd9943602a0985ffcbd4a2430ec00f3ffca89796e \
  run /scripts/ratelimit.js

# 2) load + malformed + coverage (limits OFF via RATE_LIMIT_ENABLED=false above)
docker run --rm --network host -e MAX_VUS=25 -v "$PWD/loadtest:/scripts" \
  grafana/k6@sha256:3d8e5c7f1d53ec59408c2ffbd9943602a0985ffcbd4a2430ec00f3ffca89796e \
  run /scripts/endpoints.js
```

Notes:

- `ratelimit.js` consumes real quota for its source IP/key and creates real
  users/issues — run it against a dev/test stack. Re-runs inside the same
  60s window will trip the register limiter in `setup()` (wait a minute).
- `endpoints.js` seeds its own user/project in `setup()` and deletes the
  project in `teardown()`.
- Numbers below are from one shared dev sandbox (all containers on one host):
  treat them as relative capacity signals, not absolute production limits.
  Re-run with `MAX_VUS` swept (10/25/50) on target hardware; watch
  `docker stats` + Postgres `pg_stat_activity` while it runs.

## Findings (2026-12-26 run)

- All seven rate limits enforced **exactly** at their configured values
  (register 5 incl. the setup registration, login 5, OTP request 5, OTP
  verify 10, refresh 30, inbound hook 60, webhook ingress 600).
- Malformed JSON / empty-body-with-JSON-content-type returned **500** —
  fixed in core-api's error handler (framework 4xx → `400 VALIDATION_ERROR`),
  regression-tested in `services/core-api/test/integration/tracing.test.ts`.
- No other 5xx from malformed inputs (bad enums, negative estimates,
  unknown fields, non-UUID ids all correctly 400/404).

## Results (2026-12-26, 4-core shared sandbox, single core-api container)

Clean sweep with `endpoints.js`, rate limits disabled (`RATE_LIMIT_ENABLED=false`),
reads+writes scenarios ramping together (writes at half the VU count):

| MAX_VUS (reads + writes) | Throughput | Reads p95 | Writes p95 | Reads fail | Writes fail | Malformed OK |
|---|---|---|---|---|---|---|
| 10 + 5 | 28.4 req/s | 0.88s | 2.4s | 11.1%* | 0% | 100% |
| 25 + 12 | 30.6 req/s | 2.4s | 5.0s | 10.7%* | 0% | 100% |
| 50 + 25 | 28.6 req/s | 5.0s | 6.9s | 10.0%* | 0% | 100% |
| 100 + 50 | 13.8 req/s | 16.4s | 19.9s | 3.1% | 81% | 96%† |

\* reads "failures" were one script bug (wrong notifications path → 404 counted
by k6 as failure; fixed). † pre-fix image (malformed-JSON 500).

Idle single-request latency is ~45–78ms. **The ceiling on this box is ~30 req/s
mixed throughput; added concurrency past ~15 VUs only queues.** No Prisma pool
timeouts (P2024) in core logs — it saturates on CPU + per-request Postgres work
(single-threaded Node, fsync-bound writes on this disk), not erroring out.
To raise the ceiling on real hardware: more cores/replicas (stateless — see
DEPLOY.md scaling), a larger Prisma `connection_limit` behind PgBouncer
(`?connection_limit=50` + `DEFAULT_POOL_SIZE` sized to Postgres), and cheaper
`reports/overview` aggregates under load.
