#!/usr/bin/env bash
# Pre-push verification gate: mirrors CI (.github/workflows/ci.yml) locally
# so nothing red reaches GitHub. Fail-fast, with per-step timing.
#
#   ./scripts/preflight.sh            # everything (lint, types, tests, e2e, rust, docker, scan)
#   PREFLIGHT_FAST=1 ./scripts/preflight.sh   # skip e2e + docker/scan
#   SKIP_E2E=1 / SKIP_DOCKER=1 / SKIP_SCAN=1   # individual skips
#
# Prereqs: pnpm + node, cargo, docker (with compose). Infra (postgres/redis/
# mailpit) is brought up automatically; the test database is bootstrapped.
set -uo pipefail

cd "$(dirname "$0")/.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi

if [ "${PREFLIGHT_FAST:-0}" = "1" ]; then SKIP_E2E=1; SKIP_DOCKER=1; fi
SKIP_E2E="${SKIP_E2E:-0}"; SKIP_DOCKER="${SKIP_DOCKER:-0}"; SKIP_SCAN="${SKIP_SCAN:-0}"

FAILED=""
run_step() {
  local name="$1"; shift
  local start=$SECONDS
  echo ""
  echo "== $name"
  if "$@"; then
    echo "   OK ($((SECONDS - start))s)"
  else
    echo "   FAILED: $name"
    FAILED="$name"
    exit 1
  fi
}

echo "DevPulse preflight — mirroring CI (fail-fast)"
echo "   SKIP_E2E=$SKIP_E2E SKIP_DOCKER=$SKIP_DOCKER SKIP_SCAN=$SKIP_SCAN"

run_step "deps: pnpm install --frozen-lockfile" pnpm install --frozen-lockfile

infra_up() {
  docker compose up -d postgres redis mailpit >/dev/null 2>&1
  ./scripts/bootstrap-db.sh >/dev/null
  for _ in $(seq 1 30); do
    docker compose exec -T redis redis-cli ping >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}
run_step "infra: postgres+redis+mailpit up, test DB bootstrapped" infra_up

NODE_FILTERS="--filter @devpulse/core-api --filter @devpulse/webhook-api --filter @devpulse/web --filter @devpulse/admin"
run_step "lint (core, webhook, web, admin)" pnpm $NODE_FILTERS run lint
run_step "typecheck (core, webhook, web, admin)" pnpm $NODE_FILTERS run typecheck
run_step "test: core-api" pnpm --filter @devpulse/core-api run test
run_step "test: webhook-api" pnpm --filter @devpulse/webhook-api run test
run_step "test: web (unit)" pnpm --filter @devpulse/web run test
run_step "test: admin (unit)" pnpm --filter @devpulse/admin run test

if [ "$SKIP_E2E" != "1" ]; then
  run_step "e2e: install chromium" pnpm --filter @devpulse/web exec playwright install chromium
  run_step "e2e: web" pnpm --filter @devpulse/web run test:e2e
  run_step "e2e: admin" pnpm --filter @devpulse/admin run test:e2e
fi

run_step "rust fmt --check (job-queue)" cargo fmt --manifest-path services/job-queue/Cargo.toml -- --check
run_step "rust fmt --check (ws-service)" cargo fmt --manifest-path services/ws-service/Cargo.toml -- --check
run_step "rust clippy (job-queue)" cargo clippy --manifest-path services/job-queue/Cargo.toml --all-targets -- -D warnings
run_step "rust clippy (ws-service)" cargo clippy --manifest-path services/ws-service/Cargo.toml --all-targets -- -D warnings
run_step "rust test (job-queue)" cargo test --manifest-path services/job-queue/Cargo.toml
run_step "rust test (ws-service)" cargo test --manifest-path services/ws-service/Cargo.toml

if [ "$SKIP_DOCKER" != "1" ]; then
  docker_builds() {
    local pairs=(
      "core-api:services/core-api/Dockerfile"
      "webhook-api:services/webhook-api/Dockerfile"
      "ws-service:services/ws-service/Dockerfile"
      "job-queue:services/job-queue/Dockerfile"
      "web:apps/web/Dockerfile"
      "admin:apps/admin/Dockerfile"
    )
    for pair in "${pairs[@]}"; do
      local name="${pair%%:*}" file="${pair#*:}"
      echo "   building devpulse-$name:preflight"
      docker build -f "$file" -t "devpulse-$name:preflight" . || return 1
    done
  }
  run_step "docker: build all six images" docker_builds

  if [ "$SKIP_SCAN" != "1" ]; then
    trivy_scan() {
      local imgs="devpulse-core-api:preflight devpulse-webhook-api:preflight devpulse-ws-service:preflight devpulse-job-queue:preflight devpulse-web:preflight devpulse-admin:preflight"
      if command -v trivy >/dev/null 2>&1; then
        for img in $imgs; do
          echo "   scanning $img"
          trivy image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 "$img" || return 1
        done
      else
        mkdir -p ~/.cache/trivy
        for img in $imgs; do
          echo "   scanning $img"
          docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
            -v ~/.cache/trivy:/root/.cache/trivy \
            ghcr.io/aquasecurity/trivy:0.70.0 image \
            --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 "$img" || return 1
        done
      fi
    }
    run_step "docker: Trivy scan (HIGH/CRITICAL, fixable only)" trivy_scan
  fi
fi

echo ""
echo "PREFLIGHT PASSED — safe to push."
