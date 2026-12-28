# Contracts (source of truth)

> Any change to this file is a contract change: make it explicitly, in the same commit
> as the code that depends on it (root CLAUDE.md rule).

## 0. Cross-cutting

- **Health:** every backend service exposes unauthenticated `GET /healthz` → `{ "status": "ok" }`
  (liveness only, no dependency checks) and `GET /readyz` → `{ "status": "ok"|"error", "checks": {...} }`
  with per-service relevant dependencies only (core-api: Postgres+Redis; job-queue: Postgres;
  ws-service: Redis; webhook-api: Postgres), 5s timeout, 503 when a dependency is down.
  Next apps: liveness only. Admin health cards call these via the BFF (§6).
  Which checks gate `/readyz` is env-selectable per service via `READYZ_CHECKS`
  (comma list of that service's dependencies, or `none`; default all; invalid
  values fail at boot). With `NODE_ENV=production`, services also refuse
  placeholder/short (<16 chars) secrets and non-https origins at boot (§7/DEPLOY).
- **Env vars:** the canonical list is `.env.example` at repo root. Every service fails fast at boot,
  naming the missing variable, if a required var is empty/unset. Secrets are distinct values, never reused:
  `JWT_SECRET`, `WS_INTERNAL_TOKEN`, `WEBHOOK_INTERNAL_TOKEN`, `ADMIN_INTERNAL_TOKEN`,
  `GITHUB_WEBHOOK_SECRET`, `ADMIN_SESSION_SECRET`.
- **Internal tokens (least privilege, constant-time compared; empty env secret fails closed):**
  `WS_INTERNAL_TOKEN` — ws-service → core-api membership lookup + presence reports only.
  `WEBHOOK_INTERNAL_TOKEN` — webhook-api → core-api issues-sync only.
  `ADMIN_INTERNAL_TOKEN` — admin BFF → job-queue status/retry + webhook-api events + core-api platform-admin auth/audit (§6) only.
  Internal routes are **not** under `/api/v1`. A compromise of one caller grants only its own routes.
- **Object storage (attachments):** `STORAGE_ENDPOINT`/`STORAGE_BUCKET`/`STORAGE_ACCESS_KEY`/
  `STORAGE_SECRET_KEY`/`STORAGE_REGION`/`STORAGE_FORCE_PATH_STYLE` (MinIO dev / S3 prod) +
  `MAX_ATTACHMENT_BYTES` (default 10 MiB). All-or-nothing: unset → attachment endpoints fail
  closed `500 INTERNAL` (core still boots; same pattern as the optional GitHub test secret).
- **Logging:** structured JSON, `LOG_LEVEL` env. Never log: `Authorization`, `Cookie`/`Set-Cookie`,
  any internal token, `X-Hub-Signature-256`, passwords, raw tokens/tickets, WS URLs (they contain
  tickets), email bodies, webhook payload bodies. `last_error`/`error` columns store redacted
  operational summaries only, ≤500 chars. Correlate with `request_id`/`job_id`/`delivery_id` across services.
  core-api enforces this via its logging layer (`src/lib/logger.ts`: level filter + recursive
  redaction of secret-shaped keys). Audit-grade history is the activity log (§1), written
  transactionally through the storage layer (`src/storage/`); routes read/write feature tables
  via that layer incrementally (authz + activity first).
- **Errors:** `{ "error": { "code": "...", "message": "...", "details"?: any } }` with mapping
  `VALIDATION_ERROR→400, UNAUTHORIZED→401, FORBIDDEN→403, NOT_FOUND→404, CONFLICT→409, RATE_LIMITED→429, INTERNAL→500`.
  Validation `details` = `[{path, message}]` (zod issues, no stack traces). Login: unknown email and
  wrong password both → `401 "Invalid credentials"` (uniform message). Duplicate register email → `409`.
- **Pagination:** cursor = opaque `base64url(JSON {createdAt, id)})`; fetch `limit+1` to compute `nextCursor`.
  `limit` default 25, range 1–100, out-of-range → `400 VALIDATION_ERROR`; tampered cursor → `400`.
  Response `{ items: [], nextCursor: string|null }`. Orders: issues `created_at DESC, id DESC`;
  comments `created_at ASC, id ASC`; jobs `created_at DESC, id DESC` (filtered views are snapshots —
  rows may move between pages as jobs change state; documented); webhook events `received_at DESC, id DESC`.
- **Rate limiting:** login ≤5/min per IP+account, register ≤5/min per IP, refresh ≤30/min per token
  family → 429 `RATE_LIMITED`. Webhook: max body 1MB (rejected before HMAC), ≤600 req/min/IP.
  WS: ≤30 connects/min/IP, ≤10 subscribes/min/connection. Admin login ≤5/min/IP.
  The Redis limiter degrades to per-instance in-memory limits on Redis errors (never unlimited).
  API responses carry hardening headers (`x-content-type-options: nosniff`, `x-frame-options: DENY`,
  `referrer-policy: no-referrer`, `cache-control: no-store` on `/api/*`) via `onSend` hooks.
- **Graceful shutdown (all services):** on SIGTERM/SIGINT stop accepting/claiming, drain in-flight
  (10s HTTP, 30s job-queue handlers), then exit. Part of each service's phase exit gate.

## 1. core-api REST — base `/api/v1`

Validation bounds (zod): password 12–128 chars, name ≤100, project name ≤100,
issue title ≤200, description ≤10,000, comment ≤5,000, `q` ≤100; unknown fields rejected.
PATCH endpoints are allowlists: issue PATCH cannot change `projectId`/`reporterId`/`number`/`external*`;
project PATCH (owner) may change `name`/`githubRepoFullName` only.

Auth: `Authorization: Bearer <access JWT>` (15 min). JWT: HS256 pinned (reject other `alg`),
claims `{ sub, iss:"core-api", aud:"core-api", typ:"access", jti, iat, exp }` — **no `email` claim**
(PII the WS service doesn't need; `/me` reads the DB by `sub`).
Passwords: argon2id (m=19MiB, t=2, p=1), rejected >128 chars before hashing (DoS guard).
Shared-HS256 limitation (stated, not hidden): `aud`/`typ` separation means a ws-service host
compromise can still forge signatures with the shared secret; RS256 (core signs, ws verifies with
public key only) is the documented upgrade path, out of scope for v1.
OAuth config (optional, fail-closed per provider): `GITHUB_OAUTH_CLIENT_ID/SECRET`, `GOOGLE_OAUTH_CLIENT_ID/SECRET`, `CORE_PUBLIC_URL` (redirect URIs are `$CORE_PUBLIC_URL/api/v1/auth/oauth/<provider>/callback`). OAuth users get an unusable random password; identities live in `oauth_identities`. Passwordless sign-in (OTP/OAuth) coexists with password login; passkeys, generic OIDC issuers, and SCIM are deferred (ROADMAP 7i triggers).
Refresh token: opaque random, cookie `dp_refresh` (`HttpOnly; Path=/api/v1/auth; Max-Age=604800;
SameSite=Lax; Secure` outside localhost), 7 days, SHA-256-hashed at rest. Model:
`refresh_tokens(id, user_id, family_id, token_hash, replaced_by_id|null, consumed_at|null, revoked_at|null, expires_at, created_at)`.
Rotated on every use. Reuse rules: reuse **≤10s** after consumption = concurrent-refresh race →
issue a successor, do **not** revoke the family; reuse **>10s** → revoke the whole family + 401.
Refresh/logout are cookie-auth POSTs requiring a same-site `Origin` check (CSRF).
core-api CORS: allowlist `WEB_ORIGIN` (default `http://localhost:3000`) with `credentials:true`;
never wildcard-with-credentials.
`POST /auth/ws-ticket` (access-authenticated) → `{ ticket, expiresAt }`: a 60s, single-use JWT
`{ sub, iss:"core-api", aud:"ws-service", typ:"ws-ticket", jti, iat, exp }`. ws-service accepts it
in `?ticket=` (§4) and consumes `jti` single-use via Redis `SET NX EX 60`.

### Authorization matrix (normative)

Non-members always get **404** on any project-scoped resource (no ID enumeration), including
unknown project vs non-member on internal membership lookup (deliberately indistinguishable).

| Operation | non-member | viewer | commenter | member | maintainer | owner |
|---|---|---|---|---|---|---|
| GET project, list members, GET activity | 404 | ✓ | ✓ | ✓ | ✓ | ✓ |
| GET issues/comments | 404 | ✓ | ✓ | ✓ | ✓ | ✓ |
| POST issues, PATCH issue | 404 | ✗ 403 | ✗ 403 | ✓ | ✓ | ✓ |
| DELETE issue | 404 | ✗ 403 | ✗ 403 | reporter or assignee | ✓ | ✓ |
| POST comments | 404 | ✗ 403 | ✓ | ✓ | ✓ | ✓ |
| DELETE comment | 404 | ✗ 403 | author | author | ✓ | ✓ |
| PATCH project (incl. `githubRepoFullName`, GitHub test-event) | 404 | ✗ 403 | ✗ 403 | ✗ 403 | ✓ | ✓ |
| DELETE project | 404 | ✗ 403 | ✗ 403 | ✗ 403 | ✗ 403 | ✓ |
| Members/invitations manage, role change | 404 | ✗ 403 | ✗ 403 | ✗ 403 | ✓ below own rank | ✓ |

Permissions (not raw roles) gate every route: central matrix `ROLE_PERMISSIONS` in `lib/authz.ts` (`requirePermission`/`hasPermission`); resource rules (reporter/assignee/author) layer on top. **Grant hierarchy:** nobody grants/manages a role at or above their own rank (owner excepted); owners cannot be removed (409); demoting the last owner is 409 (checked in the role-change transaction). Assignees must hold `issues.update` (owner/maintainer/member).

User: `{id, email, name, title|null, timezone (IANA, default UTC), status: available|busy|away|focus, notificationPrefs: {assigned?,commented?,mentioned?,status_changed?,updated?,digest?: off|daily|weekly,quietStart?: "HH:MM"|null,quietEnd?: "HH:MM"|null}, online, lastSeenAt|null, createdAt, updatedAt}` — per-type toggles gate BOTH inbox rows and email jobs; quiet hours (user timezone, wraps midnight) gate email only (inbox still records). Digests: a 15-minute core sweep emails unread summaries at/after 08:00 local per daily/ISO-week slot (idempotent via `lastDigestAt` + dedupe key). Web i18n ships **Arabic + English only** (RTL-aware `dir` switching; remaining untranslated strings fall back to English incrementally).
ProjectMember: `{projectId, userId, role: owner|maintainer|member|commenter|viewer, user: {id,email,name,title,timezone,status,online,lastSeenAt}|null}` — `user` is an additive display summary (web pickers/directory); null only on legacy rows. Members-list items additionally carry `openIssuesAssigned` (count of not-done issues assigned in that project).
SavedView: `{id, projectId, userId, name, query: {status?, priority?, labelId?, assigneeId?, q?}, shared, createdAt, updatedAt}` — query is validated against the same filter fields as the issues list (unknown keys 400). Views are owner-managed; `shared:true` makes a view visible read-only to all project members. Board view (web) is three status columns over the same list filters; drag-move is a status PATCH under the existing `issues.update` permission (keyboard path: issue page status control).
Presence: `{userId, online, status, lastSeenAt|null}` — online is derived, never stored: `lastSeenAt` within 90s (`PRESENCE_WINDOW_MS`, `lib/presence.ts`). `lastSeenAt` is touched by ws-ticket issuance, the web heartbeat (`POST /me/presence` every 30s while a project room is open), and ws-service first-connection reports; ws-service last-connection close clears it via `POST /internal/v1/presence {userId, online}` (`WS_INTERNAL_TOKEN`), so disconnects read offline immediately. Manual `status` (profile availability) is independent of presence.
Activity: `{id, type, actorId|null, subjectType|null, subjectId|null, metadata, createdAt, actor:{id,email,name}|null}` — `actor:null` = system (GitHub sync). Types: `project.created|updated`, `member.added|removed|role_changed`, `invitation.created|revoked`, `issue.created|updated|deleted`, `comment.created|deleted`, `attachment.added|removed`, `cycle.created|completed`, `milestone.created|completed`, `page.created|updated`. `metadata` = ids/enums/counts only (never emails, tokens or bodies); written in the mutation's transaction via the storage layer (`recordActivity`). Project deletion cascades activity; issue/comment activity outlives its subject row.
Attachment: `{id, projectId, issueId, uploadedById, filename, contentType, sizeBytes, sha256, createdAt}` — `bucket`/`objectKey` never exposed. Bytes live in the private object-storage bucket; upload writes the object first, then metadata+activity in one tx (DB failure deletes the object again). Download streams via core-api (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`).
Invitation: `{id, projectId, email, role, invitedById, expiresAt, createdAt, updatedAt}` — the raw token is never stored or returned; only its SHA-256 hash is kept (`tokenHash` column, internal). Tokens are 32 random bytes, 7-day expiry, single-use (accepted/revoked/expired tokens reject at register and at `/invitations/accept`; email must match). One pending invitation per `(projectId, email)`; re-inviting rotates the token and re-queues the email.
Comment: `{id, issueId, authorId, body, mentions: userId[], createdAt, updatedAt}` — mentions are `@email` tokens in the body resolved to current project members at creation (non-members/self-mentions inbox-excluded; self-mention rows may still be recorded). Notification: `{id, type: assigned|status_changed|commented|mentioned|updated, projectId, issueId|null, actorId|null, issueNumber|null, message, readAt|null, createdAt, actor:{id,email,name}|null}` — written in the mutation's tx (storage layer); emails are unchanged (mentions/watchers get inbox only in v1). Watchers: reporter + assignee auto-watch; any member may watch/unwatch self.

| Method | Path | Notes |
|---|---|---|
| POST | /auth/register | {email,password,name,inviteToken?} → user + tokens; valid inviteToken for this email also joins that project (membership created + invitation accepted in same tx) |
| POST | /auth/login | |
| POST | /auth/refresh | rotates refresh token; client must single-flight (web CLAUDE) |
| POST | /auth/logout | revokes refresh family, clears cookie |
| POST | /auth/ws-ticket | → 60s single-use WS ticket (above) |
| POST | /auth/otp/request | `{email}` → always `{sent:true}` (no enumeration); existing users get a 6-digit code by email (10min, SHA-256 at rest, ≤5 req/min) |
| POST | /auth/otp/verify | `{email,code}` → tokens like login; wrong/expired/consumed → uniform 401, attempts capped at 5 |
| GET | /auth/oauth/:provider/start | GitHub/Google (config-gated): creates single-use state (10min, optional `inviteToken`), 302 to provider; unconfigured → redirect `/login?error=oauth_unavailable` |
| GET | /auth/oauth/:provider/callback | validates state (single-use), exchanges code, requires verified email (GitHub primary-verified; Google `email_verified`); links by identity, then by verified email, else creates user (+invitation accept when carried); sets refresh cookie, 302 → web root; failures redirect `/login?error=oauth_failed` |
| GET | /me | |
| PATCH | /me/profile | own profile only: `{name?, title?\|null, timezone?, status?, notificationPrefs?}` strict; timezone IANA-validated; empty title clears to null; prefs merge per-key |
| POST | /me/presence | own heartbeat: `{}` strict, same-origin; touches `lastSeenAt` → `{userId, online:true, status, lastSeenAt}` |
| GET | /projects/:id/presence | members only (non-members 404, `project.read`); member presence snapshot `{items:[{userId,online,status,lastSeenAt}]}` |
| GET/POST | /projects | list = projects visible to me (explicit member, or workspace-visible in my workspaces); POST accepts optional `githubRepoFullName`, `workspaceId` (404 if not my workspace), `visibility`, `workspaceDefaultRole` (creator-assigned baseline, never owner) |
| GET/PATCH/DELETE | /projects/:id | role-checked per matrix |
| GET | /projects/:id/activity | members only (non-members 404); newest-first cursor; audit/activity log rows |
| GET/POST | /projects/:id/members | add by `{email}` of an existing user (404 if no such user — use invitations for new people); `role?` default member; grant hierarchy applies |
| PATCH | /projects/:id/members/:userId | `{role}` promote/demote; hierarchy-guarded; last-owner demotion 409; audits `member.role_changed` |
| DELETE | /projects/:id/members/:userId | managers only; owners cannot be removed (409); hierarchy-guarded |
| POST | /projects/:id/invitations | `invitations.manage` (maintainer+owner, grant hierarchy); `{email, role?}` → existing user: added immediately `{status:"member_added",member}`; new email: pending invitation + `send_email` job `{status:"invited",invitation}` (re-inviting rotates the token) |
| GET | /projects/:id/invitations | `invitations.manage`; pending (unaccepted, unrevoked, unexpired) invitations, no token material |
| DELETE | /projects/:id/invitations/:invitationId | `invitations.manage`; revoke pending invitation |
| POST | /invitations/accept | authenticated; `{token}` — logged-in user whose email matches the invitation joins the project |
| POST | /projects/:id/github/test-event | `project.update` (maintainer+owner); sends a signed synthetic GitHub `issues.opened` delivery through the real webhook-api ingress (proves link+HMAC+sync+notify). 409 if no repo linked; 500 if `GITHUB_WEBHOOK_SECRET` unset on core-api (optional env, only for this feature) |
| GET/POST | /projects/:id/issues | filters: status, assigneeId, q; cursor pagination |
| GET/POST | /projects/:id/views | saved views: GET returns mine + shared; POST `{name, query?, shared?}` (members, `project.read`) |
| PATCH/DELETE | /projects/:id/views/:viewId | owner only (others 404); `{name?, query?, shared?}` strict |
| GET/POST | /projects/:id/cycles | list embeds live `progress`; POST `{name,startDate,endDate}` (maintainer+ effective) |
| GET/PATCH/DELETE | /projects/:id/cycles/:cycleId | PATCH/DELETE maintainer+; completed cycles immutable (409 on patch) |
| POST | /projects/:id/cycles/:cycleId/complete | `{carryOverToCycleId?}` moves unfinished issues, stamps `completedAt`, returns `carriedOver` |
| GET | /projects/:id/cycles/:cycleId/progress · /burndown | progress counts; burndown snapshot series (see Cycle note) |
| GET/POST | /projects/:id/milestones | list embeds live `progress`; POST `{name,description?,dueDate?}` (maintainer+) |
| PATCH/DELETE | /projects/:id/milestones/:milestoneId | maintainer+; completed milestones immutable (409) |
| POST | /projects/:id/milestones/:milestoneId/complete | stamps `completedAt` |
| GET | /projects/:id/milestones/:milestoneId/progress | progress counts |
| GET/POST | /projects/:id/issue-types | presets seeded (Bug/Story/Task); POST `{name, icon?}` (maintainer+ effective) |
| PATCH/DELETE | /projects/:id/issue-types/:typeId | maintainer+; delete untypes issues, cascades type-scoped fields |
| GET/POST | /projects/:id/custom-fields | POST `{name, type, options?, required?, issueTypeId?}` (maintainer+; options rules per kind) |
| PATCH/DELETE | /projects/:id/custom-fields/:fieldId | maintainer+; delete scrubs the key from all project issues in-tx |
| GET | /projects/:id/reports/overview | aggregated snapshot (see ReportOverview); `?cycleId=&milestoneId=&days=1..90` scoping |
| GET/POST | /projects/:id/issue-templates | maintainer+ writes; POST `{name,title,description?,priority?,estimate?,issueTypeId?,labelIds?,customValues?}` validated like issues |
| PATCH/DELETE | /projects/:id/issue-templates/:templateId | maintainer+ |
| POST | /projects/:id/issue-templates/:templateId/instantiate | `issues.create`; `{title?}` override → created Issue |
| POST | /projects/:id/copy-settings | `{sourceProjectId}` copies labels/issue-types/custom-fields (skips name collisions), returns created counts; also via project-create `templateFromProjectId` |
| GET/POST | /projects/:id/recurring-rules | maintainer+ writes; `{title,description?,priority?,estimate?,assigneeId?,issueTypeId?,labelIds?,customValues?,recurrence:daily\|weekdays\|monthly,timeOfDay:HH:MM,timezone,enabled?}`; `nextRunAt` computed in `timezone` |
| PATCH/DELETE | /projects/:id/recurring-rules/:ruleId | maintainer+; schedule changes recompute `nextRunAt` |
| POST | /projects/:id/recurring-rules/:ruleId/run-due | maintainer+; creates the due slot's issue `{ran,issueId}` (idempotent by unique slot) |
| GET/POST | /projects/:id/automation-rules | maintainer+ writes; `{name,trigger:issue_created\|issue_status_changed\|issue_assigned,conditions:{status?,priority?,assigneeId?,labelId?},actions:[assign\|set_priority\|set_status\|add_label]×1..5,enabled?}` |
| PATCH/DELETE | /projects/:id/automation-rules/:ruleId | maintainer+ |
| GET | /projects/:id/automation-runs | run history (cursor, newest first): `{trigger,success,error,actionsApplied}` |
| POST/GET | /me/tokens | create `{name,scope:read\|write,expiresInDays?}` → raw `dp_pat_…` returned once (SHA-256 at rest); list own (no hashes) |
| DELETE | /me/tokens/:id | revoke own token (404 otherwise) |
| GET/POST | /projects/:id/webhooks | maintainer+ writes; POST `{url,events:[issue.created\|issue.updated\|comment.created],enabled?}` → signing `secret` returned once |
| PATCH/DELETE | /projects/:id/webhooks/:subId | maintainer+ |
| GET | /projects/:id/webhook-deliveries | delivery log (cursor): status/attempts/statusCode/error |
| GET/POST | /projects/:id/integrations/inbound | maintainer+ writes; POST `{name}` → hook `secret` returned once (SHA-256 at rest) |
| DELETE | /projects/:id/integrations/inbound/:hookId | maintainer+ |
| POST | /integrations/inbound/:hookId | **public, secret-gated** (`x-webhook-secret`, 60/min/hook): `{action:create\|comment\|resolve,title?,body?,issueNumber?,priority?}` (+ Sentry-shaped auto-create); optional `Idempotency-Key` dedups per hook |
| GET | /projects/:id/issues/similar | token-overlap similar issues (`?q=&excludeId=`): title ×2 + description ×1 scoring, top 10 `{id,number,title,status,priority,score}` |
| POST | /mcp | JSON-RPC 2.0 MCP endpoint (bearer/PAT auth): `initialize`, `ping`, `tools/list`, `tools/call` (`list_projects`, `list_issues`, `search_issues`, `get_issue`, `create_issue`, `update_issue`, `add_comment`); PAT scope enforced per tool (read PATs get `isError` on mutating tools); notifications → 204 |
| GET | /issues/:id/pull-requests | linked PRs (`{prNumber,prTitle,prUrl,state}`) |
| POST | /internal/v1/github/pull-requests-sync | webhook-api → core (`WEBHOOK_INTERNAL_TOKEN`): `#N` refs in title/body link PRs; closing keyword + merged → issue done |
| GET | /projects/:id/issues/export.csv | `issues.read`; `text/csv` attachment (number,title,description,status,priority,estimate,dueDate,assigneeEmail,reporterEmail,parentNumber,labels) |
| POST | /projects/:id/imports/csv/preview · /commit | `issues.create`; preview validates without writing; commit creates valid rows only (≤1000, ≤2MB), unknown assignees skipped+reported |
| POST | /projects/:id/imports/json/preview · /commit | same pipeline for `plane\|linear\|trello\|asana\|clickup` payloads |
| POST | /projects/:id/imports/redmine/preview · /commit | `{baseUrl,apiKey,projectRef}` fetched server-side (metadata hosts blocked); assignee names cannot resolve to emails and are ignored |
| POST | /projects/:id/imports/wiki/preview · /commit | `{format:confluence\|xwiki,payload}` → project pages (tag-stripped text v1) |
| POST/GET | /me/worklogs | upsert `{issueId,date:YYYY-MM-DD,minutes:1..1440,note?}` per (user,issue,day); GET own range `?from=&to=` |
| PATCH/DELETE | /me/worklogs/:id | own entries; blocked unless week draft/rejected (409) |
| GET | /me/timesheets/:weekStart | week overview (any date param normalizes to its Monday): `{weekStart,status,reviewedById,reviewedAt,totalMinutes,entries,byIssue}` |
| POST | /me/timesheets/:weekStart/submit | draft/rejected → submitted (empty week 400) |
| POST | /timesheets/:userId/:weekStart/approve · /reject · /lock | approver = maintainer/owner of a shared project, never self (403); invalid transition 409 |
| GET | /timesheets/pending | submitted weeks of shared-project members for approvers |
| GET | /projects/:id/reports/timesheet | `{from?,to?}` per-user/per-issue minute totals |
| POST/GET/PATCH/DELETE | /projects/:id/desk | one desk per project (maintainer+ writes); `{name,slug?,publicSignup?}` |
| GET/POST/PATCH/DELETE | /projects/:id/desk/request-types[/:typeId] | `{name,description?,formFields:[{key,label,kind,required,options}],slaMinutes?,enabled?}` |
| GET | /projects/:id/desk/tickets | agent queue: request issues + SLA fields, lazy breach stamp + `sla.breached` webhook |
| GET | /portal/:slug | **public**: desk + enabled request types |
| POST | /portal/:slug/requests | **public**: `{requestTypeId?,title,description?,customerName,customerEmail,fields?}` → ticket + `portalUrl` (token in URL; confirmation email sent) |
| GET/POST | /portal/:slug/tickets/:number[/comments] | **public, token-gated** (`x-portal-token`): merged customer/agent-public thread; customer replies mirror into issue comments attributed to the desk creator |
| POST/GET | /projects/:id/incidents | overlay on an issue (`issues.update` writes): `{issueId,impact:1..3,urgency:1..3,category?,majorIncident?,detectedAt?}`; priority computed (9 urgent, 6 high, 3–4 medium, 1–2 low) and written to the issue; dup 409. GET `?resolved=&major=` |
| PATCH/POST resolve | /projects/:id/incidents/:incidentId[/resolve] | reclassify (recomputes priority) / stamp `resolvedAt` (409 if already resolved) |
| POST/GET/PATCH | /projects/:id/problems[/:problemId] | `{title,description?,status: open\|investigating\|known_error\|resolved\|closed,rootCause?,workaround?}`; detail includes linked incident issues |
| POST | /projects/:id/problems/:problemId/incidents | `{issueId}` link — issue must be an incident (400), dup 409 |
| POST/GET/PATCH | /projects/:id/changes[/:changeId] | overlay on an issue: `{issueId,changeType: standard\|normal\|emergency,risk: low\|medium\|high,implementationPlan?,backoutPlan?,scheduledStart?,scheduledEnd?}` (end > start else 400), status starts `proposed` |
| GET | /projects/:id/changes/calendar | `?from=&to=` window overlap over scheduled changes (default −7d…+30d) |
| POST | /projects/:id/changes/:changeId/cab | `{decision: approved\|rejected,comment?}` — maintainer+ (`project.update`), never the creator (403); appends CAB entry, status → approved/rejected (409 outside proposed/cab_review) |
| POST | /projects/:id/changes/:changeId/schedule · /implement · /pir | approved → scheduled (`{scheduledStart,scheduledEnd}`) → implemented → reviewed via PIR `{outcome: success\|partial\|failed,notes?}`; wrong-status 409 |
| GET | /projects/:id/itsm/report | `?from=&to=` `{incidents:{total,open,major,mttaMinutes,mttrMinutes,slaBreaches},problems:{total,byStatus},changes:{total,byStatus,pirCompletion}}` (MTTA = firstResponseAt−createdAt, MTTR = resolvedAt−createdAt over the window) |
| POST/GET | /plans | create `{name,description?,workspaceId?,projectIds[1..20],startDate,endDate:YYYY-MM-DD}` — creator must read every linked project (404 otherwise); list = own + workspace + linked-project-visible plans |
| GET/PATCH/DELETE | /plans/:planId | read = creator / workspace member / any linked-project member; write = creator / workspace owner·admin / maintainer+ on all linked projects; others 404 (write-denied 403) |
| POST/DELETE | /plans/:planId/projects[/:projectId] | link (dup 409); unlink drops that project's plan items (scenario items kept) |
| POST/PATCH/DELETE | /plans/:planId/items[/:itemId] | `{issueId,plannedStart,plannedEnd,notes?}` dates only (end ≥ start else 400); issue's project must be linked (400; non-member issue 404); dup 409 |
| GET | /plans/:planId/capacity | `?from=&to=&capacityPointsPerWeek=` Monday-week buckets of estimate points by item start + per-assignee totals + over-capacity weeks |
| POST | /plans/:planId/auto-schedule | `{baseStart?}` (default plan start): dependency packing over `blocks` links in the item set — start = max(base, blocker ends), duration = existing window else estimate days (min 1) |
| POST/GET | /plans/:planId/scenarios | what-if snapshot: `{name,capacityPointsPerWeek?}` copies current items; list with item counts |
| GET/DELETE | /plans/:planId/scenarios/:scenarioId | scenario + its items / delete |
| PATCH | /plans/:planId/scenarios/:scenarioId/items/:itemId | `{plannedStart?,plannedEnd?}` what-if date moves (plan items untouched) |
| POST | /plans/:planId/scenarios/:scenarioId/auto-schedule | `{baseStart?}` same packing over scenario items |
| GET | /plans/:planId/scenarios/:scenarioId/capacity | capacity over scenario items using the scenario's own weekly capacity |
| POST/GET/PATCH/DELETE | /projects/:id/asset-types[/:typeId] | maintainer+ writes; `{name,description?,schema:[{key,label,kind:text\|textarea\|number\|date\|select\|checkbox,required,options}]}`; deleting a type nulls asset `typeId` |
| POST/GET | /projects/:id/assets | `{name,typeId?,description?,status:active\|maintenance\|retired,location?,serialNumber?,attributes?}` — attributes validated against the type schema (required/kind/unknown-key 400 when a schema exists); name unique per project (409) |
| GET/PATCH/DELETE | /projects/:id/assets/:assetId | detail bundles `dependencies[]`, `dependents[]`, `issues[]` (linkId+kind+summary); delete cascades edges/links |
| POST/DELETE | /projects/:id/assets/:assetId/dependencies[/:dependencyId] | `{toAssetId,type: depends_on\|hosted_by\|connects_to\|part_of}` same-project; self 400, cycle-forming edge 409, dup 409 |
| GET | /projects/:id/assets/:assetId/impact | `?depth=1..10` (default 3): BFS `impacted[]` (transitive dependents w/ depth), `dependsOn[]`, deduped `affectedIssues[]` over self+impacted |
| POST/DELETE | /projects/:id/assets/:assetId/issues[/:linkId] | `{issueId,kind: related\|affected\|caused_by}` same-project issue; dup 409 |
| POST | /projects/:id/assets/import/preview · /commit | `{format:csv\|json,payload≤2MB}` ≤1000 rows; CSV `name,type,status,location,serial_number,description` / JSON array or `{assets:[…]}` (attributes object supported); upsert by (project,name), unknown type names auto-created schemaless on commit; preview `{rows,errors,summary}`, commit `{created,updated,skipped,errors}` |
| POST/GET/PATCH/DELETE | /projects/:id/plugins[/:pluginId] | maintainer+ writes; strict manifest `{name,version:X.Y.Z,description?,webhookUrl?,events⊆webhook events,permissions⊆{issues:read,issues:write,comments:write,projects:read},panels≤5:[{key,title,placement:issue_sidebar\|project_header,url}]}` — unknown keys (incl. any code/entry fields) 400; events require webhookUrl. Install returns the HMAC `secret` once and mirrors a webhook subscription (same secret/events/url) so deliveries reuse the 7h pipeline; secret never serialized afterwards |
| POST | /projects/:id/plugins/:pluginId/rotate-secret | new HMAC secret (shown once), resynced to the mirror subscription |
| POST/GET/DELETE | /projects/:id/plugins/:pluginId/tokens[/:tokenId] | `{name,scopes⊆manifest permissions (400 on excess),expiresInDays?}` → raw `dp_plg_…` token once (SHA-256 hashed at rest); DELETE revokes. Token auth (app.ts hook): acts as issuer, pinned to the plugin's project (403 elsewhere), reads need a read scope, issue creates/updates need `issues:write`, comment creates need `comments:write`, all other mutations 403; stamps `x-plugin-id`/`x-plugin-scopes`; disabled plugin → 403, revoked/expired → 401. Panels render in web as `sandbox="allow-scripts"` iframes with only project/issue/plugin ids in the query — no tokens, no same-origin |
| GET/POST/PATCH/DELETE | /projects/:id/components · /versions | maintainer+ writes; version `release` stamps `releasedAt`; progress = fix+affected issues |
| GET | /projects/:id/versions/:versionId/progress | counts over fix/affected issues |
| POST/DELETE | /issues/:id/vote | any member (incl. viewer); idempotent upsert/delete → `{voteCount,votedByMe}` |
| GET | /issues/:id/revisions · POST …/:revisionId/restore | snapshots on title/description edits; restore copies forward |
| POST | /issues/:id/clone · /move | clone copies fields/labels/reviewers (parent cleared); move remaps labels/types/fields by name into the target project and deletes the source |
| POST | /issues/:id/share · /pages/:id/share | `{expiresInDays?}` → public URL once (hashed at rest, revocable) |
| DELETE | /share-links/:id | creator or project maintainer |
| GET | /public/shared/:token | unauthenticated read-only resolve (404 expired/revoked/unknown) |
| POST/GET/DELETE | /workspaces/:id/invitations · /:invitationId | admin+; existing users join immediately, new emails get pending invite (role mapped owner/admin/member ↔ owner/maintainer/member) |
| GET | /workspaces/:id/activity | merged workspace + project activity feed (cursor) |
| GET | /search · /search/autocomplete | JQL-lite (`status: priority: assignee: label: type: before: after:` + free text) scoped to visible projects; autocomplete fields/values |
| POST | /me/avatar | multipart image ≤2MB (PNG/JPEG/GIF/WebP, magic-byte sniffed) → object storage |
| GET | /users/:id/avatar | authenticated avatar stream (`avatarUrl` in user/member summaries) |

Issue: adds `key: "ABC-123"|null` (project prefix + number, prefix settable 2–4 chars, backfilled from names), `componentId|null`, `versionId|null`, `affectedVersionIds: string[]`, `voteCount`, `votedByMe`. Project: adds `keyPrefix`, `archivedAt|null`, `terminology` (issue|work_item|ticket|task). Archived projects reject mutations under `/projects/:id/*` (403; the archive PATCH and DELETE exempt; issue-level paths not covered in v1). Comment: adds `parentId|null` (same-issue threads). Markdown rendering in web uses `marked` + DOMPurify (URI allowlist http/https/mailto/root-relative) — the only `dangerouslySetInnerHTML` sink.
| POST/GET | /pages | create `{scope, projectId\|workspaceId, parentId?, title, bodyMd?}`; list by scope+owner (cursor) |
| GET/PATCH/DELETE | /pages/:id | scope access rules above; PATCH appends a revision on content change |
| GET | /pages/:id/revisions | history newest-first (max 100) |
| POST | /pages/:id/revisions/:revisionId/restore | copies revision content forward as a new revision |
| POST | /pages/:id/convert-to-issue | project pages only; `{title?}` → created Issue |
| GET/POST | /pages/:id/comments | cursor list asc; POST `{body}` with @email mentions |
| DELETE | /pages/:id/comments/:commentId | author or page-admin |
| POST/GET | /workspaces | POST `{name}` (creator = workspace owner); GET = my workspaces with role + counts |
| GET/PATCH | /workspaces/:id | members only (non-members 404); PATCH `{name}` requires workspace admin+ |
| GET/POST | /workspaces/:id/members | POST `{email, role?}` (existing user, admin+, grant hierarchy; role assigned by the grantor) |
| PATCH/DELETE | /workspaces/:id/members/:userId | admin+; hierarchy-guarded; owners cannot be removed; last-owner demotion 409 |
| GET | /workspaces/:id/projects | my accessible projects in the workspace (explicit or workspace-visible); cursor pagination |
| GET/PATCH/DELETE | /issues/:id | PATCH accepts `estimate`, `parentId`, `reviewerIds` (replace semantics; members only) |
| GET/POST | /issues/:id/links | typed links both directions; POST `{linkedIssueId, type: blocks\|relates\|duplicates}` (`issues.update`) |
| DELETE | /issues/:id/links/:linkId | either endpoint's issue may remove the row (`issues.update`) |
| GET/POST | /issues/:id/comments | |
| DELETE | /issues/:id/comments/:commentId | author / maintainer / owner |
| GET/POST/DELETE | /issues/:id/watchers, /issues/:id/watch | any member (incl. viewer); watch/unwatch is self-service + idempotent |
| GET | /notifications?unreadOnly=&limit=&cursor= | own inbox only, newest-first |
| GET | /notifications/unread-count | own unread count |
| POST | /notifications/:id/read, /notifications/read-all | own only (others' ids 404); idempotent read |
| POST/GET | /projects/:id/issues/:issueId/attachments | upload: multipart `file`, ≤ `MAX_ATTACHMENT_BYTES`, MIME allowlist + magic-byte sniff must match declared type, needs `comments.create` / list metadata: `issues.read` |
| GET | /attachments/:attachmentId/download | `issues.read` on parent project; streamed via core-api (never public object URLs) |
| DELETE | /attachments/:attachmentId | uploader / maintainer / owner; metadata+activity in tx, object deleted best-effort after |

Project: `{id, name, githubRepoFullName: string|null (unique where not null, format owner/repo), workspaceId: string|null, visibility: private|workspace, workspaceDefaultRole: maintainer|member|commenter|viewer, createdAt, updatedAt}` — set/cleared by owner only (Project Settings UI in web).
Workspace: `{id, name, role: owner|admin|member (mine), memberCount, projectCount, createdAt, updatedAt}` · WorkspaceMember: `{workspaceId, userId, role: owner|admin|member, createdAt, user: {id,email,name,title,timezone,status,online,lastSeenAt}|null}`.
**Effective project role** (`storage/members.ts`, used by every project route): explicit ProjectMember role wins; else, on a `workspace`-visible project, a workspace member gets `max(workspaceDefaultRole, floor(workspaceRole))` with floors owner→maintainer, admin→member, member→viewer. Private/non-workspace projects grant no baseline (non-members still 404). `workspaceDefaultRole` excludes `owner` by validation. Changing `visibility`/`workspaceDefaultRole` requires explicit project owner or workspace owner (403 otherwise); making a non-workspace project `workspace`-visible is 409. Project lists include workspace-visible projects from my workspaces; the members list unions baseline members (`source:"workspace"`, `direct` for explicit). Workspace grant hierarchy mirrors projects (nobody grants/manages ≥ own rank, workspace owner excepted; owners cannot be removed; last-owner demotion 409 in-tx). Workspace membership alone never grants private-project access.
**Shared types:** primitive enums/ranks live once in `packages/shared-types` (`ROLE.OWNER`, `WORKSPACE_ROLE.ADMIN`, `USER_STATUS.AVAILABLE`, `ISSUE_PRIORITY.HIGH`, … plus derived `*_ROLES` arrays and `*_ROLE_RANK` records), consumed by web/admin (Next `transpilePackages`) and core-api zod schemas; values must match the Prisma enums.
Issue: `{id, projectId, number, title, description, status: open|in_progress|done, priority: none|low|medium|high|urgent, dueDate|null, estimate: int|null (0–10000), issueTypeId|null, customValues: {fieldId: string|number|boolean|string[]}, cycleId|null, milestoneId|null, parentId|null, reviewers: userId[], labels: [{id,name,color}], assigneeId|null, reporterId|null, externalSource|null, externalId|null, externalNumber|null, externalUrl|null, createdAt, updatedAt}` · ServiceDesk: `{id, projectId, name, slug, publicSignup, enabled, createdAt, updatedAt}` (one per project) · RequestType: `{id, deskId, projectId, name, description, formFields: [{key,label,kind: text|textarea|number|date|select|checkbox,required,options}], slaMinutes|null, enabled, createdAt, updatedAt}` · DeskTicket (queue row): issue fields + `{customerName, customerEmail, requestType, slaDueAt, slaBreached, responded, createdAt}`. Portal tickets are ordinary issues (`requestTypeId`, customer fields, `slaDueAt = created + slaMinutes`, `firstResponseAt` stamped by the first public agent comment, `portalTokenHash`); `Comment.internal` notes never reach the portal. Breach = SLA due passed with no first response and status ≠ done; first queue read stamps `slaBreachedAt` once and enqueues the `sla.breached` webhook.
ApiToken: `{id, name, scope: read|write, expiresAt|null, lastUsedAt|null, revokedAt|null, createdAt}` (raw token never stored/returned after creation). MCP tool calls run the same membership/permission checks as REST (agent never exceeds the authorizing user's — or PAT's — permissions); tool results are `{content:[{type:"text",text:<json>}]}` with `isError` for domain failures. Agent autonomy (scheduled/agent-to-agent runs, cost tracking) remains deferred per ROADMAP 7k. PAT auth: `dp_pat_…` bearer tokens are hash-checked + scope-gated (read tokens may only GET + ws-ticket/presence POSTs) at the app boundary and converted to a short-lived access JWT for the request; project membership rules still apply per route. · WebhookSubscription: `{id, projectId, url, events: string[], enabled, createdAt, updatedAt}` (+`secret` on create only) · WebhookDelivery: `{id, subscriptionId, projectId, eventType, status: queued|delivering|succeeded|failed→queued|dead, statusCode|null, error|null, attempts, nextAttemptAt, createdAt, updatedAt}` — enqueued in the mutation tx, delivered by a 10s core-api sweep with `X-DevPulse-Signature: sha256=<hmac>` + exponential backoff (dead after 5); production blocks private/metadata target hosts (dev allows loopback for local receivers). · InboundHook: `{id, projectId, name, enabled, createdAt, updatedAt}` (+`secret` on create only; hook creator is the attributed comment author). · PullRequestLink: `{id, prNumber, prTitle, prUrl, state: open|closed|merged, createdAt, updatedAt}` per issue.
IssueTemplate: `{id, projectId, name, title, description, priority, estimate|null, issueTypeId|null, labelIds: string[], customValues, createdById, createdAt, updatedAt}` · RecurringIssueRule: `{id, projectId, title, description, priority, estimate|null, assigneeId|null, issueTypeId|null, labelIds, customValues, recurrence, timeOfDay, timezone, enabled, nextRunAt, lastRunSlot|null, createdById, createdAt, updatedAt}` — core-api runs a 60s in-process sweep; each due slot creates exactly one issue (unique `(ruleId, slot)` run row in the creation tx; monthly anchor day may drift after short-month clamping). · AutomationRule: `{id, projectId, name, trigger, conditions, actions, enabled, createdById, createdAt, updatedAt}` · AutomationRun: `{id, ruleId, projectId, issueId|null, trigger, success, error|null, actionsApplied: string[], createdAt}` — rules evaluate synchronously after create/status-change/assign commits (best-effort: failures record a failed run, never fail the request; rule-applied changes do not re-trigger rules). Typing indicators: ws-service relays `{type:"typing",projectId,userId,issueId?}` frames only to room members subscribed on that connection; clients treat them as transient hints (3s expiry).
Worklog: `{id, userId, issueId, date: "YYYY-MM-DD", minutes, note, createdAt, updatedAt, issue: {id,number,title,projectId}|null}` · MyTimesheetWeek: `{weekStart, status: draft|submitted|approved|rejected|locked, reviewedById|null, reviewedAt|null, totalMinutes, entries: Worklog[], byIssue: [{issueId,minutes,issue}]}` — weeks are Monday-anchored (any date param normalizes to its Monday); editing a rejected week resets it to draft.
ReportOverview: `{projectId, cycleId|null, milestoneId|null, days, generatedAt, total, byStatus, percentDone, estimateByStatus, velocity: {last7Days,last14Days,inWindow}, avgCycleTimeDays|null, avgCurrentStatusAgeDays, workload[], byPriority[], byType[], byLabel[], blockers: [{id,number,title,status}], churn: [{...,updates14d}], cumulativeFlow: [{date,open,in_progress,done}], burndown: [{date,remaining,ideal}], epics: [{id,number,title,status,totalIssues,doneIssues,estimateSum}]}` — pivots are `[{key,open,in_progress,done,total}]`. Time-based fields use the `updatedAt`-as-done-date snapshot proxy (no status-history table); churn counts `issue.updated` activity in the last 14d.
Page: `{id, scope: project|workspace, projectId|null, workspaceId|null, parentId|null, title, bodyMd, locked, createdById, createdAt, updatedAt}` · PageRevision: `{id, pageId, editorId, title, bodyMd, createdAt}` (snapshot appended on every content edit; restore copies content forward as a new revision) · PageComment: `{id, pageId, authorId, body, mentions: userId[], createdAt, updatedAt}`. Pages form a tree per scope (parent must share scope+owner, acyclic, depth ≤5; roots act as collections). Project pages follow effective project roles (read `project.read`, edit `issues.update`, lock/admin `project.update`); workspace pages follow workspace membership (any member edits, admins lock/delete-restricted edits on locked pages). Unreadable pages 404. Locked pages reject content edits/comments from non-admins (403). Mentions resolve @emails to members (project notifications only; workspace pages record mentions without inbox rows — Notification requires a project). Convert-to-issue (project pages, `issues.create`) creates an issue with the page body as description.
IssueType: `{id, projectId, name, icon, createdAt, updatedAt}` (Bug/Story/Task presets seeded per project) · CustomField: `{id, projectId, issueTypeId|null, name, type: text|number|date|select|multi_select|user|checkbox|url, options: string[], required, createdAt, updatedAt}`. Values are validated server-side per kind on every issue write (select ∈ options, user ∈ effective members, http(s) URLs, ISO dates normalized; unknown keys / fields inapplicable to the issue's type / missing required → 400). Deleting a field scrubs its key from all project issues in-tx; deleting a type untypes its issues and cascades its fields.
Cycle: `{id, projectId, name, startDate, endDate, completedAt|null, createdAt, updatedAt, progress?}` · Milestone: `{id, projectId, name, description, dueDate|null, completedAt|null, createdAt, updatedAt, progress?}` · Progress: `{total, byStatus: {open,in_progress,done}, percentDone}`. Cycles/milestones are project planning buckets: reads for any effective member, writes require `project.update` (owner/maintainer effective). Completing a cycle stamps `completedAt` and may carry unfinished issues to another cycle (`carriedOver` count returned); completed cycles/milestones are immutable and reject new assignments (409). Burndown is a snapshot approximation computed at read time (createdAt vs. last-update-as-done-date; no assignment-history table in v1) — points are daily `{date, remaining, ideal}` from start to min(end, today).
IssueLink: `{id, direction: out|in, type: blocks|blocked_by|relates|duplicates, issueId (the other issue), linkedIssue: {id,number,title,status}}` — sub-issues: same-project `parentId`, acyclic, max depth 3 (root=1); reviewers any effective project member. Links are directional as stored (`blocks` = source blocks target; inverse reads derive `blocked_by`); blocks cycles → 409, duplicates → 409, self/cross-project → 400. Link create/delete require `issues.update` and audit `issue.updated` with `changedFields:["links"]`.
`reporterId` is null for GitHub-mirrored issues (the GitHub author is not a DevPulse user in v1).
`externalId` = GitHub issue `node_id` (stable); `externalNumber` = GitHub issue number (display only).
`number` is per-project, race-safe via a counter on Project in the same transaction (never `MAX()+1`);
a mirrored issue's DevPulse `number` is allocated by that counter on first mirror — it is **not** the GitHub number.
Uniqueness: `(projectId, externalSource, externalId)` partial-unique where `externalId IS NOT NULL`;
`(projectId, userId)` unique on ProjectMember.

### Internal (constant-time token per route group, §0)

- `GET /internal/v1/projects/:projectId/members/:userId` (`WS_INTERNAL_TOKEN`) → 200 `{role}` or 404.
  ws-service calls this on every subscribe in v1 (no cache) with a 2s timeout; timeout/error → fail closed (§4).
- `POST /internal/v1/github/issues-sync` (`WEBHOOK_INTERNAL_TOKEN`) → upsert a mirrored GitHub issue. Request:
  `{ repoFullName, externalId, githubNumber, title, body, state: "open"|"closed", action, externalUrl,
     senderLogin, assigneeLogin?, occurredAt }`.
  core-api resolves the project by `githubRepoFullName`; none linked → 404 with `details.reason="unlinked"`
  (webhook-api records it and still returns 200 to GitHub — §5). Upsert key `(projectId,'github',externalId)`;
  `state:"closed"` → `done`, else `open`. Response 200/201 `{ issueId, created }`.
  Side effect (same tx as upsert): enqueue one `notify_team` job (§3) with member-email snapshots.
  Implemented + contract-tested in Phase 1, though webhook-api arrives in Phase 5.

## 2. Domain events (Redis channel `devpulse.events`, JSON, published AFTER commit)

```json
{ "id":"uuid", "version":1, "type":"issue.created|issue.updated|issue.deleted|comment.created",
  "projectId":"uuid", "actorId":"uuid|null", "occurredAt":"ISO-8601",
  "payload": { "issueId":"uuid", "commentId":"uuid?", "changes": { "status": ["open","done"] } } }
```
Payload matrix: all types carry `issueId`; `comment.created` also `commentId`;
`issue.updated` also `changes` (field → [old,new]); `issue.deleted` carries only `issueId`.
Payloads carry ids + changed fields, not full objects; clients refetch.
Project/member events are **deferred in MVP** — membership changes take effect on next subscribe/reconnect.
Best-effort: publish failure is logged + counted, never fails the request; a crash between commit
and PUBLISH loses the event (no outbox in v1 — stated limitation, §8 of README). Ordering not
guaranteed; clients dedupe on event `id` and refetch — refetch, not the event stream, is the
correctness mechanism.

## 3. Jobs table (owned by job-queue; core-api is the only inserter)

Ownership rules: `jobs` is owned by job-queue sqlx migrations; the Prisma schema must **never**
declare it; webhook-api must **never** insert into it directly (it notifies via core-api sync).
core-api inserts via `$executeRaw` tagged templates only (parameterized, explicit columns
`type,payload,run_at,max_attempts,dedupe_key`) inside an **interactive** `$transaction`.
The schema-only sqlx migration is authored in **Phase 1** so enqueue-in-transaction works from
day one; job-queue owns all later migrations. Bootstrap order (fresh DB): Prisma migrate →
sqlx migrate (jobs) → webhook migrate (§5). Job-queue never reads core-api tables — handlers
receive email snapshots in the payload.

```sql
CREATE TYPE job_status AS ENUM ('queued','running','succeeded','failed','dead');
CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL,                 -- notify_user | notify_team | send_email  (generate_daily_digest: Deferred)
  payload jsonb NOT NULL,
  status job_status NOT NULL DEFAULT 'queued',
  attempts int NOT NULL DEFAULT 0,    -- incremented ON CLAIM (= current attempt number)
  max_attempts int NOT NULL DEFAULT 5,
  run_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  last_error text,                    -- redacted, ≤500 chars
  dedupe_key text UNIQUE,             -- set by enqueueing service, see producer matrix
  completed_at timestamptz,           -- set on terminal transition (succeeded|dead); NULL on (re)queue/retry
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()  -- BEFORE UPDATE trigger; every UPDATE also sets it
);
CREATE INDEX jobs_ready_idx ON jobs (run_at) WHERE status = 'queued';
```

**Producer matrix (core-api only):**

| Trigger | Type | Recipients | dedupe_key |
|---|---|---|---|
| Issue created with assignee ≠ null, or assignee changed (old≠new) | notify_user `assigned` | new assignee, if actor ≠ assignee | `notify:issue:{issueId}:assigned:{userId}:{issueUpdatedAt}` |
| Status changed | notify_user `status_changed` | assignee, if actor ≠ assignee | `notify:issue:{issueId}:status:{userId}:{issueUpdatedAt}` |
| Comment created | notify_user `commented` | distinct {assignee, reporter} minus actor, one job each | `notify:comment:{commentId}:{userId}` |
| GitHub issue synced (first mirror or title/state change) | notify_team | snapshot of all current project members' emails | `notify_team:gh:{externalId}:{action}:{occurredAt}` |
| Project invitation created/rotated for a new email | send_email | the invited email (link carries the raw token once; job payload stores the rendered body) | `send_email:invite:{invitationId}:{tokenHash[0..16]}` |

Insert with `ON CONFLICT (dedupe_key) DO NOTHING`. Self-notification never fires.

Claim: `UPDATE jobs SET status='running', locked_at=now(), locked_by=$1, attempts=attempts+1, updated_at=now()
 WHERE id = (SELECT id FROM jobs WHERE status='queued' AND run_at<=now() ORDER BY run_at, created_at, id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`
Failure: `attempts` already equals the current attempt; `attempts >= max_attempts` → `dead`
(+`completed_at`), else `queued` with `run_at = now() + min(cap, base * 2^(attempts-1)) + uniform(0, 500ms)`
(defaults: base 1s, cap 60s). Reaper: `running` with `locked_at < now() - 120s` (visibility timeout)
→ `queued` (or `dead` if `attempts >= max_attempts`); the reaper does not increment attempts
(claim already counted it — crash recovery burns attempts, stated). Poll 500ms, 5 concurrent workers
(config constants, §0 env). Handlers MUST be idempotent (at-least-once). Unknown `type` → `dead`
immediately, `last_error='unsupported_type'`.
Retry (admin BFF): `status='queued', attempts=0, locked_at/locked_by=NULL, run_at=now(), completed_at=NULL`
(`last_error` kept for audit).

Payloads (snapshots taken in the core transaction; handlers touch no core tables):
- notify_user: `{ userId, to, projectId, issueId, issueNumber, issueTitle, kind: "assigned|commented|status_changed", actorId }`
- notify_team: `{ projectId, issueId, externalId, message, recipients: [{ userId, email }] }`
  — handler sends plain-text mail to the snapshot recipients only.
- send_email: `{ to, subject, body }` — generic rendered mail (first producer: project
  invitations; notify handlers still render+send directly and never enqueue it).

**Deferred (reserved, no producer/handler in v1):**
`generate_daily_digest` (needs a scheduler owner + timezone/fan-out design; re-add only with one).

### job-queue status API (port 4100, `ADMIN_INTERNAL_TOKEN`; reached only via admin BFF, §6)

- `GET /jobs?status=&type=&limit=&cursor=`, `GET /jobs/:id`, `POST /jobs/:id/retry` (dead → queued, semantics above)
- `GET /stats` → `{ counts: {queued,running,succeeded,failed,dead}, throughput: [{minute, succeeded, failed}] }`
  — last 60 min, bucketed by `completed_at` (failed bucket = transitions to `dead`).

## 4. WebSocket protocol (ws-service, `ws://host:4200/ws?ticket=<ws-ticket>`)

Client → server: `{type:"subscribe", projectId}`, `{type:"unsubscribe", projectId}`
Server → client: `{type:"subscribed", projectId}`, `{type:"event", event:<domain event>}`,
`{type:"presence", projectId, userId, online}`, `{type:"resync"}`,
`{type:"error", code, message}`, `{type:"close", code}`
Presence frames are room-scoped hints (like §2 events): broadcast to the room on subscribe
(`online:true`, including to the joiner) and when a user's last connection in that room leaves
via unsubscribe/disconnect (`online:false`); web responds by refetching members. Persistence lives
in core-api (§1 Presence): ws-service reports first-connection online / last-connection offline per
process via `POST /internal/v1/presence`; multi-instance presence is per-process (documented
limitation, heartbeat decay bounds the error).
Rules: missing/invalid/expired/replayed ticket → close 4401 (ticket `jti` consumed single-use via
Redis `SET NX EX 60`). Origin must be `WEB_ORIGIN` (browsers always send it). Not a member →
`error` code `FORBIDDEN`, no subscription. Membership via core-api on every subscribe (no cache in
v1), 2s timeout; timeout/error → `error` code `INTERNAL`, no subscription (**fail closed**).
Duplicate subscribe is idempotent success (one entry per connection per room). Member removed
mid-session keeps receiving that room until reconnect — documented limitation.
Heartbeat is WS **Ping control frames** every 30s; no Pong within 60s → close (no app-level ping/pong in MVP).
Limits: max message 1MB (close 1009), per-connection outbound queue 256 — a full queue **closes**
the slow socket (so the client's reconnect-refetch path fires) rather than silently dropping frames.
Redis outage: ws-service resubscribes with capped jittered backoff; on every (re)subscribe after an
outage it broadcasts `{type:"resync"}` to all rooms; web treats `resync` exactly like a reconnect
(invalidate + refetch). Residual gap (stated): core-api publish failure while ws↔Redis is healthy
is unrecoverable-by-design (best-effort, logged).
Server pings/drops are control-plane; §2 events remain the only data plane.

## 5. webhook-api (port 4300)

Normative order (prevents delivery-ID pre-claim poisoning): (1) size-check ≤1MB → (2) require
`X-Hub-Signature-256` + length-guarded constant-time HMAC over the **raw buffer**, mismatch/missing
→ 401 with **no row inserted** → (3) require `X-GitHub-Delivery`, missing → 400 → (4) INSERT row
`ON CONFLICT (delivery_id) DO NOTHING` → (5) process **synchronously in-request** via core-api
issues-sync (5s timeout) → `processed` + 200; core failure → `failed` + redacted error + **502**
(GitHub redelivers; reprocessing is idempotent via the sync upsert key).
Fastify: `parseAs:'buffer'` content-type parser scoped to this route only; global JSON parser
must never run first. Single global webhook secret (`GITHUB_WEBHOOK_SECRET`) in MVP;
per-repo secrets deferred.

`github_events(id uuid PK gen_random_uuid(), delivery_id UNIQUE, event_type, payload jsonb, raw_body text, status received|processed|failed, reason text, error text, received_at)`
— owned by webhook-api via plain numbered SQL migrations in `db/migrations/`, applied by its own
boot script; Prisma/sqlx never touch it. One shared dev DB with logical ownership only is a stated limitation.

Lifecycle by delivery state: duplicate of `processed` → 200 no-op; duplicate of `failed` → reprocess
attempt; stale `received` (crash between insert and process) → recoverable only via
`POST /events/:id/reprocess` (admin token, via BFF) → 202. Orphaned `received` rows are otherwise stuck — stated.

Event mapping: persist **all** verified events. Only `issues` events sync:
`opened→open`, `reopened→open`, `closed→done`, `edited→` update title/body,
`deleted→` processed no-op. `pull_request`/`issue_comment` and events whose sender login equals
`GITHUB_BOT_LOGIN` → `status=processed, reason='ignored:<why>'`, 200, no core call (loop prevention;
the app never pushes back to GitHub in v1 — prevention-by-scope, stated honestly).
Unlinked repo (core sync 404 `unlinked`) → `status=failed, reason='unlinked'`, still **200** to GitHub
(non-2xx would cause a pointless retry storm); reprocessable after the owner links the repo (§1).
`GET /events?limit=&cursor=` (`ADMIN_INTERNAL_TOKEN`) for the admin BFF.

**Forgejo/Gitea (backlog #7 — integration only, we do not build a forge):** `POST /webhooks/forgejo` runs the
identical normative order with `X-Forgejo-*`/`X-Gitea-*` headers and the same sha256 HMAC scheme
(`FORGE_WEBHOOK_SECRET`, falling back to `GITHUB_WEBHOOK_SECRET`). Stored payloads carry a `_forgejo:true`
marker (raw body stays byte-exact); `issues` and `pull_request` events normalize into the same core sync
payloads with `externalSource`/`source: "forgejo"` — forge issues have no `node_id`, so `externalId` is
synthesized as `forge:<owner/repo>#<number>`. Core resolves the project by `Project.forgeRepoFullName`
(settable in Project Settings alongside `githubRepoFullName`, unique, owner/maintainer PATCH) and stores
issues with `externalSource="forgejo"`; unlinked → same failed/unlinked + 200 contract. Dev forge:
`docker compose --profile forge up -d forgejo` (host port `${FORGE_PORT:-3030}`).

## 6. Admin BFF (apps/admin — the only browser path to internal APIs)

Browser code never calls job-queue (4100) or webhook-api (4300) directly and never sees internal
tokens or upstream URLs. `apps/admin` exposes same-origin route handlers:
`app/api/admin/jobs/route.ts`, `app/api/admin/jobs/[id]/route.ts`,
`app/api/admin/jobs/[id]/retry/route.ts`, `app/api/admin/stats/route.ts`,
`app/api/admin/events/route.ts`, `app/api/admin/events/[id]/reprocess/route.ts`,
`app/api/admin/health/route.ts`.
Every handler (1) verifies the admin session cookie (`HttpOnly; SameSite=Strict; Path=/`, `Secure`
outside localhost, signed with `ADMIN_SESSION_SECRET`, rotated on login) and returns 401 otherwise —
checked in-handler, not by middleware alone; (2) fetches upstream server-side with
`ADMIN_INTERNAL_TOKEN` + `cache:'no-store'`; (3) returns `Cache-Control: no-store`.
Mutating handlers (retry, reprocess) additionally require session + same-origin `Origin` + CSRF header.
**Platform-admin identities (slice 2b):** per-person admins live in core-api
(`platform_admins` table; roles `viewer` < `operator` < `platform_admin`) and authenticate via
`POST /internal/v1/platform-admins/auth/verify` (`ADMIN_INTERNAL_TOKEN`, uniform 401, argon2,
disabled → 401). The signed session carries `{sub, adminId, role}`; the BFF enforces roles —
viewer is read-only, operator adds retry/reprocess, platform_admin adds admin management
(`GET/POST /api/admin/admins`, `PATCH /api/admin/admins/:id` → core internal CRUD, BFF-grouped
under `/api/admin/admins*`). Core enforces self-demotion and last-platform_admin guards (409) in
the mutation transaction. Every BFF mutation (job retry, event reprocess) and every admin change
writes an `admin_audit_events` row (`POST/GET /internal/v1/platform-admins/audit`; BFF writes are
best-effort after the upstream mutation). `ADMIN_USERNAME`/`ADMIN_PASSWORD_HASH` remain as a
bootstrap-only env login: it works until the first DB admin exists (seed via
`PLATFORM_ADMIN_USERNAME`/`PLATFORM_ADMIN_PASSWORD` in core-api `seed.ts`, or log in and create
one from the Admins page), then stops. A DB admin disabled mid-session keeps the role until the
8h session expires (documented limitation, same class as ws mid-session membership).
Login rate-limited (§0).
TanStack Query polls only these BFF routes (5s). There is deliberately **no** logs BFF route:
logs are queried by operators directly in Grafana/Loki (§7) — outside the browser app entirely,
so no token ever reaches browser JS and no logs BFF route exists.

## 7. Centralized logging — Alloy → Loki → Grafana (compose profile `observability`)

Every backend's stdout/stderr remains the source of truth for orchestrators. In the dev stack,
`scripts/dev.mjs` tees all output into spool files `logs/<service>.log` (rotated at 10 MB to
`logs/<service>-<epoch>.log`; `logs/` is gitignored) because dev services run on the host, not
in containers. **Alloy** (`infra/alloy/config.alloy`) tails the spool via `local.file_match`,
derives the low-cardinality `service` label from the filename, parses `level`/`event`/
`request_id` (incl. Rust tracing's nested `fields.request_id`) into Loki **structured
metadata** — never labels, since unique ids as labels would explode the index — and pushes to
**Loki** (`infra/loki/loki-config.yaml`, single-binary, filesystem + TSDB, 30d retention).
**Grafana** (`infra/grafana/provisioning/`, host port `${GRAFANA_PORT:-3031}`) is the query UI
with a provisioned "DevPulse Logs" dashboard. In a containerized deploy the spool files go
away: Alloy's docker/journal discovery replaces `local.file_match` (same labels/schema).

- **Correlation (request tracing):** one `request_id` per inbound request, generated at the
  entry point and carried as a log **field** (never a label): browsers send `x-request-id` per
  call; Fastify `genReqId` honours well-formed inbound ids (8–128 chars) and mints UUIDs
  otherwise; core-api binds it via AsyncLocalStorage (app logs, WS event envelope `requestId`,
  job payloads `request_id`, ws-ticket `reqId` claim); webhook-api stores it on `github_events`
  and forwards it to core sync; the admin BFF forwards it upstream; ws-service logs per-socket
  `connection_id` plus the ticket/frame request id and forwards it on membership/presence calls.
  Loggers: Fastify built-in Pino (core/webhook), Pino server-side (Next.js, no browser
  collection), `tracing` JSON (Rust services). Trace query (LogQL):
  `{service=~".+"} |= "<request_id>"` (substring) or `{service=~".+"} | json | request_id="<request_id>"`.
- **Boot:** `docker compose --profile observability up -d` (Alloy `:latest` — pin a release
  tag/digest in prod; Loki `3.4.2`; Grafana `12.1.0`, dev admin password via
  `GRAFANA_ADMIN_PASSWORD`). No app env changes needed; `LOG_LEVEL` still controls each
  service's own logger. Retention: Loki compactor, 30 days (`retention_period: 720h`).
