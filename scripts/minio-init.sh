#!/usr/bin/env bash
# Dev MinIO setup for issue attachments: start the `storage` profile and
# create the private attachments bucket. Run from the repo root.
# The app talks to this bucket via core-api's S3 client (STORAGE_* env);
# in prod the same code points at real S3 with scoped credentials instead.
set -euo pipefail

cd "$(dirname "$0")/.."
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

MINIO_ROOT_USER="${MINIO_ROOT_USER:-devpulse}"
MINIO_ROOT_PASSWORD="${MINIO_ROOT_PASSWORD:-devpulse-dev-only}"
STORAGE_BUCKET="${STORAGE_BUCKET:-devpulse-attachments}"
MINIO_PORT="${MINIO_PORT:-9000}"

docker compose --profile storage up -d minio

echo "waiting for MinIO on :${MINIO_PORT}..."
ready=0
for _ in $(seq 1 30); do
  if curl -fsS "http://localhost:${MINIO_PORT}/minio/health/live" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" != "1" ]; then
  echo "MinIO did not become healthy; check: docker compose --profile storage logs minio" >&2
  exit 1
fi

# `mc` ships inside the server image; credentials appear in one exec argv
# (dev-only root). Prod buckets are provisioned by infrastructure, not here.
docker compose --profile storage exec -T minio \
  mc alias set local "http://localhost:9000" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
docker compose --profile storage exec -T minio \
  mc mb --ignore-existing "local/${STORAGE_BUCKET}" >/dev/null
docker compose --profile storage exec -T minio \
  mc anonymous set none "local/${STORAGE_BUCKET}" >/dev/null

echo "bucket '${STORAGE_BUCKET}' (attachments) ready (private) at http://localhost:${MINIO_PORT}"
