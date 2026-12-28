# Starter prompts (paste into your AI agent, one phase at a time)

**Phase 0**
> Read CLAUDE.md, docs/ARCHITECTURE.md, docs/BUILD_PLAN.md. Execute Phase 0 only: pnpm workspace, health endpoints per service stub, GitHub Actions CI. Don't touch later phases. Show me what you created.

**Phase 1**
> Phase 1 (core-api). Read services/core-api/CLAUDE.md and docs/CONTRACTS.md §1. Start with the Prisma schema only and explain your modeling choices (issue numbering per project, indexes). Wait for my OK before writing routes.

**Phase 3 (learning piece)**
> Phase 3 (job-queue). Scaffold the crate, migrations and status API. For the worker claim loop, retry/backoff and reaper: don't write them yet — explain the approach and failure modes, then give me skeletons with TODOs and tests that fail until I implement them.

**Phase 4**
> Phase 4 (ws-service). Follow CONTRACTS §4 exactly (60s single-use ws-ticket, no membership cache v1 fail-closed, resync broadcast, Ping-frame heartbeat). Before coding, list the shared-state design (what's behind a lock, what's a channel) and the cleanup path on disconnect. Then implement.

**Phase 5**
> Phase 5 (webhook-api). Write the HMAC verification test cases FIRST (valid, tampered body, missing header, wrong secret, re-serialized JSON body). I'll implement the verifier to pass them.

**Phase 2**
> Phase 2 (web). Read apps/web/CLAUDE.md and CONTRACTS §1. Freeze and use the exact TanStack query keys named there; single-flight refresh is a learning-adjacent piece — explain it, then implement with the double-401 test. Members page + repo-link settings included. Don't touch later phases.

**Phase 6**
> Phase 6 (admin). Read apps/admin/CLAUDE.md and CONTRACTS §6. Implement the BFF route handlers exactly as specified (session per handler, no-store, CSRF on mutations). Prove with tests that the internal token never reaches the browser before building views.

**Phase 7**
> Phase 7 (polish). Build the cross-service smoke from BUILD_PLAN Phase 7 verbatim, run it from an empty volume, then draft the README sections the phase marks (demo link only once the Phase 4 video exists — no fake links). Adversarial review prompt below applies to the whole tree.

**Review prompt (use often)**
> Review the diff of this phase against docs/CONTRACTS.md and the acceptance criteria. Be adversarial: list bugs, missing authz checks, race conditions, and anything I couldn't explain in an interview.
