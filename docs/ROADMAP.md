# Roadmap — GitHub/GitLab sync, production readiness, UI/UX

Status: **in progress.** Shipped so far: per-project invitations (Step 5 partial, see
table there). Step 1 prep done (offline signed-delivery script + live proof); the
real-repo webhook creation awaits the owner (needs their GitHub account/repo).
Build order is top-to-bottom; each step lists the files it touches and what
the owner must provide. Nothing here changes `docs/CONTRACTS.md` silently —
shorthand references like "CONTRACTS §5" mean: if the contract must change,
it changes in the same commit.

## Step 1 — Live GitHub connection (real repo, end-to-end) ✅ done 2026-12-22

Prep shipped: `scripts/github-test-delivery.sh` (signed offline twin — verified live:
delivery → mirrored issue → `notify_team` succeeded → team emailed) and the linked-repo
pill on the project header. Remaining: the owner's 5-minute GitHub/smee setup below.

**Live verified 2026-12-22:** real GitHub ping + issue events received via smee.io
(HMAC verified); initial opened event stored `failed/unlinked`, then mirrored after
linking `mohamed-abd-elkahlk/nullweave` to the `nullwave` project and reprocessing
(202 → `processed`, DevPulse issue created, `notify_team` succeeded, both project
members emailed). Owner then closed the GitHub issue → `closed` event processed,
DevPulse mirror flipped to `done`, `notify_team` succeeded. All five acceptance
checks pass.

Goal: an issue opened on your real GitHub repo appears in DevPulse, is logged
in the admin event log, and emails the team. This closes the Phase 5 manual
checklist that's been waiting since the service README was written.

### You provide
- A GitHub repo you own (any throwaway repo works) — its `owner/repo` name
- A smee.io channel (no signup) **or** an ngrok tunnel — your choice, setup in
  `services/webhook-api/README.md` §"Develop against a real GitHub repo"
- The `GITHUB_WEBHOOK_SECRET` already in your `.env` (used as the webhook secret)

### Files involved (read first, then touch only if something is broken)
| File | Role in this step |
|---|---|
| `services/webhook-api/README.md` | smee/ngrok setup checklist (already written) |
| `services/webhook-api/src/app.ts` | `POST /webhooks/github`: verify → dedupe → sync (CONTRACTS §5) |
| `services/webhook-api/src/lib/hmac.ts` | raw-body HMAC verification |
| `services/webhook-api/src/lib/store.ts` | `github_events` log rows you inspect after delivery |
| `services/core-api/src/modules/internal/routes.ts` | `POST /internal/v1/github/issues-sync` upsert + `notify_team` enqueue |
| `apps/web/src/app/projects/[id]/settings/page.tsx` | where you link `owner/repo` (owner-only) |
| `apps/admin/src/app/events/page.tsx` | where deliveries show up as `processed`/`failed` |

### Acceptance
1. Open an issue on the GitHub repo → mirrored issue appears in the linked
   DevPulse project (with "GitHub #N" badge)
2. Admin → Webhook events shows the delivery as `processed`
3. `notify_team` job `succeeded`; email visible in Mailpit (`:8025`)
4. Close the GitHub issue → DevPulse issue flips to `done`
5. Wrong-secret delivery → `401` and **no** new event row (verify-before-persist)

### Known follow-ups if reality differs from the contract
- GitHub retries on non-2xx: our 502-on-core-failure path should just work;
  if smee shows repeated deliveries, check `github_events.error` first.
- ngrok free tier interstitial can block GitHub's user-agent — documented
  workaround is in the service README (smee is the simpler path).

## Step 2 — GitLab adapter (only if you use GitLab)

Goal: same mirroring + team notification for GitLab issues. GitLab is *not*
configuration-compatible with GitHub: it authenticates with a shared-secret
header (`X-Gitlab-Token`) instead of an HMAC signature, and its payload shape
is `object_kind` / `object_attributes` instead of `action` / `issue`.

### You provide
- A GitLab repo `group/project`
- A webhook secret token (GitLab side → same `GITHUB_WEBHOOK_SECRET`-style env slot, separate var proposed: `GITLAB_WEBHOOK_TOKEN`)

### Files to create/modify
| File | Change |
|---|---|
| `services/webhook-api/src/lib/gitlab.ts` (new) | Token check + payload normalizer → same internal sync shape core-api already accepts |
| `services/webhook-api/src/app.ts` | Add `POST /webhooks/gitlab` route reusing `processEvent` mapping (event type `issues` synthesized from `object_kind`) |
| `services/webhook-api/db/migrations/…_add_provider.sql` (new) | `provider text NOT NULL DEFAULT 'github'` on `github_events` (+ partial unique adjustments if needed) |
| `services/webhook-api/src/lib/store.ts` | Carry `provider` through insert/list/serialize |
| `services/core-api/src/modules/internal/routes.ts` | Accept `externalSource: 'gitlab'` (today it's hardcoded `'github'` in the upsert key + notify dedupe) |
| `services/core-api/prisma/schema.prisma` | `Project.gitlabRepoFullName String? @unique` beside `githubRepoFullName` (new migration) |
| `apps/web/src/app/projects/[id]/settings/page.tsx` | GitLab link field next to the GitHub one |
| `docs/CONTRACTS.md` §5 | New subsection: GitLab auth, mapping table (`opened→open` etc. from `object_attributes.action/state`), loop-prevention bot login env |

### Acceptance
Same five checks as Step 1, against a GitLab issue; plus: wrong
`X-Gitlab-Token` → 401 with no row stored (parity with the GitHub gate).

## Step 3 — Production readiness hardening 🔧 core slice done 2026-12-23

Shipped: `scripts/check-env.sh` audit (caught and rotated shared placeholder secrets in
the dev `.env` — all distinct random values now, GitHub secret preserved); boot-fail
verified for all four backends (each names its missing vars); README **Deploying** section
(prod builds, TLS/`wss://` termination, real SMTP swap, `pg_dump` backup, production
webhook path). Deferred pending owner decisions: real SMTP provider/host choice and any
containerized multi-service compose profile. `make smoke` re-run still required after the
next stack restart (ports were occupied by the owner's dev stack during this slice).

Goal: the config/secrets/observability posture you'd defend as "this could
run for a real small team", without pretending it's enterprise-grade.

### You provide
- Real values for production `.env` (distinct secrets per CONTRACTS §0 —
  generate with `openssl rand -hex 32`)
- A real SMTP provider credential set (any SMTP host/port/user/pass), or an
  explicit "keep Mailpit, dev-only" decision
- A host choice if deploying (single VM + reverse proxy recommended at this
  scale) — even "not deploying yet" is a valid answer; hardening still applies

### Files involved
| File | Change |
|---|---|
| `.env.example` | Already canonical; quoting rules noted (single-quote `$argon2id$…` hashes) |
| `docker-compose.yml` | Add app services behind profiles only if deploying via compose; `${POSTGRES_PASSWORD}` already interpolated |
| `services/core-api/src/config.ts`, `services/webhook-api/src/config.ts`, `services/job-queue/src/config.rs`, `services/ws-service/src/config.rs` | Audit required vars: boot must fail naming each missing one (already the pattern) |
| `apps/admin/src/lib/server/env.ts` | Same fail-closed rule for admin secrets |
| `scripts/smoke.mjs` | Secret-in-logs scan already asserts no configured secret value or issued token appears in any service log — reuse as the regression gate |
| `README.md` | New "Deploying" section: env table, TLS termination note (ws tickets over `wss://`), backup note (`pg_dump`), known limitations carried over from Phase 7 |
| `docker-compose.yml` healthchecks | Already present; verify `/readyz` reflects PG/Redis per service (CONTRACTS §0) |

### Acceptance
- `make smoke` still passes (it's the cross-service regression gate)
- Boot each service with one required var removed → fails by name, never boots half-configured
- Log scan over a full journey shows zero secret/token strings
- README deploy section executed verbatim from a clean checkout

### Explicitly out of scope (stated so nobody over-claims)
RS256 signing, transactional outbox, presence, multi-instance WS — all in the
README "Deferred" table with their re-entry triggers.

## Step 4 — UI/UX improvements ✅ done 2026-12-23

Shipped: sidebar shell with project navigation (web `providers.tsx`), dark mode
(`@custom-variant dark` + persisted toggle + pre-paint init script, dark surfaces across
pages), initials avatars (members list, issue assignees, comment authors, issue detail
meta rail), skeleton rows for issue lists, two-column issue page (thread + sticky
status/details rail), and the Settings **“Send test event”** button backed by
`POST /projects/:id/github/test-event` (owner-only, signs a synthetic delivery through
the real webhook ingress; optional `GITHUB_WEBHOOK_SECRET` on core-api). Linked-repo
pill shipped earlier under Step 1. Journeys + realtime Playwright specs pass against the
new UI (button renamed to “Add / invite” in specs).

Goal: the product feels like a tool a team would open daily. Ordered cheap → bigger.

### 4a. Quick polish (one session)
| File | Change |
|---|---|
| `apps/web/src/app/projects/[id]/page.tsx` | Linked-repo pill (GitHub icon + `owner/repo`, clickable) instead of grey text |
| `apps/web/src/app/projects/[id]/settings/page.tsx` | "Send test event" button → signed synthetic delivery via webhook-api pattern (needs a tiny BFF-less call: reuse the curl from `services/webhook-api/README.md`, or add an admin-only test endpoint — decide at build time) |
| `apps/web/src/components/IssueItem.tsx`, `apps/web/src/app/issues/[id]/page.tsx`, `apps/web/src/app/projects/[id]/members/page.tsx` | Initial avatars (`memberLabel()` helper already exists in `apps/web/src/lib/api.ts`) |
| `apps/web/src/components/states.tsx` | Reuse everywhere; add skeleton rows for issue lists |

### 4b. Layout + theme (bigger)
| File | Change |
|---|---|
| `apps/web/src/components/providers.tsx` | Sidebar shell (project nav) replacing the top-bar-only header; keep `RequireAuth` behavior identical |
| `apps/web/src/app/globals.css` | Tailwind 4 dark theme (`dark:` variant) + toggle persisted in a cookie |
| `apps/web/src/app/issues/[id]/page.tsx` | Two-column detail: main thread + right rail (assignee/status/reporter/external link card) |

### Acceptance (4a + 4b)
- Playwright journeys still pass (`pnpm --filter @devpulse/web run test:e2e`)
- No `dangerouslySetInnerHTML` anywhere (mirrored GitHub text stays inert — pinned by component test)
- Keyboard reachable: labels/focus states per `apps/web/CLAUDE.md`

## Step 5 — Scale for larger teams with many issues 🔧 core slice done 2026-12-23

Shipped: trigram GIN search indexes (measured on 10k issues: ~79ms → ~1.3ms for the
project-scoped `q` filter after ANALYZE); infinite-pagination UI for issue lists and
comment threads (cursor API already existed); bounded-concurrency (5) `notify_team`
SMTP fan-out; hourly terminal-job retention cleanup (`JOB_RETENTION_DAYS`, default 30);
shared Redis INCR/EXPIRE rate limiting in core-api (fail-open documented) with a
two-instance shared-limit test. Remaining: team/workspace layer above projects,
multi-instance load test (ws/core), and any capacity claims need that measured run —
none are claimed yet.

Goal: support a team/project with thousands of issues, hundreds of members,
and frequent comments/status changes without slow searches, notification
storms, or a single overloaded worker/websocket process.

Current limits to address:

| Area | Current state | Scaling work |
|---|---|---|
| Team membership | Per-project invitations **shipped**: owner invites by email — existing users join immediately, new emails get a 7-day single-use sign-up link via a `send_email` job; pending invitations can be listed/revoked | Evaluate a team/workspace layer above projects and default membership rules for larger orgs |
| Issue search | `q` filter uses case-insensitive substring matching | Add a trigram/GIN or full-text index and benchmark representative queries |
| Issue/comment lists | Cursor pagination exists in the API, but parts of the UI only show the first page | Add load-more/infinite pagination to comments and long lists |
| Notification fan-out | One job per recipient for comments; `notify_team` sends recipients sequentially | Consider bounded concurrent SMTP, notification preferences, and digest/batching for busy issues |
| Job volume | Completed jobs remain in the same table consulted by workers/admin | Add retention/archival or partitioning, and verify claim-query performance with large tables |
| Realtime | One in-memory WS hub per process; Redis fans events between processes | Load-test multiple ws instances; add shared presence/caching only if measured need appears |
| Rate limiting | Per-process in-memory windows | Move shared limits to Redis before running multiple API instances |

Relevant files:

- `services/core-api/prisma/schema.prisma` — indexes and any future team/workspace models
- `services/core-api/src/modules/issues/routes.ts` — filters/search/pagination behaviour
- `services/core-api/src/modules/projects/routes.ts` — membership management
- `services/job-queue/src/handlers/notify_team.rs` — recipient fan-out behaviour
- `services/job-queue/src/worker/mod.rs` and `services/job-queue/src/config.rs` — worker concurrency
- `services/ws-service/src/hub.rs` and `services/ws-service/src/redis_sub.rs` — room fan-out
- `services/core-api/src/lib/rateLimit.ts` — per-process limiter
- `apps/web/src/app/issues/[id]/page.tsx` — long comment threads

Acceptance is a measured load test, not a guessed capacity claim: generate a
dedicated test dataset (for example 10,000 issues, 100 users, and substantial
comment/job volume), record query/job/websocket timings, then optimize the
measured bottlenecks and repeat.

## Step 6 — Team-management parity (Phase A) 🔧 slices 1–2 + attachments shipped 2026-12-24

Goal: match the table-stakes team features of Linear/GitHub Projects/Jira
without their configuration complexity. Ordered by dependency:

1. ✅ **Storage + logging layers (slice 1, shipped):** core-api `src/storage/`
   repository boundary (member-role lookup + activity first; routes migrate
   incrementally), `src/lib/logger.ts` structured logger (LOG_LEVEL + secret
   redaction), and the persistent **activity/audit log** (`project_activity`
   table, transactional writes on project/member/invitation/issue/comment/
   GitHub-sync mutations, member-only `GET /projects/:id/activity`, web
   Activity page). CONTRACTS §0/§1 updated in the same commit.
2. ✅ **Roles/RBAC — project layer (slice 2, shipped):** `Role` enum extended
   (`owner/maintainer/member/commenter/viewer`, migration `20261224000001`);
   central permission matrix in `lib/authz.ts` (`ROLE_PERMISSIONS`,
   `requirePermission`/`hasPermission` — routes check permissions, resource
   rules layer on top); grant hierarchy (nobody grants/manages ≥ own rank,
   owner excepted); `PATCH /projects/:id/members/:userId` role-change with
   last-owner-demotion 409 inside the transaction (audited as
   `member.role_changed`); assignees must hold `issues.update`; web gating
   (role pickers/changers, settings for maintainers, read-only viewer/commenter
   surfaces). Per-person **platform-admin identities — shipped (slice 2b):**
   `platform_admins` store in core-api (`viewer/operator/platform_admin`),
   BFF role gates (viewer read-only, operator mutations, platform_admin admin
   management), append-only `admin_audit_events`, env admin demoted to
   bootstrap-only login until the first DB admin exists (seed via
   `PLATFORM_ADMIN_USERNAME/PASSWORD`). See CONTRACTS §6.
   **File/image storage (attachments) — shipped:** MinIO/S3 object storage
   behind core-api streaming; see the attachments slice note below.
3. **Workspace/team layer:** ✅ profiles + directory slice shipped (slice 3a):
   `User.title/timezone/status`, `PATCH /me/profile`, members directory shows
   title/timezone/availability + `openIssuesAssigned` workload. ✅ **Workspace
   model shipped (decisions: per-project visibility toggle; roles assigned by
   the grantor and propagated through the effective-role logic):**
   `Workspace`/`WorkspaceMember` (`owner|admin|member`, grant hierarchy like
   projects), `Project.visibility` (`private|workspace`) +
   creator-assigned `workspaceDefaultRole` (never owner); effective role =
   explicit project role, else max(assigned default, workspace-role floor) —
   every permission check picks it up via `requireMembership`. Workspace CRUD
   + member management APIs, workspace-visible project lists/members union
   (`source:"workspace"`), web create/settings controls. Also shipped:
   `packages/shared-types` — enum-style constants (`ROLE.OWNER`,
   `WORKSPACE_ROLE.ADMIN`, `USER_STATUS.*`, …) + rank tables shared by
   web/admin/core-api. Follow-ups: workspace pages/switcher UI, workspace
   invitations for new emails, moving projects between workspaces.
4. **Planning fields:** ✅ labels, priority, due dates shipped. Estimates,
   milestones, parent/sub-issues, richer configurable statuses → Step 7
   (7b/7c/7d).
5. **Views & collaboration:** ✅ @mentions + watchers, in-app notification
   inbox shipped. Board/saved views/bulk edit/digest → Step 7 (7a).
6. **Reports:** burndown/velocity/cycle-time/workload dashboards (product
   analytics in web; ops stats stay in admin) → Step 7 (7c/7f).

#### Attachments slice — MinIO object-storage plan (shipped; MinIO boot pending registry access)

**Goal:** attach files/images to issues (screenshots, logs, docs); avatars and
project files reuse the same layer later. **Decision:** Postgres stores
*metadata only*; bytes live in a **private** S3-compatible bucket — MinIO in
dev (compose `storage` profile, API :9000 / console :9001), any S3 in prod.
Never blobs in Postgres (backup bloat, slow queries), never a public bucket
or public URLs.

- **Data:** `attachments(id, project_id FK cascade, issue_id FK cascade,
  uploaded_by FK users, bucket, object_key unique, filename, content_type,
  size_bytes, sha256, created_at)` — issue attachments only in v1. Object key
  `projects/{projectId}/issues/{issueId}/{attachmentId}` (random ids, no user
  paths; filename is display-only, sanitized at upload). Activity rows
  `attachment.added|removed` with metadata `{attachmentId, issueId,
  issueNumber, sizeBytes, contentType}` — no filename (consistent with §1
  metadata rules).
- **API sketch (core-api, JWT; non-members 404):**
  `POST /projects/:id/issues/:issueId/attachments` (multipart,
  ≤ `MAX_ATTACHMENT_BYTES`, default 10 MiB) requires `comments.create`
  (commenters can attach screenshots; viewers cannot);
  `GET …/attachments` lists metadata (`issues.read`);
  `GET /attachments/:attachmentId/download` (`issues.read` on the parent
  project) streams bytes **through core-api after the permission check** with
  `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`;
  `DELETE /attachments/:attachmentId` for uploader/maintainer/owner.
  No browser→MinIO or presigned URLs in v1 (one auth point; revisit ≤60s
  presigned GET only if measured streaming bandwidth demands it).
- **Security/limits:** MIME allowlist decided in-slice (images
  png/jpeg/gif/webp, pdf, text/plain, .log, zip); oversize/wrong-type →
  `400 VALIDATION_ERROR` (stays inside the CONTRACTS error map); download
  always `attachment` + `nosniff` so stored content can never execute inline;
  per-project quotas and AV scanning deferred (stated limitations); bucket
  private (`anonymous=none`), versioning recommended in prod; app credentials
  least-privilege (Put/Get/Delete on the one bucket prefix only — never the
  MinIO root user at runtime); root credentials dev-only.
- **Dev provisioning (shipped, boot unverified in sandbox):** compose
  `minio` service under profile `storage` — image
  `quay.io/minio/minio:latest` (MinIO removed its Docker Hub repo in 2025;
  consider pinning a release tag once pulled successfully — Quay egress was
  blocked (401) in the authoring sandbox, so the boot/init run is pending on
  a machine with registry access), ports 9000/9001, `miniodata` volume.
  `./scripts/minio-init.sh` starts it and creates the private bucket
  `devpulse-attachments` via `mc` (app boot never needs admin rights). Local
  `.env` gained matching `STORAGE_*` values (dev root creds; prod uses
  scoped S3 credentials). Env:
  `STORAGE_ENDPOINT/BUCKET/ACCESS_KEY/SECRET_KEY/REGION/FORCE_PATH_STYLE`,
  `MAX_ATTACHMENT_BYTES`; prod points the endpoint at S3 (path-style off).
- **Acceptance (future slice):** RBAC matrix tests (viewer upload 403 but
  download ✓; commenter upload ✓ issue-edit ✗; cross-project attachment id
  404; delete by non-uploader member 403), oversize/type 400s, object not
  publicly listable, activity rows written, upload→download byte-identical
  smoke journey, CONTRACTS updated in the same commit.

**Centralized logging v2 (shipped):** dev.mjs tees all service output into
rotated central files under `logs/`; the new log-service (:4400) tails them
into a daily-partitioned Postgres `service_logs` index (dedupe + persisted
offsets) and uploads rotated files gzipped to the S3/MinIO `devpulse-logs`
archive bucket. Heavy work (S3 backlog burst, retention partition drops,
ANALYZE) runs only in the quiet window (`LOG_QUIET_WINDOW`, default
02:00–05:00, once per night); peak uploads are throttled. Query via
`GET /logs` with `ADMIN_INTERNAL_TOKEN` (curl/ops — no admin BFF endpoint by
design). Full contract: CONTRACTS §7. Open follow-ups: MinIO pull/boot
verification needs registry access (Quay egress was blocked in the authoring
sandbox); stdout-shipping replaces file-tailing in multi-container prod.

**Notifications + watchers + mentions (shipped):** issue watchers (self-service
watch/unwatch, reporter/assignee auto-watch), `@email` comment mentions resolved
to project members, and a transactional in-app inbox (`notifications` table;
assigned/status_changed/commented/mentioned/updated types; GitHub-sync updates
notify watchers). Emails unchanged — mentions/watchers are inbox-only in v1.
Web: watch toggle + watcher list on the issue page, header unread badge,
`/notifications` page with mark-read/read-all.

**Planning fields (shipped):** per-project labels (CRUD, member-create /
maintainer-delete), issue `priority` (none|low|medium|high|urgent), `dueDate`
(ISO instant), list filters (priority/label/dueBefore), web pills + create/edit
forms + settings label management.

**Presence / online status (shipped):** derived from `users.last_seen_at`
freshness (90s window; manual profile `status` stays independent). Web
heartbeats every 30s while a project room is open and on ws-ticket issuance;
ws-service broadcasts room `presence` frames on subscribe/last-leave and
reports first/last connection to core-api (`POST /internal/v1/presence`,
`WS_INTERNAL_TOKEN`). Members page shows an online dot; membership changes
take effect as before (presence follows the documented mid-session rule).

**Platform-admin identities (2b, shipped):** see slice 2 note above and
CONTRACTS §6. Workspace hierarchy + shared-types package shipped after it
(see slice 3 note above): per-project visibility toggle, grantor-assigned
roles propagated through effective-role authz, `packages/shared-types`
enum constants (`ROLE.*` etc.).

Acceptance per slice: CONTRACTS updated in the same commit, authz-matrix tests
for every new role/route cell, existing suites green.

## Step 7 — Competitor-parity slices (from docs/FEATURE-MATRIX.md)

Researched 2026-12-24 against Plane, Orbit, Veqsio, Devlane, It's a Plan,
Forgejo/Gitea (full inventory + DevPulse status per feature:
`docs/FEATURE-MATRIX.md`). Slices are ordered by value-per-risk against the
current architecture (stateless core-api, WS rooms, job queue, contracts in
`docs/CONTRACTS.md`). Every slice: CONTRACTS updated in the same commit,
authz-matrix tests for every new role/route cell, existing suites green.

7. **7a. Board view + saved views ◐ core shipped 2026-12-24** (`SavedView`
   model + CRUD with shared flag, list/board toggle, drag-to-move; swimlanes/
   WIP limits/quick filters, view grouping/per-person ordering, bulk edit,
   quick actions, and the share toggle UI remain as 7a follow-ups):
   Kanban
   board (drag between statuses → existing PATCH issue; swimlanes by
   assignee/label, quick filters, WIP limits), saved views
   (named filter/sort/group/visible-field sets persisted per
   user/project, shareable
   with project/workspace members, 2-level grouping, per-person ordering),
   bulk edit (status/assignee/labels), quick actions (assign-to-me etc.).
   Acceptance: board works for all roles per matrix (viewer read-only),
   saved views private by default (explicit sharing), board moves
   keyboard-operable (menu fallback), realtime invalidation still
   refetches correctly.
8. **7b. Estimates + issue relations ✅ shipped 2026-12-24** (`estimate`,
   `parentId` depth≤3, reviewers, typed links with blocks-cycle guard;
   web: issue-page controls + links panel): `estimate` (story points, nullable
   int) on Issue; multiple reviewers (join table, assignee stays canonical);
   sub-issues via `parentId` (same project, cycle-safe,
   depth-limited); typed links (blocks/blocks-by/relates/duplicates) as a
   join table with both-direction reads. Shared enums via
   `packages/shared-types` (`ISSUE_LINK_TYPE.*`).
   Acceptance: parent/child + link CRUD under the existing permission
   matrix (issues.read/update), cross-project links impossible.
9. **7c. Cycles + milestones ✅ shipped 2026-12-24** (CRUD, progress,
   burndown snapshot endpoint, complete-with-carryover, issue
   cycle/milestone assignment, web panels; modules still conditional):
   `Cycle` (project, start/end, completedAt)
   with issues assigned to at most one active cycle; burndown endpoint
   (remaining vs. total over time, computed from existence/status — no
   history table in v1); `Milestone` (project goal + due date, linked
   issues roll up); completing a cycle offers carryover of unfinished
   issues into the next cycle. Modules only if cycles feel insufficient.
   Acceptance: cycle progress matches issue states at completion time;
   non-members 404; cycle CRUD gated maintainer+.
10. **7d. Custom fields + issue types ✅ shipped 2026-12-24** (presets seeded,
    per-kind server validation, required-on-type-change enforced, field
    delete scrubs values; configurable statuses/categories/resolutions
    remain deferred below): (typed field defs per project and
    issue type — bug/story/task with icon + applicable fields: text/number/
    date/select/multi-select/user/checkbox/URL; values validated server-side, stored
    JSONB; switching an issue's type shows a preview — fields the new type
    lacks are called out before applying; screen schemes deferred with
    the workflow designer below) — and, only
    with an explicit contract change, configurable per-project statuses
    replacing the fixed enum (incl. status categories + close resolutions;
    migration of existing statuses, WS/event payloads unchanged in shape).
    Keep statuses fixed unless needed.
11. **7e. Docs/pages ✅ shipped 2026-12-24** (project+workspace scopes, tree,
    revisions/restore, locks, comments+mentions, convert-to-issue, web
    list/editor; notes-board canvas + HTML pages remain deferred): workspace/project Markdown pages (tree + collections,
    private/workspace visibility reusing project visibility rules, role-gated
    restrictions and locked pages, embedded attachment files), comments reuse
    the mention/watcher machinery where sensible, revision history,
    note→work-item conversion. Notes boards (sticky canvas) as a stretch;
    self-contained HTML pages deferred (rarely requested, publishing risk).
12. **7f. Reports in web ✅ shipped 2026-12-24** (`GET /projects/:id/reports/overview`
    + reports page widgets: status/velocity/cycle-time, workload + priority/
    type/label pivots, blockers, churn, cumulative flow, burndown sparkline,
    epic rollups, cycle/milestone scoping): project analytics from existing data — burndown
    + burnup with ETA projection (needs 7c), velocity, cycle time +
    time-in-status + issue age (from activity log), workload/blockers by
    assignee (directory already aggregates open counts; blockers from 7b
    links), throughput, cumulative flow, churn, epic report, pivot-style
    breakdowns, activity pulse, sprint/control-chart variants;
    gadget-style widgets on a configurable
    default landing dashboard.
    Ops stats stay in admin (§6); these are member-facing product charts.
13. **7g. Templates, recurring issues, automation rules ✅ shipped 2026-12-24**
    (issue templates + instantiate + copy-settings/create-from-template,
    recurring rules with slot-idempotent 60s scheduler, sync rules engine
    with run log, typing indicators, settings UI): issue/project
    templates (incl. preset software/kanban/bug-tracking types and
    copy-settings-from-a-project); recurring issues via job-queue schedules (idempotent per
    slot); a rules engine (trigger → conditions → actions, e.g.
    auto-assign on state move, auto-archive stale issues) executed by
    job-queue handlers with an execution log. Typing indicators ride along
    here if cheap (WS presence-channel extension). Approvals only if a
    real use case appears.
14. **7h. Outbound integrations ✅ shipped 2026-12-24** (PATs with read/write
    scopes, outgoing webhooks + delivery log + backoff sweep, generic +
    Sentry-shaped inbound hooks with idempotency, PR↔issue linking with
    closing-keyword auto-done, settings/members/issue-page UI; **two-way
    GitHub comment sync deferred** — needs a GitHub token/App decision and
    outbound comment jobs, trigger = first team needing DevPulse→GitHub
    comments; **OpenAPI generation deferred** — needs a spec-tooling
    decision, trigger = first external API consumer): per-project outgoing webhooks (HMAC,
    retries, delivery log — job-queue producer), generic inbound webhooks
    (external systems create/comment issues with per-project secrets,
    dedup keys, rate/size limits — modeled on the GitHub webhook route),
    scoped API tokens/PATs
    for the REST API (per-token scopes + rate limits; Zapier/Make/n8n
    connect through these + webhooks), Slack/Teams/Discord/Mattermost
    notification targets (Slack member-sync as stretch), PR↔issue
    linking from GitHub PR webhook events (state moves on merge), git
    integration depth (smart commits like `KEY-42 #done`, branch-from-issue,
    commit/build status surfaced on the issue, release notes from a
    milestone), a ready-made Sentry inbound source, generated OpenAPI
    reference docs for the token API, and —
    as an explicit contract change — two-way GitHub comment sync.
    Acceptance: webhook secrecy/SSRF guards tested; tokens scoped +
    expiring, never loggable.
15. **7i. Identity upgrades ✅ shipped 2026-12-24** (email OTP login with
    uniform responses + rate limits; GitHub/Google OAuth config-gated with
    link-by-verified-email + invite carry-through, stub-tested; passkeys,
    generic OIDC issuers, and SCIM deferred with triggers below): OAuth (Google/GitHub), email OTP, then OIDC
    SSO + SCIM provisioning + LDAP if teams ask; passkeys last; guest
    invites ride the viewer/commenter baselines (no separate guest role).
    Password flow stays (optional when OTP/passkey enabled).
16. **7j. Import/export ✅ shipped 2026-12-24** (CSV export; CSV + Plane/
    Linear/Trello/Asana/ClickUp JSON preview/commit pipeline; Redmine API
    preview/commit; Confluence/XWiki wiki→pages text extraction; settings
    UI. Jira live/XML remains on-demand): CSV import/export first (column-mapped, preview),
    then Plane/Linear/Trello/Asana/ClickUp-shaped JSON importers, Redmine
    API and Confluence/XWiki wiki import (Jira wiki markup converted to
    Markdown on import); Jira live/XML import only on demand.
17. **7k. AI/MCP ✅ shipped 2026-12-24** (JSON-RPC MCP tools over JWT/PAT
    with per-tool permission + PAT-scope enforcement; similar-issues
    endpoint + create-form hints; agent autonomy/summaries remain deferred
    per triggers below): MCP server over the existing authenticated API/scoped
    tokens (agent never exceeds the author's permissions), similar-issue
    suggestions from Postgres full-text (no model required). Agent-runner
    autonomy (run logs, cost tracking, agent chat, schedules beyond
    mentions, agent tool catalogs) is out of scope until 7h tokens exist.
18. **7l. i18n (Arabic + English only) + polish ✅ shipped 2026-12-24**
    (notification prefs + quiet hours gating inbox/email, daily/weekly
    digest sweep, EN/AR locale provider with RTL + shell/login coverage
    and prefs UI; browser push remains deferred): string extraction with
    **en/ar locales only** in web (admin follows) — no other locales;
    RTL-aware layout is part of the slice (logical CSS properties,
    `dir` switching, Arabic-font-safe spacing), daily/weekly digest job,
    per-event notification preferences + quiet hours (email and inbox);
    browser push deferred until there is a mobile/PWA story.
19. **7m. Parity leftovers ✅ shipped 2026-12-24** (issue keys, votes,
    threaded comments, revisions, clone/move, components/versions/releases,
    share links, workspace invites + activity feed, global search +
    autocomplete, avatars, table/calendar/timeline/standup views, marked+
    DOMPurify editor preview + paste-images, per-issue viewing presence,
    Cmd-K palette + g-nav, relative timestamps, terminology + archive;
    swimlanes/WIP limits/view-grouping from 7a remain follow-ups):
    table + timeline/
    Gantt (drag-reschedule) + calendar views and a standup preset on 7a; shared Markdown rich-text
    editor (task lists, code blocks, paste tables/images) for issues,
    comments, and 7e docs; threaded comment replies; votes/reactions;
    project archive/restore (`archivedAt`, excluded from lists/search);
    per-issue presence ("also viewing") extending the presence frames;
    workspace project-updates/health feed; releases page + components/
    fix-affects versions (with 7c milestones); uploaded profile pictures
    (attachment storage, ≤2MB images; same pipeline gives issue-attachment
    thumbnails); clone issue + move-between-projects with field/status
    checks; per-project issue keys (`ABC-123` — project-assigned prefix,
    numeric id stays canonical); workspace email invitations for new
    emails (pending-invite flow reusing project invitations); issue peek
    preview + copy-as-prompt; description version history (diff/restore);
    global search polish (full-text ranking, JQL-lite with field
    autocomplete, relation functions like blockedBy/subtasksOf, relative
    dates; favourites = saved views); table polish (resizable columns,
    remembered per-table preferences); terminology option
    (issue/work item/ticket);
    public share links (signed, expiring, read-only — own authz review +
    tests before any UI); keyboard-first Cmd-K palette with `g`-nav and
    single-key actions; relative timestamps (comments/activity);
    workspace-level activity feed (stretch).
    Coverage audits 2026-12-24 (×4, incl. atomic sub-item pass): every FEATURE-MATRIX §1 bullet and
    §2 row now maps to a slice 7a–7m, a shipped item, or an explicit
    deferral/non-goal below.

**Saved for later (backlog, in this order — not dropped):**
1. **Timesheets ✅ shipped 2026-12-24** (worklog entries, week grid UI with
   shadcn/ui Button/Input/Table + date-fns + lucide, submit/approve/lock
   lifecycle, pending queue, project timesheet report; billable rates and
   planned-vs-actual utilisation remain follow-ups): smallest; needs only issues/users (+7b estimates for
   planned-vs-actual). Time entries, weekly grid, submit/approve/lock,
   billable rates, utilisation reports.
2. **Service desk ✅ shipped 2026-12-24** (one desk/project, public portal
   with per-ticket hashed tokens + emailed links, request types with form
   fields, agent queue with SLA breach stamping + `sla.breached` webhook,
   internal notes hidden from portal, public portal pages + queue UI;
   business-calendar SLA pauses, inbound-email channel, and CSAT remain
   follow-ups): customer portal, request forms, queues, SLA engine
   on business calendars, inbound email, CSAT. Second permission model
   (customers ≠ team members); unlocks ITSM.
3. **ITSM ✅ shipped 2026-12-24** (incident overlays with impact×urgency →
   priority + MTTA/MTTR/SLA-breach report, problems/known-errors with
   incident links, changes with CAB approvals/scheduling/calendar/PIR,
   ITSM web page with shadcn primitives; multi-approver CAB quorum remains
   a follow-up): only after service desk: incidents (impact×urgency, MTTA),
   problems/known-errors, changes (risk, CAB approvals, change calendar,
   post-implementation review), MTTR/breach reports.
4. **Plans ✅ shipped 2026-12-24** (cross-project plans with dated issue
   items, workspace/creator/linked-project access model, dependency-based
   auto-schedule over `blocks` links, weekly capacity buckets from
   estimates, what-if scenarios with copied items + own capacity/dates,
   /plans list + detail web pages; capacity-aware leveling/auto-schedule
   remains a follow-up): cross-project roadmaps with capacity, what-if
   scenarios, auto-schedule. Needs 7b estimates + 7c cycles + dependency links.
5. **CMDB/assets ✅ shipped 2026-12-24** (project asset types with field
   schemas validating attributes, assets CRUD, dependency graph with
   cycle guard + BFS impact query incl. affected issues, CSV/JSON import
   upserting by name with preview, asset↔issue links, assets web page;
   field-schema editing UI beyond name-only create remains a follow-up):
   asset schemas, dependency graph + impact queries,
   CSV/JSON import, asset↔issue links. Valuable mainly for IT-ops teams.
6. **Plugins ✅ shipped 2026-12-24** (strict manifests — code/entry fields
   rejected, no server-side execution by design; HMAC-signed events via
   mirrored webhook subscriptions reusing the 7h delivery pipeline with
   secret-once/rotate; `dp_plg_` scoped tokens capped by the manifest,
   project-pinned and scope-gated in the auth hook; sandboxed iframe
   panels on the issue page; Settings UI for install/tokens; workspace-
   level plugins remain a follow-up): manifest, signed webhook events,
   scoped tokens, sandboxed panels. Needs 7h webhooks/tokens first; most
   security-sensitive item.
7. **Code hosting ✅ shipped 2026-12-24** (integration only, no forge built:
   opt-in Forgejo compose profile, `Project.forgeRepoFullName` link,
   webhook-api `/webhooks/forgejo` sharing the §5 normative intake with
   Forgejo/Gitea headers + synthesized external ids, source-aware core
   sync for issues + PR linking/closing, Settings field + header pill):
   do **not** build; self-host Forgejo/Gitea alongside
   and integrate via 7h webhooks/PR linking. Building a git forge is a
   separate product.

**Explicit non-goals (unless product decides otherwise):** template
marketplace/gallery, Jira-compatible REST API, public forms/help portal
(as standalone growth features; public *share links* are in 7m). These
exist in Veqsio/Plane tiers but are a different product.

**Deferred with triggers (not silently dropped):** visual workflow
designer (transitions/conditions/validators/post-functions/screens/
governance) — revisit only if 7d custom
statuses ship and a team needs gated transitions; worklogs/time-tracking
reports — revisit if estimates (7b) prove insufficient; approvals —
revisit on a concrete multi-approver use case; per-project SMTP schemes —
revisit with 7h if teams need per-project mail routing; AI summaries/triage —
after 7k MCP/tokens, suggestions never auto-applied; passkeys — revisit
when a team asks for phishing-resistant login (needs RP/browser testing
infra); generic OIDC issuers + SCIM/LDAP provisioning — revisit on the
first enterprise-IdP requirement (Google/GitHub OAuth shipped in 7i);
one-command
installer / multi-node HA / metrics endpoint / Prometheus-Grafana-
OpenTelemetry stack / tested backup-restore drills / instance-settings
console (mail, storage limits, auth) / Kubernetes manifests + AIO image —
ops track under Step 3 follow-ups, not product features.

## How to start each step

1. Say the step number ("start step 1").
2. I'll re-read the listed files, confirm or amend this plan inline, implement
   with tests first for anything security-shaped (HMAC/token paths),
   run the acceptance checks, and commit per step.
3. Steps 1 and 2 need your inputs (repo, tunnel, token) — you'll get exact
   instructions at that point, nothing to prepare before then.
