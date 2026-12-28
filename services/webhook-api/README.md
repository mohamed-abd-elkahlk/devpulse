# webhook-api

GitHub ingress: verifies `X-Hub-Signature-256` HMAC over the **raw** body
(constant-time, before any persistence), dedupes on `X-GitHub-Delivery`,
logs every verified event in `github_events` (its own SQL migrations in
`db/migrations/`, applied at boot), and syncs `issues` events into core-api
(`POST /internal/v1/github/issues-sync`). Contract: `docs/CONTRACTS.md` §5.

## Develop against a real GitHub repo (smee.io)

GitHub cannot reach `localhost`, so forward deliveries through a tunnel:

```bash
# 1) create a channel at https://smee.io (no signup needed for a temp channel)
# 2) forward it to the local service (keep this terminal running):
npx smee-client --url https://smee.io/<your-channel-id> --target http://localhost:4300/webhooks/github
#    (ngrok alternative: ngrok http 4300, then use the https URL below)

# 3) start the services (repo root .env loaded)
pnpm --filter @devpulse/core-api run dev
pnpm --filter @devpulse/webhook-api run dev

# 4) in the target repo: Settings → Webhooks → Add webhook
#    Payload URL: https://smee.io/<your-channel-id>   (or your ngrok URL + /webhooks/github)
#    Content type: application/json
#    Secret: value of GITHUB_WEBHOOK_SECRET in .env
#    Events: "Issues" only
# 5) link the repo in DevPulse (owner): Project settings → GitHub repo = owner/repo
# 6) open an issue on the repo → it mirrors into DevPulse and appears in the event log
```

Verify locally without GitHub (signed synthetic delivery):

```bash
BODY='{"action":"opened","issue":{"node_id":"I_x","number":1,"title":"hi","body":"","state":"open","html_url":"https://github.com/devpulse/demo/issues/1"},"repository":{"full_name":"devpulse/demo"},"sender":{"login":"octocat"}}'
SIG="sha256=$(printf %s "$BODY" | openssl dgst -sha256 -hmac "$GITHUB_WEBHOOK_SECRET" | awk '{print $NF}')"
curl -X POST localhost:4300/webhooks/github -H 'content-type: application/json' \
  -H "x-hub-signature-256: $SIG" -H "x-github-event: issues" -H "x-github-delivery: demo-1" \
  -d "$BODY"
```

## Forgejo/Gitea (self-hosted forge)

We integrate with a forge; we do not build one. Dev forge (repo root):

```bash
docker compose --profile forge up -d forgejo   # http://localhost:${FORGE_PORT:-3030}
```

Create an account + repo in the forge, link it in DevPulse (Project Settings →
Forgejo/Gitea repo = owner/repo), then add a webhook in the forge repo:

- Payload URL: `http://host.docker.internal:4300/webhooks/forgejo` (or your public/tunnel URL + `/webhooks/forgejo`)
- Secret: `FORGE_WEBHOOK_SECRET` (falls back to `GITHUB_WEBHOOK_SECRET` when unset)
- Events: Issues + Pull Requests

Forge issues mirror with `externalSource=forgejo`; PRs link via `#N` and
closing keywords + merged closes the DevPulse issue — same as GitHub.

## Test

```bash
pnpm --filter @devpulse/webhook-api test   # HMAC unit + signed-fixture integration (needs Postgres)
```
