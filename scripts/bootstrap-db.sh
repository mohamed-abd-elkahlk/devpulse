#!/usr/bin/env bash
# Bootstrap order (ARCHITECTURE.md): Prisma (core-api) -> sqlx (jobs) -> webhook SQL.
# Migrations land with their phases (1, 1, 5); Phase 0 only guarantees the databases exist.
set -euo pipefail

cd "$(dirname "$0")/.."
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

PG_USER="${POSTGRES_USER:-devpulse}"
TEST_DB="${TEST_POSTGRES_DB:-devpulse_test}"

docker compose up -d postgres >/dev/null
echo "Waiting for Postgres..."
for _ in $(seq 1 30); do
  if docker compose exec -T postgres pg_isready -U "$PG_USER" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

exists="$(docker compose exec -T postgres psql -U "$PG_USER" -d postgres -tAc \
  "SELECT 1 FROM pg_database WHERE datname = '$TEST_DB'")"
if [ "$exists" = "1" ]; then
  echo "Test database '$TEST_DB' already exists."
else
  docker compose exec -T postgres createdb -U "$PG_USER" "$TEST_DB"
  echo "Created test database '$TEST_DB'."
fi

cat <<'NEXT'
Databases ready. Migration order once each phase lands its files:
  1. core-api:   pnpm --filter @devpulse/core-api exec prisma migrate deploy
  2. job-queue:  sqlx migrate run   (in services/job-queue; schema-only migration authored in Phase 1)
  3. webhook:    its boot script applies db/migrations/*.sql (Phase 5)
NEXT
