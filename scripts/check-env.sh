#!/usr/bin/env bash
# Production env audit: verifies required vars exist, secrets are distinct and
# not placeholders, and the admin password hash is an argon2id hash.
# Prints only PASS/FAIL per check — never secret values. Exit 1 on any FAIL.
set -uo pipefail
cd "$(dirname "$0")/.."

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
else
  echo "FAIL  .env not found (cp .env.example .env)"; exit 1
fi

fail=0
check() { # name, condition-result(0/1 via $@), hint
  if eval "$2"; then echo "PASS  $1"; else echo "FAIL  $1 — $3"; fail=1; fi
}
nonempty() { [ -n "${!1:-}" ]; }

for v in DATABASE_URL REDIS_URL JWT_SECRET WS_INTERNAL_TOKEN WEBHOOK_INTERNAL_TOKEN \
         ADMIN_INTERNAL_TOKEN ADMIN_SESSION_SECRET GITHUB_WEBHOOK_SECRET \
         ADMIN_USERNAME ADMIN_PASSWORD_HASH; do
  check "$v set" "nonempty $v" "missing or empty"
done

for v in JWT_SECRET WS_INTERNAL_TOKEN WEBHOOK_INTERNAL_TOKEN ADMIN_INTERNAL_TOKEN GITHUB_WEBHOOK_SECRET ADMIN_SESSION_SECRET; do
  check "$v not placeholder" "[ \"\${$v}\" != \"change-me\" ] && [ \"\${$v}\" != \"change-me-dev-only\" ]" "still the .env.example placeholder"
done

check "secrets distinct (JWT/token/GH/session all differ)" \
  "[ \"\$JWT_SECRET\" != \"\$WS_INTERNAL_TOKEN\" ] && [ \"\$JWT_SECRET\" != \"\$WEBHOOK_INTERNAL_TOKEN\" ] && [ \"\$JWT_SECRET\" != \"\$ADMIN_INTERNAL_TOKEN\" ] && [ \"\$JWT_SECRET\" != \"\$GITHUB_WEBHOOK_SECRET\" ] && [ \"\$JWT_SECRET\" != \"\$ADMIN_SESSION_SECRET\" ] && [ \"\$WS_INTERNAL_TOKEN\" != \"\$WEBHOOK_INTERNAL_TOKEN\" ] && [ \"\$WS_INTERNAL_TOKEN\" != \"\$ADMIN_INTERNAL_TOKEN\" ] && [ \"\$WEBHOOK_INTERNAL_TOKEN\" != \"\$ADMIN_INTERNAL_TOKEN\" ] && [ \"\$GITHUB_WEBHOOK_SECRET\" != \"\$ADMIN_SESSION_SECRET\" ]" \
  "two services share a secret value — a leak of one grants the other"

check "ADMIN_PASSWORD_HASH is argon2id" \
  "case \"\$ADMIN_PASSWORD_HASH\" in \\\$argon2id\\\$*) true;; *) false;; esac" \
  "generate: node -e argon2 hash (see apps/admin login) — never plaintext"

check "DATABASE_URL db matches POSTGRES_DB" \
  "[ \"\$(echo \"\$DATABASE_URL\" | sed -E 's#.*/([^?]+).*#\\1#')\" = \"\${POSTGRES_DB:-devpulse}\" ]" \
  "DATABASE_URL path and POSTGRES_DB differ"

if [ "$fail" -eq 0 ]; then echo "ENV OK"; else echo "ENV PROBLEMS FOUND"; exit 1; fi
