#!/usr/bin/env bash
# Send a signed synthetic GitHub "issues" delivery to the local webhook-api.
# Proves the full ingress path (HMAC verify -> dedupe -> log -> core sync ->
# notify_team job) without a real GitHub repo. For the REAL repo, follow
# services/webhook-api/README.md (smee.io) — this script is the offline twin.
#
# Usage: scripts/github-test-delivery.sh [owner/repo] [title] [action]
#   REPO    default: devpulse/demo (the seeded linked project)
#   ACTION  opened (default) | closed | edited
set -euo pipefail

cd "$(dirname "$0")/.."
REPO="${1:-devpulse/demo}"
STAMP="$(date +%s)"
TITLE="${2:-Roadmap test delivery $STAMP}"
ACTION="${3:-opened}"
STATE="open"; [ "$ACTION" = "closed" ] && STATE="closed"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi
: "${GITHUB_WEBHOOK_SECRET:?GITHUB_WEBHOOK_SECRET is not set (copy .env.example to .env)}"

NODE_ID="I_roadmap_test_$STAMP"
DELIVERY="roadmap-test-$STAMP"
BODY=$(printf '{"action":"%s","issue":{"node_id":"%s","number":900,"title":"%s","body":"Sent by scripts/github-test-delivery.sh","state":"%s","html_url":"https://github.com/%s/issues/900"},"repository":{"full_name":"%s"},"sender":{"login":"octocat"}}' \
  "$ACTION" "$NODE_ID" "$TITLE" "$STATE" "$REPO" "$REPO")
SIG="sha256=$(printf %s "$BODY" | openssl dgst -sha256 -hmac "$GITHUB_WEBHOOK_SECRET" | awk '{print $NF}')"

echo "POST /webhooks/github  repo=$REPO action=$ACTION delivery=$DELIVERY"
HTTP=$(curl -sS -o /tmp/opencode/gh-test-body.json -w '%{http_code}' -X POST http://localhost:4300/webhooks/github \
  -H 'content-type: application/json' \
  -H "x-hub-signature-256: $SIG" \
  -H 'x-github-event: issues' \
  -H "x-github-delivery: $DELIVERY" \
  -d "$BODY")
echo "HTTP $HTTP  $(cat /tmp/opencode/gh-test-body.json)"
echo "Verify: admin http://localhost:3001 -> Webhook events; mail http://localhost:8025; jobs: SELECT type,status FROM jobs ORDER BY created_at DESC LIMIT 3;"
