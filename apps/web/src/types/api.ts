/**
 * API DTO types — response shapes mirroring core-api (docs/CONTRACTS.md).
 * Re-exported from lib/api.ts so existing imports keep working.
 */
import type {
  CustomFieldType,
  IssueLinkType,
  NotificationPrefs,
  PageScope,
  Recurrence,
  IssuePriority,
  IssueStatus,
  ProjectRole,
  UserStatus,
  WorkspaceRole,
} from "@devpulse/shared-types";

export interface User {
  id: string;
  email: string;
  name: string;
  title: string | null;
  timezone: string;
  status: UserStatus;
  notificationPrefs: NotificationPrefs;
  avatarUrl: string | null;
  online: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PresenceItem {
  userId: string;
  online: boolean;
  status: UserStatus;
  lastSeenAt: string | null;
}

export interface Project {
  id: string;
  name: string;
  githubRepoFullName: string | null;
  forgeRepoFullName: string | null;
  keyPrefix: string;
  archivedAt: string | null;
  terminology: string;
  workspaceId: string | null;
  visibility: import("@devpulse/shared-types").ProjectVisibility;
  workspaceDefaultRole: ProjectRole;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceItem {
  id: string;
  name: string;
  role: WorkspaceRole;
  memberCount: number;
  projectCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMember {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  createdAt: string;
  user: {
    id: string;
    email: string;
    name: string;
    title?: string | null;
    timezone?: string;
    status?: UserStatus;
    online?: boolean;
    avatarUrl?: string | null;
    lastSeenAt?: string | null;
  } | null;
}

export interface ProjectMember {
  projectId: string;
  userId: string;
  role: ProjectRole;
  createdAt: string;
  /** direct = explicit ProjectMember; workspace = effective role via
   *  workspace visibility (core-api authz, CONTRACTS §1). */
  source?: "direct" | "workspace";
  openIssuesAssigned?: number;
  user: {
    id: string;
    email: string;
    name: string;
    title?: string | null;
    timezone?: string;
    status?: UserStatus;
    online?: boolean;
    avatarUrl?: string | null;
    lastSeenAt?: string | null;
  } | null;
}

export interface SavedViewQuery {
  status?: IssueStatus;
  priority?: IssuePriority;
  labelId?: string;
  assigneeId?: string;
  q?: string;
}

export interface SavedView {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  query: SavedViewQuery;
  shared: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Invitation {
  id: string;
  projectId: string;
  email: string;
  role: ProjectRole;
  invitedById: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export type InviteResult =
  | { status: "member_added"; member: ProjectMember }
  | { status: "invited"; invitation: Invitation };

export interface LabelItem {
  id: string;
  projectId: string;
  name: string;
  color: string;
  createdAt: string;
}

export interface PlanningProgress {
  total: number;
  byStatus: { open: number; in_progress: number; done: number };
  percentDone: number;
}

export interface CycleItem {
  id: string;
  projectId: string;
  name: string;
  startDate: string;
  endDate: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  progress?: PlanningProgress;
}

export interface MilestoneItem {
  id: string;
  projectId: string;
  name: string;
  description: string;
  dueDate: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  progress?: PlanningProgress;
}

export interface IssueTypeItem {
  id: string;
  projectId: string;
  name: string;
  icon: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomFieldItem {
  id: string;
  projectId: string;
  issueTypeId: string | null;
  name: string;
  type: CustomFieldType;
  options: string[];
  required: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PageItem {
  id: string;
  scope: PageScope;
  projectId: string | null;
  workspaceId: string | null;
  parentId: string | null;
  title: string;
  bodyMd: string;
  locked: boolean;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

export interface PageRevisionItem {
  id: string;
  pageId: string;
  editorId: string;
  title: string;
  bodyMd: string;
  createdAt: string;
}

export interface PageCommentItem {
  id: string;
  pageId: string;
  authorId: string;
  body: string;
  mentions: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ReportPivotRow {
  key: string | null;
  open: number;
  in_progress: number;
  done: number;
  total: number;
}

export interface ReportOverview {
  projectId: string;
  cycleId: string | null;
  milestoneId: string | null;
  days: number;
  generatedAt: string;
  total: number;
  byStatus: { open: number; in_progress: number; done: number };
  percentDone: number;
  estimateByStatus: { open: number; in_progress: number; done: number };
  velocity: { last7Days: number; last14Days: number; inWindow: number };
  avgCycleTimeDays: number | null;
  avgCurrentStatusAgeDays: { open: number | null; in_progress: number | null; done: number | null };
  workload: ReportPivotRow[];
  byPriority: ReportPivotRow[];
  byType: ReportPivotRow[];
  byLabel: ReportPivotRow[];
  blockers: Array<{ id: string; number: number; title: string; status: string }>;
  churn: Array<{ id: string; number: number; title: string; status: string; updates14d: number }>;
  cumulativeFlow: Array<{ date: string; open: number; in_progress: number; done: number }>;
  burndown: Array<{ date: string; remaining: number; ideal: number }>;
  epics: Array<{ id: string; number: number; title: string; status: string; totalIssues: number; doneIssues: number; estimateSum: number }>;
}

export interface IssueTemplateItem {
  id: string;
  projectId: string;
  name: string;
  title: string;
  description: string;
  priority: IssuePriority;
  estimate: number | null;
  issueTypeId: string | null;
  labelIds: string[];
  customValues: Record<string, unknown>;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

export interface RecurringRuleItem {
  id: string;
  projectId: string;
  title: string;
  description: string;
  priority: IssuePriority;
  estimate: number | null;
  assigneeId: string | null;
  issueTypeId: string | null;
  labelIds: string[];
  customValues: Record<string, unknown>;
  recurrence: Recurrence;
  timeOfDay: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: string;
  lastRunSlot: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

export type AutomationAction =
  | { type: "assign"; userId: string }
  | { type: "set_priority"; priority: IssuePriority }
  | { type: "set_status"; status: IssueStatus }
  | { type: "add_label"; labelId: string };

export interface AutomationRuleItem {
  id: string;
  projectId: string;
  name: string;
  trigger: string;
  conditions: {
    status?: IssueStatus;
    priority?: IssuePriority;
    assigneeId?: string;
    labelId?: string;
  };
  actions: AutomationAction[];
  enabled: boolean;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationRunItem {
  id: string;
  ruleId: string;
  projectId: string;
  issueId: string | null;
  trigger: string;
  success: boolean;
  error: string | null;
  actionsApplied: string[];
  createdAt: string;
}

export interface ApiTokenItem {
  id: string;
  name: string;
  scope: "read" | "write";
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface WebhookSubscriptionItem {
  id: string;
  projectId: string;
  url: string;
  events: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryItem {
  id: string;
  subscriptionId: string;
  projectId: string;
  eventType: string;
  status: string;
  statusCode: number | null;
  error: string | null;
  attempts: number;
  nextAttemptAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface InboundHookItem {
  id: string;
  projectId: string;
  name: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PullRequestLinkItem {
  id: string;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  state: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorklogItem {
  id: string;
  userId: string;
  issueId: string;
  date: string;
  minutes: number;
  note: string;
  createdAt: string;
  updatedAt: string;
  issue: { id: string; number: number; title: string; projectId: string } | null;
}

export interface MyTimesheetWeek {
  weekStart: string;
  status: string;
  reviewedById: string | null;
  reviewedAt: string | null;
  totalMinutes: number;
  entries: WorklogItem[];
  byIssue: Array<{ issueId: string; minutes: number; issue: WorklogItem["issue"] }>;
}

export interface PendingTimesheet {
  userId: string;
  weekStart: string;
  status: string;
  totalMinutes: number;
  user: { id: string; email: string; name: string };
}

export interface ServiceDeskItem {
  id: string;
  projectId: string;
  name: string;
  slug: string;
  publicSignup: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RequestTypeItem {
  id: string;
  deskId: string;
  projectId: string;
  name: string;
  description: string;
  formFields: Array<{ key: string; label: string; kind: string; required: boolean; options: string[] }>;
  slaMinutes: number | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DeskTicketItem {
  id: string;
  number: number;
  key: string | null;
  title: string;
  status: IssueStatus;
  priority: IssuePriority;
  customerName: string | null;
  customerEmail: string | null;
  requestType: { id: string; name: string; slaMinutes: number | null } | null;
  assignee: { id: string; name: string; email: string } | null;
  slaDueAt: string | null;
  slaBreached: boolean;
  responded: boolean;
  createdAt: string;
}

export interface IncidentItem {
  id: string;
  issueId: string;
  projectId: string;
  impact: number;
  urgency: number;
  score: number;
  computedPriority: string;
  category: string;
  majorIncident: boolean;
  detectedAt: string;
  resolvedAt: string | null;
  issue: { id: string; number: number; title: string; status: string; priority: string; issueKey: string | null } | null;
}

export interface ProblemItem {
  id: string;
  projectId: string;
  title: string;
  description: string;
  status: string;
  rootCause: string;
  workaround: string;
  createdById: string;
  incidentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChangeRequestItem {
  id: string;
  issueId: string;
  projectId: string;
  changeType: string;
  risk: string;
  status: string;
  implementationPlan: string;
  backoutPlan: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  cabApprovals: Array<{ approverId: string; decision: string; comment: string; at: string }>;
  pir: { outcome: string; notes: string; byId: string; at: string } | null;
  createdById: string;
  createdAt: string;
  issue: { id: string; number: number; title: string; status: string; issueKey: string | null } | null;
}

export interface ItsmReport {
  projectId: string;
  generatedAt: string;
  incidents: { total: number; open: number; major: number; mttaMinutes: number | null; mttrMinutes: number | null; slaBreaches: number };
  problems: { total: number; byStatus: Record<string, number> };
  changes: { total: number; byStatus: Record<string, number>; pirCompletion: number | null };
}

export interface PlanIssueSummary {
  id: string;
  number: number;
  title: string;
  status: string;
  issueKey: string | null;
  estimate: number | null;
  assigneeId: string | null;
  projectId: string;
}

export interface PlanItemRow {
  id: string;
  planId: string | null;
  scenarioId: string | null;
  issueId: string;
  plannedStart: string;
  plannedEnd: string;
  notes: string;
  issue: PlanIssueSummary | null;
}

export interface PlanScenarioSummary {
  id: string;
  name: string;
  capacityPointsPerWeek: number | null;
  itemCount: number;
}

export interface PlanSummary {
  id: string;
  name: string;
  description: string;
  workspaceId: string | null;
  startDate: string;
  endDate: string;
  createdById: string;
  projects: Array<{ id: string; name: string }>;
  itemCount: number;
  scenarioCount: number;
}

export interface PlanDetail extends Omit<PlanSummary, "itemCount" | "scenarioCount"> {
  items: PlanItemRow[];
  scenarios: PlanScenarioSummary[];
}

export interface PlanScenarioDetail extends PlanScenarioSummary {
  planId: string;
  createdAt: string;
  items: PlanItemRow[];
}

export interface PlanCapacity {
  from: string;
  to: string;
  capacityPointsPerWeek: number | null;
  totalPoints: number;
  weeks: Array<{ weekStart: string; loadPoints: number; overCapacity: boolean }>;
  byAssignee: Array<{ userId: string; points: number }>;
  overCapacityWeeks: string[];
}

export interface AssetTypeItem {
  id: string;
  projectId: string;
  name: string;
  description: string;
  schema: Array<{ key: string; label: string; kind: string; required: boolean; options: string[] }>;
  assetCount: number;
}

export interface AssetItem {
  id: string;
  projectId: string;
  typeId: string | null;
  type: { id: string; name: string } | null;
  name: string;
  description: string;
  status: string;
  location: string;
  serialNumber: string;
  attributes: Record<string, unknown>;
}

export interface AssetDetail extends AssetItem {
  dependencies: Array<{ id: string; type: string; asset: { id: string; name: string; status: string } }>;
  dependents: Array<{ id: string; type: string; asset: { id: string; name: string; status: string } }>;
  issues: Array<{ linkId: string; kind: string; issue: { id: string; number: number; title: string; status: string; issueKey: string | null } }>;
}

export interface AssetImpact {
  assetId: string;
  depth: number;
  impacted: Array<{ asset: { id: string; name?: string }; depth: number }>;
  dependsOn: Array<{ asset: { id: string; name?: string }; depth: number }>;
  impactedCount: number;
  affectedIssues: Array<{ assetId: string; kind: string; issue: { id: string; number: number; title: string; status: string; issueKey: string | null } }>;
}

export interface AssetImportPreview {
  rows: Array<{ row: number; name: string; action: string }>;
  errors: Array<{ row: number; message: string }>;
  summary: { total: number; create: number; update: number; errorRows: number };
}

export interface PluginPanel {
  key: string;
  title: string;
  placement: string;
  url: string;
}

export interface PluginItem {
  id: string;
  projectId: string;
  installerId: string;
  name: string;
  version: string;
  description: string;
  webhookUrl: string | null;
  events: string[];
  permissions: string[];
  panels: PluginPanel[];
  enabled: boolean;
  subscriptionId: string | null;
  tokenCount: number;
  secret?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PluginTokenItem {
  id: string;
  pluginId: string;
  issuerId: string;
  name: string;
  scopes: string[];
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  token?: string;
}

export interface IssueLinkItem {
  id: string;
  direction: "out" | "in";
  type: IssueLinkType | "blocked_by";
  issueId: string;
  linkedIssue: { id: string; number: number; title: string; status: IssueStatus };
}

export interface IssueLabelRef {
  id: string;
  name: string;
  color: string;
}

export interface Issue {
  id: string;
  projectId: string;
  number: number;
  key: string | null;
  componentId: string | null;
  versionId: string | null;
  affectedVersionIds: string[];
  voteCount: number;
  votedByMe: boolean;
  title: string;
  description: string;
  status: IssueStatus;
  priority: IssuePriority;
  dueDate: string | null;
  estimate: number | null;
  issueTypeId: string | null;
  customValues: Record<string, unknown>;
  cycleId: string | null;
  milestoneId: string | null;
  parentId: string | null;
  reviewers: string[];
  labels: IssueLabelRef[];
  assigneeId: string | null;
  reporterId: string | null;
  externalSource: string | null;
  externalId: string | null;
  externalNumber: number | null;
  externalUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ComponentItem {
  id: string;
  projectId: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  issueCount?: number;
}

export interface VersionItem {
  id: string;
  projectId: string;
  name: string;
  description: string;
  releaseDate: string | null;
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
  progress?: PlanningProgress;
}

export interface IssueRevisionItem {
  id: string;
  issueId: string;
  editorId: string;
  title: string;
  description: string;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  type: string;
  projectId: string;
  issueId: string | null;
  actorId: string | null;
  issueNumber: number | null;
  message: string;
  readAt: string | null;
  createdAt: string;
  actor: { id: string; email: string; name: string } | null;
}

export interface WatcherItem {
  userId: string;
  createdAt: string;
  user: {
    id: string;
    email: string;
    name: string;
    title: string | null;
    timezone: string;
    status: UserStatus;
  } | null;
}

export interface CommentItem {
  id: string;
  issueId: string;
  parentId: string | null;
  internal: boolean;
  authorId: string;
  body: string;
  mentions: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ActivityItem {
  id: string;
  type: string;
  actorId: string | null;
  subjectType: string | null;
  subjectId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  actor: { id: string; email: string; name: string } | null;
}

export interface AttachmentItem {
  id: string;
  projectId: string;
  issueId: string;
  uploadedById: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

export interface AuthResponse {
  user: User;
  accessToken: string;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** Set false for auth endpoints themselves (never recursive-refresh). */
  auth?: boolean;
}
