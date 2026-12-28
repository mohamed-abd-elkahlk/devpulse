# syntax=docker/dockerfile:1
# webhook-api (Fastify + pg). Build context: repo root.
# Multi-stage with `pnpm deploy --prod` pruning (see core-api Dockerfile).
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS builder
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/shared-types/package.json ./packages/shared-types/package.json
COPY services/core-api/package.json ./services/core-api/package.json
COPY services/webhook-api/package.json ./services/webhook-api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY apps/admin/package.json ./apps/admin/package.json
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @devpulse/webhook-api deploy --prod --legacy /prod

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
WORKDIR /prod
COPY --from=builder /prod ./
# Strip npm/corepack: runtime never invokes them, and the base image's
# bundled npm carries known-vulnerable transitive deps (tar/pacote/…).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack
ENV NODE_ENV=production
USER node
EXPOSE 4300
HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4300/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Own SQL migrations are applied at boot by server.ts (applyMigrations).
CMD ["./node_modules/.bin/tsx", "src/server.ts"]
