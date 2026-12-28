/**
 * Shared contract enums + constants for web, admin, and core-api.
 *
 * Why this exists: the same enums (user/issue/project/workspace/platform
 * roles and statuses) were hand-copied into each app's API client and zod
 * schemas, so a contract change had to be made in three places and could
 * silently drift. This package is now the single source for the primitive
 * enums and rank tables; DTO interfaces stay in each app's api client
 * (they describe that app's wire shape), and core-api's Prisma enums remain
 * the DB source of truth — values here MUST match prisma/schema.prisma.
 *
 * Usage (enum-style, like Prisma/client enums):
 *   import { ROLE, WORKSPACE_ROLE, USER_STATUS } from "@devpulse/shared-types";
 *   if (role === ROLE.OWNER) { ... }
 * The `*_ROLES`/`*_STATUSES` arrays are derived from the same objects for
 * zod schemas (`z.enum(ROLE_VALUES)`), and `*_ROLE_RANK` records give the
 * privilege ordering used by grant-hierarchy checks. Consumed as TS source:
 * Next apps list it in `transpilePackages`; core-api runs via tsx/vitest.
 */

/** Custom field kinds on issues (Step 7d, Prisma `CustomFieldType`). */
export const CUSTOM_FIELD_TYPE = {
  TEXT: "text",
  NUMBER: "number",
  DATE: "date",
  SELECT: "select",
  MULTI_SELECT: "multi_select",
  USER: "user",
  CHECKBOX: "checkbox",
  URL: "url",
} as const;
export const CUSTOM_FIELD_TYPES = [
  CUSTOM_FIELD_TYPE.TEXT,
  CUSTOM_FIELD_TYPE.NUMBER,
  CUSTOM_FIELD_TYPE.DATE,
  CUSTOM_FIELD_TYPE.SELECT,
  CUSTOM_FIELD_TYPE.MULTI_SELECT,
  CUSTOM_FIELD_TYPE.USER,
  CUSTOM_FIELD_TYPE.CHECKBOX,
  CUSTOM_FIELD_TYPE.URL,
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

/** Page scope (Step 7e): attached to a project or to a whole workspace. */
export const PAGE_SCOPE = {
  PROJECT: "project",
  WORKSPACE: "workspace",
} as const;
export const PAGE_SCOPES = [PAGE_SCOPE.PROJECT, PAGE_SCOPE.WORKSPACE] as const;
export type PageScope = (typeof PAGE_SCOPES)[number];

/** Automation rule triggers (Step 7g). */
export const AUTOMATION_TRIGGER = {
  ISSUE_CREATED: "issue_created",
  ISSUE_STATUS_CHANGED: "issue_status_changed",
  ISSUE_ASSIGNED: "issue_assigned",
} as const;
export const AUTOMATION_TRIGGERS = [
  AUTOMATION_TRIGGER.ISSUE_CREATED,
  AUTOMATION_TRIGGER.ISSUE_STATUS_CHANGED,
  AUTOMATION_TRIGGER.ISSUE_ASSIGNED,
] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

/** Automation rule action kinds (Step 7g). */
export const AUTOMATION_ACTION_TYPE = {
  ASSIGN: "assign",
  SET_PRIORITY: "set_priority",
  SET_STATUS: "set_status",
  ADD_LABEL: "add_label",
} as const;
export const AUTOMATION_ACTION_TYPES = [
  AUTOMATION_ACTION_TYPE.ASSIGN,
  AUTOMATION_ACTION_TYPE.SET_PRIORITY,
  AUTOMATION_ACTION_TYPE.SET_STATUS,
  AUTOMATION_ACTION_TYPE.ADD_LABEL,
] as const;
export type AutomationActionType = (typeof AUTOMATION_ACTION_TYPES)[number];

/** Recurring-issue schedules (Step 7g). */
export const RECURRENCE = {
  DAILY: "daily",
  WEEKDAYS: "weekdays",
  MONTHLY: "monthly",
} as const;
export const RECURRENCES = [RECURRENCE.DAILY, RECURRENCE.WEEKDAYS, RECURRENCE.MONTHLY] as const;
export type Recurrence = (typeof RECURRENCES)[number];

/** Scoped personal API tokens (Step 7h): read-only or full write as the user. */
export const API_TOKEN_SCOPE = {
  READ: "read",
  WRITE: "write",
} as const;
export const API_TOKEN_SCOPES = [API_TOKEN_SCOPE.READ, API_TOKEN_SCOPE.WRITE] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

/** Outgoing webhook event kinds (Step 7h). */
export const WEBHOOK_EVENT = {
  ISSUE_CREATED: "issue.created",
  ISSUE_UPDATED: "issue.updated",
  COMMENT_CREATED: "comment.created",
  SLA_BREACHED: "sla.breached",
} as const;
export const WEBHOOK_EVENTS = [
  WEBHOOK_EVENT.ISSUE_CREATED,
  WEBHOOK_EVENT.ISSUE_UPDATED,
  WEBHOOK_EVENT.COMMENT_CREATED,
  WEBHOOK_EVENT.SLA_BREACHED,
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Digest email frequency (Step 7l). DevPulse ships Arabic + English only. */
export const DIGEST_FREQUENCY = {
  OFF: "off",
  DAILY: "daily",
  WEEKLY: "weekly",
} as const;
export const DIGEST_FREQUENCIES = [DIGEST_FREQUENCY.OFF, DIGEST_FREQUENCY.DAILY, DIGEST_FREQUENCY.WEEKLY] as const;
export type DigestFrequency = (typeof DIGEST_FREQUENCIES)[number];

/** Per-user notification preferences (Step 7l); absent keys default on. */
export interface NotificationPrefs {
  assigned?: boolean;
  commented?: boolean;
  mentioned?: boolean;
  status_changed?: boolean;
  updated?: boolean;
  digest?: DigestFrequency;
  quietStart?: string | null; // "HH:MM" in the user's timezone
  quietEnd?: string | null;
}

/** Project terminology for issues (Step 7m, owner-set per project). */
export const TERMINOLOGY = {
  ISSUE: "issue",
  WORK_ITEM: "work_item",
  TICKET: "ticket",
  TASK: "task",
} as const;
export const TERMINOLOGIES = [TERMINOLOGY.ISSUE, TERMINOLOGY.WORK_ITEM, TERMINOLOGY.TICKET, TERMINOLOGY.TASK] as const;
export type Terminology = (typeof TERMINOLOGIES)[number];

/** Weekly timesheet lifecycle (Step 7h-backlog/Timesheets). */
export const TIMESHEET_STATUS = {
  DRAFT: "draft",
  SUBMITTED: "submitted",
  APPROVED: "approved",
  REJECTED: "rejected",
  LOCKED: "locked",
} as const;
export const TIMESHEET_STATUSES = [
  TIMESHEET_STATUS.DRAFT,
  TIMESHEET_STATUS.SUBMITTED,
  TIMESHEET_STATUS.APPROVED,
  TIMESHEET_STATUS.REJECTED,
  TIMESHEET_STATUS.LOCKED,
] as const;
export type TimesheetStatus = (typeof TIMESHEET_STATUSES)[number];

/** ITSM (backlog #3): problem lifecycle. */
export const PROBLEM_STATUS = {
  OPEN: "open",
  INVESTIGATING: "investigating",
  KNOWN_ERROR: "known_error",
  RESOLVED: "resolved",
  CLOSED: "closed",
} as const;
export const PROBLEM_STATUSES = [
  PROBLEM_STATUS.OPEN, PROBLEM_STATUS.INVESTIGATING, PROBLEM_STATUS.KNOWN_ERROR,
  PROBLEM_STATUS.RESOLVED, PROBLEM_STATUS.CLOSED,
] as const;
export type ProblemStatus = (typeof PROBLEM_STATUSES)[number];

/** ITSM change types (backlog #3). */
export const CHANGE_TYPE = { STANDARD: "standard", NORMAL: "normal", EMERGENCY: "emergency" } as const;
export const CHANGE_TYPES = [CHANGE_TYPE.STANDARD, CHANGE_TYPE.NORMAL, CHANGE_TYPE.EMERGENCY] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];

/** ITSM change risk. */
export const CHANGE_RISK = { LOW: "low", MEDIUM: "medium", HIGH: "high" } as const;
export const CHANGE_RISKS = [CHANGE_RISK.LOW, CHANGE_RISK.MEDIUM, CHANGE_RISK.HIGH] as const;
export type ChangeRisk = (typeof CHANGE_RISKS)[number];

/** ITSM change lifecycle: proposed → cab_review → approved → scheduled → implemented → reviewed (PIR done); rejected from review. */
export const CHANGE_STATUS = {
  PROPOSED: "proposed", CAB_REVIEW: "cab_review", APPROVED: "approved",
  SCHEDULED: "scheduled", IMPLEMENTED: "implemented", REVIEWED: "reviewed", REJECTED: "rejected",
} as const;
export const CHANGE_STATUSES = [
  CHANGE_STATUS.PROPOSED, CHANGE_STATUS.CAB_REVIEW, CHANGE_STATUS.APPROVED,
  CHANGE_STATUS.SCHEDULED, CHANGE_STATUS.IMPLEMENTED, CHANGE_STATUS.REVIEWED, CHANGE_STATUS.REJECTED,
] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];

/** Post-implementation review outcome. */
export const PIR_OUTCOME = { SUCCESS: "success", PARTIAL: "partial", FAILED: "failed" } as const;
export const PIR_OUTCOMES = [PIR_OUTCOME.SUCCESS, PIR_OUTCOME.PARTIAL, PIR_OUTCOME.FAILED] as const;
export type PirOutcome = (typeof PIR_OUTCOMES)[number];

/** CMDB asset lifecycle (backlog #5). */
export const ASSET_STATUS = { ACTIVE: "active", MAINTENANCE: "maintenance", RETIRED: "retired" } as const;
export const ASSET_STATUSES = [ASSET_STATUS.ACTIVE, ASSET_STATUS.MAINTENANCE, ASSET_STATUS.RETIRED] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

/** CMDB dependency edge kinds: from-asset → to-asset. */
export const ASSET_DEPENDENCY_TYPE = {
  DEPENDS_ON: "depends_on", HOSTED_BY: "hosted_by", CONNECTS_TO: "connects_to", PART_OF: "part_of",
} as const;
export const ASSET_DEPENDENCY_TYPES = [
  ASSET_DEPENDENCY_TYPE.DEPENDS_ON, ASSET_DEPENDENCY_TYPE.HOSTED_BY,
  ASSET_DEPENDENCY_TYPE.CONNECTS_TO, ASSET_DEPENDENCY_TYPE.PART_OF,
] as const;
export type AssetDependencyType = (typeof ASSET_DEPENDENCY_TYPES)[number];

/** CMDB asset↔issue link kinds. */
export const ASSET_ISSUE_KIND = { RELATED: "related", AFFECTED: "affected", CAUSED_BY: "caused_by" } as const;
export const ASSET_ISSUE_KINDS = [ASSET_ISSUE_KIND.RELATED, ASSET_ISSUE_KIND.AFFECTED, ASSET_ISSUE_KIND.CAUSED_BY] as const;
export type AssetIssueKind = (typeof ASSET_ISSUE_KINDS)[number];

/** Plugin API scopes (backlog #6): tokens may not exceed the manifest. */
export const PLUGIN_SCOPE = {
  ISSUES_READ: "issues:read",
  ISSUES_WRITE: "issues:write",
  COMMENTS_WRITE: "comments:write",
  PROJECTS_READ: "projects:read",
} as const;
export const PLUGIN_SCOPES = [
  PLUGIN_SCOPE.ISSUES_READ, PLUGIN_SCOPE.ISSUES_WRITE,
  PLUGIN_SCOPE.COMMENTS_WRITE, PLUGIN_SCOPE.PROJECTS_READ,
] as const;
export type PluginScope = (typeof PLUGIN_SCOPES)[number];

/** Sandboxed plugin panel placements (rendered as sandboxed iframes; no plugin code runs server-side). */
export const PLUGIN_PANEL_PLACEMENT = { ISSUE_SIDEBAR: "issue_sidebar", PROJECT_HEADER: "project_header" } as const;
export const PLUGIN_PANEL_PLACEMENTS = [PLUGIN_PANEL_PLACEMENT.ISSUE_SIDEBAR, PLUGIN_PANEL_PLACEMENT.PROJECT_HEADER] as const;
export type PluginPanelPlacement = (typeof PLUGIN_PANEL_PLACEMENTS)[number];

/** Manual availability status shown on profiles (Prisma `UserStatus`). */
export const USER_STATUS = {
  AVAILABLE: "available",
  BUSY: "busy",
  AWAY: "away",
  FOCUS: "focus",
} as const;
export const USER_STATUSES = [
  USER_STATUS.AVAILABLE,
  USER_STATUS.BUSY,
  USER_STATUS.AWAY,
  USER_STATUS.FOCUS,
] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const ISSUE_STATUS = {
  OPEN: "open",
  IN_PROGRESS: "in_progress",
  DONE: "done",
} as const;
export const ISSUE_STATUSES = [ISSUE_STATUS.OPEN, ISSUE_STATUS.IN_PROGRESS, ISSUE_STATUS.DONE] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

export const ISSUE_PRIORITY = {
  NONE: "none",
  LOW: "low",
  MEDIUM: "medium",
  HIGH: "high",
  URGENT: "urgent",
} as const;
export const ISSUE_PRIORITIES = [
  ISSUE_PRIORITY.NONE,
  ISSUE_PRIORITY.LOW,
  ISSUE_PRIORITY.MEDIUM,
  ISSUE_PRIORITY.HIGH,
  ISSUE_PRIORITY.URGENT,
] as const;
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number];

/** Typed relations between issues (Step 7b). `blocks` is directional:
 *  A blocks B reads "A blocks B"; the inverse view derives "blocked_by".
 *  `relates` and `duplicates` are stored directionally as created. */
export const ISSUE_LINK_TYPE = {
  BLOCKS: "blocks",
  RELATES: "relates",
  DUPLICATES: "duplicates",
} as const;
export const ISSUE_LINK_TYPES = [
  ISSUE_LINK_TYPE.BLOCKS,
  ISSUE_LINK_TYPE.RELATES,
  ISSUE_LINK_TYPE.DUPLICATES,
] as const;
export type IssueLinkType = (typeof ISSUE_LINK_TYPES)[number];

/** Project-scoped roles (Prisma `Role`). Rank: higher = more privilege. */
export const ROLE = {
  OWNER: "owner",
  MAINTAINER: "maintainer",
  MEMBER: "member",
  COMMENTER: "commenter",
  VIEWER: "viewer",
} as const;
export const PROJECT_ROLES = [
  ROLE.OWNER,
  ROLE.MAINTAINER,
  ROLE.MEMBER,
  ROLE.COMMENTER,
  ROLE.VIEWER,
] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];
/** Alias matching the Prisma enum name. */
export type Role = ProjectRole;

export const PROJECT_ROLE_RANK: Record<ProjectRole, number> = {
  [ROLE.VIEWER]: 0,
  [ROLE.COMMENTER]: 1,
  [ROLE.MEMBER]: 2,
  [ROLE.MAINTAINER]: 3,
  [ROLE.OWNER]: 4,
};

/** Workspace-scoped roles (above projects). The assigner picks the role;
 *  grant hierarchy (nobody grants >= own rank, workspace owner excepted)
 *  is enforced in core-api, mirroring project roles. */
export const WORKSPACE_ROLE = {
  OWNER: "owner",
  ADMIN: "admin",
  MEMBER: "member",
} as const;
export const WORKSPACE_ROLES = [WORKSPACE_ROLE.OWNER, WORKSPACE_ROLE.ADMIN, WORKSPACE_ROLE.MEMBER] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const WORKSPACE_ROLE_RANK: Record<WorkspaceRole, number> = {
  [WORKSPACE_ROLE.MEMBER]: 0,
  [WORKSPACE_ROLE.ADMIN]: 1,
  [WORKSPACE_ROLE.OWNER]: 2,
};

/** Per-project visibility inside a workspace (creator/owner-assigned):
 *  private = explicit project members only; workspace = every workspace
 *  member gets at least the project's assigned default role. */
export const PROJECT_VISIBILITY = {
  PRIVATE: "private",
  WORKSPACE: "workspace",
} as const;
export const PROJECT_VISIBILITIES = [PROJECT_VISIBILITY.PRIVATE, PROJECT_VISIBILITY.WORKSPACE] as const;
export type ProjectVisibility = (typeof PROJECT_VISIBILITIES)[number];

/** Platform-admin roles for the admin BFF (apps/admin), stored in core-api. */
export const PLATFORM_ADMIN_ROLE = {
  VIEWER: "viewer",
  OPERATOR: "operator",
  PLATFORM_ADMIN: "platform_admin",
} as const;
export const PLATFORM_ADMIN_ROLES = [
  PLATFORM_ADMIN_ROLE.VIEWER,
  PLATFORM_ADMIN_ROLE.OPERATOR,
  PLATFORM_ADMIN_ROLE.PLATFORM_ADMIN,
] as const;
export type PlatformAdminRole = (typeof PLATFORM_ADMIN_ROLES)[number];

export const PLATFORM_ADMIN_ROLE_RANK: Record<PlatformAdminRole, number> = {
  [PLATFORM_ADMIN_ROLE.VIEWER]: 0,
  [PLATFORM_ADMIN_ROLE.OPERATOR]: 1,
  [PLATFORM_ADMIN_ROLE.PLATFORM_ADMIN]: 2,
};
