#!/bin/sh
# Streaming-replica standby entrypoint (plain postgres image, no Bitnami):
# on first boot, take a base backup from the primary (which writes
# standby.signal + primary_conninfo via -R), then start Postgres in
# recovery. Restart keeps streaming (PGDATA already initialized).
# The replica is a hot standby / manual-failover target — the app does
# not read from it yet (see docs/DEPLOY.md "Scaling & replication").
set -eu

export PGDATA="${PGDATA:-/var/lib/postgresql/18/docker}"
export PGPRIMARY_HOST="${PGPRIMARY_HOST:-postgres}"
export PGREPLICA_USER="${PGREPLICA_USER:-replicator}"

mkdir -p "$PGDATA"
chown -R postgres:postgres "$PGDATA"
chmod 700 "$PGDATA" || true

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  echo "replica: waiting for primary $PGPRIMARY_HOST ..."
  until gosu postgres pg_isready -h "$PGPRIMARY_HOST" -p 5432 -U "$PGREPLICA_USER" >/dev/null 2>&1; do
    sleep 2
  done
  echo "replica: taking base backup ..."
  gosu postgres env PGPASSWORD="$PGREPLICA_PASSWORD" pg_basebackup \
    -h "$PGPRIMARY_HOST" -U "$PGREPLICA_USER" -D "$PGDATA" -Fp -Xs -P -R -C -S replica1
fi

exec gosu postgres postgres "$@"
