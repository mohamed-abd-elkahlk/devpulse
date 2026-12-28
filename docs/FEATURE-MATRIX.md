# Competitor feature matrix → DevPulse plan

> Source: public READMEs/docs of the projects below, checked 2026-12-24.
> This file is the research record; the executable plan is ROADMAP Step 7.
> DevPulse status: ✅ shipped · ◐ partial · — not built (planned slice in
> ROADMAP Step 7) · ✖ non-goal unless product decides otherwise ·
> "saved for later" = backlog in ROADMAP Step 7 (in order: timesheets →
> service desk → ITSM → Plans → CMDB → plugins → code-hosting-via-Forgejo).

Projects surveyed: **Plane** (AGPL, `makeplane/plane`), **Orbit**
(`Noveum/orbit`, Apache-2.0), **Veqsio** (`workizon/veqsio`, AGPL +
Enterprise modules), **Devlane** (`Devlaner/devlane`, MIT), **It's a Plan**
(`croffasia/itsaplan`, AGPL + paid Team/Pro), **Forgejo/Gitea** (forge with
built-in tracker).

## 1. Per-project feature inventory

### Plane

- Work items: rich-text editor, file uploads, sub-properties, related issues
- Cycles (burndown), Modules, saved/shared Views with filters
- Pages/Wiki with rich editor, images/links, notes-to-work-items, AI features
- Real-time Analytics; workspaces with invites/roles; Kanban boards
- Integrations: GitHub two-way issue+comment sync (label-gated), GitLab,
  Bitbucket, Slack, Teams, Sentry
- Importers: Jira, Asana, Linear, ClickUp
- Instance admin ("God mode"); Docker/Kubernetes/AIO self-hosting.
  (Several features are in the paid Commercial edition, not community.)

### Orbit

- Issues: priorities, labels, states, **estimates**, assignees, multiple
  reviewers, relations, similar-issue suggestions; list + drag-drop board
- Sprints/cycles: scope, points, burndown, carryover
- Projects/milestones, workspace project-updates feed with health
- Docs: rich editor, collections, comments, public share links, self-contained
  HTML pages
- Standup view (workspace Kanban filtered per person)
- Analytics: scope, throughput, churn, distributions by assignee/project/label
- Search + saved views (shared or private)
- Realtime WebSocket scoped per-user (Postgres → Redis → hub, cache patching)
- Keyboard-first (Cmd-K, `g` nav, single-key actions)
- MCP server for AI agents (OAuth, permission-scoped tools)
- Notifications inbox with per-event preferences + quiet hours
- Slack (gated): DMs, unfurls, member sync · GitHub: PR↔issue linking
- Auth: passkeys, Google/GitHub OAuth, email OTP (password optional)
- Roles admin/member/contributor/guest; light+dark themes

### Veqsio (largest — Jira parity)

- Issues: types incl. epics/sub-tasks, status categories, priorities,
  resolutions, labels, components, fix/affects versions, links, watchers,
  votes, attachments (thumbnails, signed URLs), change history, clone/move,
  bulk ops, CSV export, per-project keys
- Custom fields (text/number/date/user/select/multi/checkbox/URL) with
  contexts, configurations, screens/screen schemes
- Story points, estimates, worklogs/time-tracking reports
- Rich text: Markdown, @mentions, task lists, paste tables/screenshots,
  threaded comments
- Visual workflows: transitions, conditions, validators, post-functions,
  schemes, transition screens, governance; time-in-status reports;
  description version history (diff/restore)
- Search: JQL with autocomplete/relation functions, saved filters with
  sharing scopes, email digests, Postgres full-text
- Boards: Kanban + Scrum, swimlanes, quick filters, WIP limits, backlog &
  sprint planning, sprint-completion carryover automation
- Initiatives (workspace roll-ups, health updates, timeline), milestones,
  releases page, roadmap with dependencies
- Reports: burndown, velocity, sprint report, cumulative flow, control chart,
  epic report; dashboards with 20+ gadget kinds, default dashboard
- Templates: issue templates, recurring issues (idempotent schedules),
  project templates + copy-settings, archive/restore, signed template
  marketplace
- Approvals: multi-approver rules, reminders, expiry, workflow gating
- Automation rules engine (triggers/conditions/actions + execution history)
- Notifications: SMTP schemes, HMAC outgoing webhooks (retries, delivery
  log), browser push, in-app inbox
- Realtime: live refresh, presence ("also viewing"), typing indicators
- Service desk: customer portal, request types + visual form builder, queues,
  SLA metrics on business calendars, inbound-email channel, CSAT reports
- Pages/wiki with history/comments/restrictions
- Integrations: per-project inbound webhooks (GitHub Actions, Grafana, Sentry
  source), outgoing Slack/Teams/Discord/Mattermost/Telegram; git integration
  GitHub/GitLab/Gitea/Bitbucket (branches/commits/PR/build status on issues,
  smart commits, branch-from-issue, release notes)
- AI: agents as users (scoped run tokens, run log), optional self-hostable AI
  assist (similar issues, summaries, triage, release-note drafts)
- Plugins: out-of-process, manifest + signed webhooks + scoped tokens +
  sandboxed iframe panels
- Identity (Enterprise): OIDC/SAML/SCIM/LDAP provisioning, scoped expiring PATs
- Migration: live Jira import + Jira XML/CSV, Linear/Asana/ClickUp/Redmine,
  Confluence/XWiki; Jira REST v2-compatible API
- Ops: one-command installer, Prometheus/Grafana, OpenTelemetry, structured
  logs, `/metrics`, multi-node, tested backup/restore, OpenAPI reference
- Enterprise modules (paid, separate): Timesheets, Plans (Advanced-Roadmaps
  planning incl. capacity/scenarios/auto-schedule), ITSM, Assets/CMDB
- 13 languages; mobile-responsive

### Devlane

- Issues: description, state, priority, assignees, labels, parent/child links,
  sub-issues, properties sidebar; board + filterable/sortable list, due dates
- Cycles, Modules, saved Views
- Activity feed + rich-text comments (edit/delete, relative timestamps)
- Pages (workspace docs/notes)
- Analytics: overview + work-item analytics (progress/trends)
- Workspace settings (members w/ display names, projects, config);
  instance-admin area; GitHub integration advertised

### It's a Plan

- Per-project issue config: custom fields, labels, states, issue types
- Kanban/table/timeline/calendar views; saved view tabs (filters, fields,
  2-level grouping, per-person ordering)
- Cycles with carryover; subtasks, checklists, attachments, links
  (blocks/relates/duplicates); quick actions; auto-assign on state move
- Dashboards: throughput, burnup + projected completion, breakdown, pulse
- Docs: Markdown tree, revision history, private/locked pages, embedded
  files, comments, issue links; notes boards (sticky canvas)
- Public share links (view/issue/doc, no sign-in)
- Initiatives (team/workspace, table/timeline); project templates + gallery
- Import: Linear, Trello, Plane (Jira/Asana on paid tiers)
- AI agents as members: internal or external CLI runners, triggers via
  @mention/assignment/schedule/state-move, agent workflows, token/cost
  tracking, agent chat; tool integrations (email, Slack, Discord, Telegram,
  Notion, forges…)
- Platform: REST API + OpenAPI + API keys, MCP server, signed outgoing
  webhooks (retries, delivery log), PR auto-linking from 5 forges
  ("Fixes KEY-42" moves the issue), OIDC/SCIM SSO, passkeys/Google,
  multi-channel notifications with preferences, instance administration
- Paid-tier reports: cumulative flow, cycle time, issue age, timesheets,
  pivot; audit log + public forms on Pro
- 15 languages

### Forgejo / Gitea

- Built-in tracker next to the code: issues, labels, milestones, PR links,
  basic boards. Relevant only if code hosting moves in-house.

## 2. DevPulse status vs. the union of features

| Capability | DevPulse today | Source projects |
|---|---|---|
| Workspaces + roles + per-project visibility | ✅ shipped | all |
| Projects, members, invites, RBAC matrix (non-member 404) | ✅ | all |
| Issues: title/desc/status/priority/labels/due date/assignee/reporter | ✅ | all |
| Comments, @mentions, watchers, notification inbox + email jobs | ✅ | all |
| Attachments (MinIO/S3, RBAC-gated streaming; thumbnails → 7m) | ✅ | Plane/Veqsio/Plan |
| Activity/audit log per project | ✅ | all |
| Realtime updates (WS rooms, resync) + presence (online dots) | ✅ | Orbit/Veqsio/Plane |
| Typing indicators | — | Veqsio (7g, optional) |
| GitHub mirror sync (webhook → issues) | ✅ one-way | Plane (two-way), Orbit/Veqsio (PR links) |
| PR ↔ issue linking / state moves on merge | — | Orbit, Plan, Veqsio (7h) |
| Two-way GitHub comment sync | — | Plane (7h, contract change) |
| Board (Kanban) view | — | all (7a) |
| Saved views/filters, bulk edit | ◐ list filters only | all (7a) |
| Table/calendar/timeline/Gantt views | — | Plan/Plane (7a board, 7m table/timeline/Gantt/calendar) |
| Estimates / story points | — | Orbit/Veqsio/Plane (7b) |
| Sub-issues, epics, issue relations (blocks/duplicates) | — | all (7b) |
| Cycles/sprints + burndown | — | Plane/Orbit/Veqsio/Devlane/Plan (7c) |
| Milestones, releases, roadmap/initiatives | — | Veqsio/Plan/Orbit (7c milestones, 7m releases/roadmap) |
| Modules (project subdivisions) | — | Plane/Devlane (7c, if needed) |
| Custom fields per project/type | — | Veqsio/Plan (7d) |
| Configurable statuses/workflows (+ categories, close resolutions) | — fixed enum | Veqsio (7d, careful contract change) |
| Docs/pages/wiki/notes | — | all (7e) |
| Reports/dashboards/analytics (web) | ◐ admin ops stats only | all (7f incl. blockers, burnup ETA, issue age, pivot, gadget widgets) |
| Templates (issue/project), recurring issues | — | Veqsio/Plan (7g) |
| Automation rules engine | — job queue exists, no rules | Veqsio/Plan (7g) |
| Approvals | — | Veqsio (deferred with trigger in Step 7) |
| Outgoing webhooks + delivery log | — | Veqsio/Plan (7h) |
| Slack/Teams/Discord/Mattermost/Telegram notifications | — email only | all (7h; Slack member-sync as stretch) |
| Public REST API keys / scoped PATs | — session JWT only | Veqsio/Plan (7h) |
| Importers (CSV, Linear, Plane, Jira, Asana, ClickUp, Trello, Redmine…) | — | Plane/Veqsio/Plan (7j) |
| Service desk / ITSM / timesheets / CMDB | saved for later (ROADMAP Step 7 backlog, in that order) | Veqsio |
| SSO (OIDC/SAML), SCIM, passkeys/OAuth | — password only | Orbit/Veqsio/Plan (7i) |
| MCP server / AI agents | — | Orbit/Plan/Veqsio (7k) |
| Similar-issue detection | — basic `q` search | Orbit/Veqsio (7k, cheap with PG FTS) |
| Workflow designer (transitions/conditions/validators/post-functions/screens/governance) | — | Veqsio (deferred: only after 7d configurable statuses; trigger = a team asks for gated transitions) |
| Worklogs / time-tracking reports | — | Veqsio (deferred; 7b estimates are points only, timesheets ✖) |
| Profile pictures (uploaded avatars) | ◐ initials only | Veqsio (7m, reuses attachment storage) |
| Clone issue / move issue between projects | — | Veqsio (7m, with field/status checks) |
| Components + fix/affects versions | — | Veqsio (7m, folded into releases) |
| Description version history (diff/restore) | — | Veqsio (7m) |
| Global search / JQL-lite / favourites | ◐ `q` filter exists | Veqsio (7m; saved views in 7a cover favourites) |
| Public share links (read-only, no sign-in) | — | Orbit/Plan (7m, signed+expiring, needs its own authz review) |
| Generic inbound webhooks (external → create/comment issue) | ◐ GitHub webhook only | Veqsio (7h) |
| Standup view (per-person Kanban preset) | — | Orbit (7m, saved-view preset on 7a) |
| Keyboard-first (Cmd-K palette, `g`-nav, single-key actions) | — | Orbit (7m web polish) |
| Relative timestamps (comments/activity) | ◐ locale date strings | Devlane (7m polish) |
| AI summaries / triage suggestions | — | Veqsio (7k, after MCP/tokens; never auto-apply) |
| One-command installer / multi-node HA / metrics endpoint | ◐ compose + logs exist | Veqsio (ops track: Step 3 follow-ups, not Step 7; OpenAPI reference → 7h) |
| Rich-text/Markdown editor (task lists, code blocks, paste tables/images) | ◐ plain textareas | all (7m editor shared by issues/comments/docs) |
| Threaded comments (replies) | — flat list | Veqsio/Plan (7m) |
| Issue types (per-project bug/story/task with own fields) | — single type | Veqsio/Plan (7d, with custom fields) |
| Multiple reviewers per issue | — single assignee | Orbit (7b; assignee stays canonical) |
| Per-issue presence ("also viewing") | ◐ project-room dots only | Veqsio (7m, extend presence frames) |
| Notification preferences (per-event, quiet hours) + browser push | ◐ inbox; no prefs/push | Orbit/Veqsio (7l prefs; push deferred there) |
| Git integration depth (smart commits, branch-from-issue, commit/build status, release notes) | — mirror sync only | Veqsio/Plan (7h) |
| GitLab / Bitbucket / Sentry sources | — GitHub only | Plane/Veqsio (Step 2 GitLab; Sentry via 7h inbound) |
| Votes / reactions on issues | — | Veqsio (7m, small) |
| Project archive/restore | — | Veqsio (7m, `archivedAt` flag) |
| Template marketplace (signed catalog) | saved for later (after plugins) | Veqsio |
| Plans: capacity / what-if / auto-schedule | saved for later (after 7b/7c) | Veqsio |
| Public forms / help portal | — | Plan (✖ service-desk family) |
| Jira-compatible REST API | — | Veqsio (deferred; only with a migration trigger) |
| LDAP directory | — | Veqsio (7i) |
| Email OTP / passwordless sign-in | — | Orbit (7i) |
| Guest access | ◐ viewer/commenter baselines | Orbit (7i invites; no separate guest role) |
| Light/dark themes | ✅ shipped (Step 4) | Orbit |
| Mobile-responsive web | ✅ shipped | Veqsio |
| Code hosting (forge) | saved for later — integrate Forgejo/Gitea via 7h, do not build | Forgejo/Gitea |
| Workspace-level audit/activity feed | ◐ project activity + admin audit only | Plan (7m stretch) |
| Per-project issue keys (`ABC-123` text keys, prefix per project) | ◐ numeric `#123` only | Veqsio (7m; keys derived alongside numbers, referenced by commits/chat) |
| Workspace email invitations (pending invite for new emails) | ◐ project invites only | all (7m, reuse invitation machinery) |
| Instance-settings console (mail, storage limits, auth config) | ◐ platform-admin accounts only | Plane/Plan (ops track, Step 3 follow-ups) |
| Kubernetes manifests / AIO self-host image | ◐ compose only | Plane (ops track, Step 3 follow-ups) |
| Issue peek/quick preview + copy-as-prompt | — full page only | Veqsio (7m) |
| Plugins | saved for later (after 7h webhooks/tokens) | Veqsio |
| i18n (multi-language UI) + terminology option | — English (plan: **Arabic + English only**) | Veqsio/Plan ship 13–15 languages; DevPulse scope is en/ar with RTL-aware layout (7l i18n, 7m terminology) |
| Centralized log service + platform-admin BFF/audit | ✅ shipped (differentiator) | — (Veqsio ops is closest) |
| Shared-types package (`ROLE.*` enums) | ✅ shipped | Orbit has `packages/shared` too |

## 3. DevPulse differentiators to keep

- Microservice split with least-privilege internal tokens (WS/webhook/admin
  tokens are non-interchangeable) — competitors are mostly monoliths.
- Strict authz: non-members get 404 (no enumeration), grant hierarchy,
  last-owner guards, effective-role resolution for workspace visibility.
- Transactional outbox-style side effects (jobs + activity + notifications in
  the mutation tx) and best-effort realtime with refetch-as-truth
  (deliberate divergence from Orbit's cache-patching: refetch is simpler
  and self-healing at our scale; revisit only if profiling demands it).
- Centralized logging pipeline (Alloy → Loki → Grafana, request-id tracing
  across services) and a separate platform-admin identity/audit system.
- Attachment delivery via authenticated streaming instead of expiring
  signed URLs (stricter: no URL lifetime to configure or leak).
