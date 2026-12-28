# DevPulse — Agent Instructions (root)

DevPulse is a small project/issue tracker with live updates, background jobs and GitHub integration.
It is a PORTFOLIO project: the owner must be able to explain and defend every design decision in an interview.

## Read first
1. docs/ARCHITECTURE.md  — services, ownership, data flow
2. docs/CONTRACTS.md     — REST, events, jobs, WS protocol. THE SOURCE OF TRUTH. Never deviate silently.
3. docs/BUILD_PLAN.md    — current phase and acceptance criteria
4. The CLAUDE.md inside the service you are working on

## Collaboration mode (IMPORTANT)
The owner is learning. Default behavior:
- Scaffolding, config, boilerplate, tests, CRUD, UI wiring: implement fully.
- "Core learning pieces" — HMAC verification, SKIP LOCKED claim query, retry/backoff, stale-job reaper,
  WS room hub, JWT/auth middleware: DO NOT write them in one shot. First explain the approach in <=10 lines,
  list the failure modes, then write a skeleton with TODOs and let the owner fill in, OR implement it and
  add a "Why this works" comment block + a test that breaks if the logic is wrong.
- If the owner says "just build it", build it, but still add tests for these pieces.

## Global rules
- Work ONE phase at a time (docs/BUILD_PLAN.md). Do not start a later service early.
- Every phase ends with: tests passing, README section updated, acceptance criteria demonstrated.
- If a contract needs to change: update docs/CONTRACTS.md in the same commit and say so explicitly.
- No new infra (Kafka, k8s, etc.) without asking. Allowed infra: Postgres, Redis, Mailpit (dev SMTP).
- Pin versions (.nvmrc, rust-toolchain.toml, lockfiles committed, compose images to minor); bump deliberately. `AGENTS.md` is only a pointer to this file — this file is canonical.
- Never commit secrets. All config via env vars, documented in .env.example.
- Small commits, conventional commit messages (feat:, fix:, test:, docs:, chore:).
- Don't claim performance numbers or "Rust is faster" in docs unless measured. Write honest trade-offs.
- Security defaults: validate all input at the boundary, parameterized queries only, no secrets in logs.

## Stack (fixed)
- core-api: Node 20+, TypeScript, Fastify, Prisma, Postgres, zod, argon2, JWT
- webhook-api: Node 20+, TypeScript, Fastify (raw body access), pg
- job-queue: Rust stable, tokio, axum, sqlx (Postgres), serde, tracing
- ws-service: Rust stable, tokio, axum (ws), redis (async pub/sub), jsonwebtoken, tracing
- web & admin: Next.js (App Router), TypeScript, Tailwind, TanStack Query; admin adds Recharts
- Infra (dev): docker-compose with Postgres, Redis, Mailpit
- Monorepo, no heavy tooling: pnpm workspaces for JS; cargo per Rust service.
