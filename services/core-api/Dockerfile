# syntax=docker/dockerfile:1
# core-api (Fastify + Prisma). Build context: repo root.
# Multi-stage: builder installs the workspace and prunes with
# `pnpm deploy --prod`; runtime carries no build tools (tsx/prisma CLIs are
# runtime dependencies because @devpulse/shared-types is consumed as TS
# source — see docs/DEPLOY.md). Base pinned by digest (Renovate updates).
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS builder
# OpenSSL in the builder too: Prisma detects the engine flavor (debian-openssl-3.0.x) from it.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN corepack enable
# Dependency manifests first — this layer only rebuilds when they change.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/shared-types/package.json ./packages/shared-types/package.json
COPY services/core-api/package.json ./services/core-api/package.json
COPY services/webhook-api/package.json ./services/webhook-api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY apps/admin/package.json ./apps/admin/package.json
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @devpulse/core-api exec prisma generate \
  && pnpm --filter @devpulse/core-api deploy --prod --legacy /prod \
  && cd /prod && ./node_modules/.bin/prisma generate \
  && mkdir -p /prod/.prisma-engines \
  && cp "$(find /app/node_modules/.pnpm -name 'schema-engine-*' -print -quit)" /prod/.prisma-engines/schema-engine \
  && chmod +x /prod/.prisma-engines/schema-engine

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
# Prisma engines need OpenSSL at runtime.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /prod
COPY --from=builder --chown=node:node /prod ./
# Strip npm/corepack: runtime never invokes them, and the base image's
# bundled npm carries known-vulnerable transitive deps (tar/pacote/…).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack
ENV NODE_ENV=production \
    CHECKPOINT_DISABLE=1 \
    PRISMA_SCHEMA_ENGINE_BINARY=/prod/.prisma-engines/schema-engine
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Migrations first (idempotent), then boot. Fails closed if migration fails.
# Migrations always go direct (MIGRATE_DATABASE_URL) — never through the
# PgBouncer transaction pool (advisory locks are session-level).
CMD ["sh", "-c", "DATABASE_URL=${MIGRATE_DATABASE_URL:-$DATABASE_URL} ./node_modules/.bin/prisma migrate deploy && ./node_modules/.bin/tsx src/server.ts"]
