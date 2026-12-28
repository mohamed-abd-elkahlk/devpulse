/**
 * API client — the only place tokens live.
 *
 * Why this works (single-flight refresh): access tokens expire every 15 min,
 * so parallel screens routinely 401 at the same moment. Without single-flight,
 * each screen fires its own POST /auth/refresh; the core rotates the refresh
 * token on first use, so the losers look like token theft and get the whole
 * family revoked (forced logout). Sharing ONE in-flight refresh promise means
 * N concurrent 401s cause exactly one refresh, then each request retries once
 * with the fresh token. The api.test.ts storm test breaks if this is removed.
 * Tokens stay in module memory only — never localStorage (XSS exfiltration).
 */
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

// Primitive enums live in @devpulse/shared-types (single source with
// admin/core-api); re-exported here so existing imports from "./api.js"
// keep working unchanged.
export type {
  AutomationActionType,
  NotificationPrefs,
  AutomationTrigger,
  CustomFieldType,
  PageScope,
  IssueLinkType,
  IssuePriority,
  IssueStatus,
  ProjectRole,
  ProjectVisibility,
  Recurrence,
  Terminology,
  UserStatus,
  WorkspaceRole,
} from "@devpulse/shared-types";
export {
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_ACTION_TYPE,
  AUTOMATION_TRIGGERS,
  AUTOMATION_TRIGGER,
  CUSTOM_FIELD_TYPES,
  CUSTOM_FIELD_TYPE,
  ISSUE_LINK_TYPES,
  ISSUE_LINK_TYPE,
  ISSUE_PRIORITIES,
  ISSUE_PRIORITY,
  ISSUE_STATUSES,
  ISSUE_STATUS,
  PLATFORM_ADMIN_ROLE,
  PLATFORM_ADMIN_ROLES,
  PROJECT_ROLES,
  PROJECT_ROLE_RANK,
  PROJECT_VISIBILITIES,
  PROJECT_VISIBILITY,
  RECURRENCES,
  RECURRENCE,
  TERMINOLOGIES,
  TERMINOLOGY,
  ROLE,
  USER_STATUSES,
  USER_STATUS,
  WORKSPACE_ROLES,
  WORKSPACE_ROLE,
} from "@devpulse/shared-types";
import type {
  AutomationActionType,
  AutomationTrigger,
  CustomFieldType,
  IssueLinkType,
  NotificationPrefs,
  PageScope,
  Recurrence,
  Terminology,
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

export const memberLabel = (m: ProjectMember): string =>
  m.user ? `${m.user.name} (${m.user.email})` : m.userId.slice(0, 8);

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

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = n / 1024;
  let unit = units[0] as string;
  for (let i = 1; i < units.length && value >= 1024; i++) {
    value /= 1024;
    unit = units[i] as string;
  }
  return `${Number(value.toFixed(1))} ${unit}`;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

export interface AuthResponse {
  user: User;
  accessToken: string;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let accessToken: string | null = null;
let refreshInFlight: Promise<AuthResponse> | null = null;

export function __setAccessToken(token: string | null): void {
  accessToken = token;
}
export function __getAccessToken(): string | null {
  return accessToken;
}
export function __resetAuthState(): void {
  accessToken = null;
  refreshInFlight = null;
}

interface ErrorBody {
  error?: { code?: string; message?: string };
}

async function parseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Entry-point correlation id: every browser request carries a fresh
 *  x-request-id so one user action traces web → core-api → jobs/ws in logs. */
function correlationHeaders(): Record<string, string> {
  return { "x-request-id": crypto.randomUUID() };
}

async function rawRequest(
  path: string,
  init: { method?: string; body?: unknown },
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = correlationHeaders();
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? "GET",
    headers,
    credentials: "include",
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: await parseBody(res) };
}

export async function refreshSession(): Promise<AuthResponse> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const res = await fetch(`${API_URL}/api/v1/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...correlationHeaders() },
      });
      const body = (await parseBody(res)) as AuthResponse & ErrorBody;
      if (!res.ok) {
        accessToken = null;
        throw new ApiClientError(
          res.status,
          body.error?.code ?? "UNAUTHORIZED",
          body.error?.message ?? "Session expired",
        );
      }
      accessToken = body.accessToken;
      return body;
    })().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** Set false for auth endpoints themselves (never recursive-refresh). */
  auth?: boolean;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const auth = options.auth ?? true;
  const init = { method: options.method ?? "GET", body: options.body };

  let res = await rawRequest(path, init);
  if (res.status === 401 && auth && !path.startsWith("/api/v1/auth/")) {
    await refreshSession(); // shared single-flight; throws (and clears token) on failure
    res = await rawRequest(path, init); // exactly one retry
  }
  if (res.status === 401 && auth) {
    accessToken = null;
  }
  if (res.status < 200 || res.status >= 300) {
    const err = res.body as ErrorBody | undefined;
    throw new ApiClientError(
      res.status,
      err?.error?.code ?? "INTERNAL",
      err?.error?.message ?? `Request failed (${res.status})`,
    );
  }
  return res.body as T;
}

/** Authenticated fetch for non-JSON bodies (multipart upload, blob
 *  download): same single-flight refresh + one retry as apiRequest, but
 *  without forcing a JSON content type. */
async function authedFetch(path: string, init: RequestInit): Promise<Response> {
  const run = () => {
    const headers = new Headers(init.headers);
    if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
    return fetch(`${API_URL}${path}`, { ...init, headers, credentials: "include" });
  };
  let res = await run();
  if (res.status === 401) {
    await refreshSession();
    res = await run();
  }
  return res;
}

async function requireOk(res: Response): Promise<unknown> {
  const body = await parseBody(res);
  if (res.status < 200 || res.status >= 300) {
    const err = body as ErrorBody | undefined;
    throw new ApiClientError(
      res.status,
      err?.error?.code ?? "INTERNAL",
      err?.error?.message ?? `Request failed (${res.status})`,
    );
  }
  return body;
}

function qs(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export const api = {
  register: async (input: {
    email: string;
    name: string;
    password: string;
    inviteToken?: string;
  }): Promise<AuthResponse> => {
    const res = await apiRequest<AuthResponse>("/api/v1/auth/register", {
      method: "POST",
      body: input,
      auth: false,
    });
    accessToken = res.accessToken;
    return res;
  },
  login: async (input: { email: string; password: string }): Promise<AuthResponse> => {
    const res = await apiRequest<AuthResponse>("/api/v1/auth/login", {
      method: "POST",
      body: input,
      auth: false,
    });
    accessToken = res.accessToken;
    return res;
  },
  requestOtp: (email: string) =>
    apiRequest<{ sent: boolean }>("/api/v1/auth/otp/request", {
      method: "POST",
      body: { email },
      auth: false,
    }),
  verifyOtp: async (input: { email: string; code: string }): Promise<AuthResponse> => {
    const res = await apiRequest<AuthResponse>("/api/v1/auth/otp/verify", {
      method: "POST",
      body: input,
      auth: false,
    });
    accessToken = res.accessToken;
    return res;
  },
  logout: async (): Promise<void> => {
    try {
      await apiRequest<void>("/api/v1/auth/logout", { method: "POST", auth: false });
    } finally {
      accessToken = null;
    }
  },
  me: () => apiRequest<User>("/api/v1/me"),
  updateMyProfile: (input: {
    name?: string;
    title?: string | null;
    timezone?: string;
    status?: UserStatus;
    notificationPrefs?: NotificationPrefs;
  }) => apiRequest<User>("/api/v1/me/profile", { method: "PATCH", body: input }),
  heartbeatPresence: () => apiRequest<PresenceItem>("/api/v1/me/presence", { method: "POST", body: {} }),
  listMyTokens: () => apiRequest<{ items: ApiTokenItem[] }>("/api/v1/me/tokens"),
  createMyToken: (input: { name: string; scope: "read" | "write"; expiresInDays?: number }) =>
    apiRequest<ApiTokenItem & { token: string }>("/api/v1/me/tokens", { method: "POST", body: input }),
  revokeMyToken: (id: string) =>
    apiRequest<void>(`/api/v1/me/tokens/${id}`, { method: "DELETE" }),
  listWebhooks: (projectId: string) =>
    apiRequest<{ items: WebhookSubscriptionItem[] }>(`/api/v1/projects/${projectId}/webhooks`),
  createWebhook: (projectId: string, input: { url: string; events: string[] }) =>
    apiRequest<WebhookSubscriptionItem & { secret: string }>(`/api/v1/projects/${projectId}/webhooks`, {
      method: "POST",
      body: input,
    }),
  deleteWebhook: (projectId: string, subId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/webhooks/${subId}`, { method: "DELETE" }),
  listWebhookDeliveries: (projectId: string) =>
    apiRequest<Paginated<WebhookDeliveryItem>>(`/api/v1/projects/${projectId}/webhook-deliveries`),
  listInboundHooks: (projectId: string) =>
    apiRequest<{ items: InboundHookItem[] }>(`/api/v1/projects/${projectId}/integrations/inbound`),
  createInboundHook: (projectId: string, input: { name: string }) =>
    apiRequest<InboundHookItem & { secret: string }>(`/api/v1/projects/${projectId}/integrations/inbound`, {
      method: "POST",
      body: input,
    }),
  deleteInboundHook: (projectId: string, hookId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/integrations/inbound/${hookId}`, { method: "DELETE" }),
  listPullRequests: (issueId: string) =>
    apiRequest<{ items: PullRequestLinkItem[] }>(`/api/v1/issues/${issueId}/pull-requests`),

  listProjects: (cursor?: string) =>
    apiRequest<Paginated<Project>>(`/api/v1/projects${qs({ cursor })}`),
  getProject: (id: string) => apiRequest<Project>(`/api/v1/projects/${id}`),
  createProject: (input: {
    name: string;
    githubRepoFullName?: string | null;
    workspaceId?: string | null;
    visibility?: import("@devpulse/shared-types").ProjectVisibility;
    workspaceDefaultRole?: ProjectRole;
  }) => apiRequest<Project>("/api/v1/projects", { method: "POST", body: input }),
  updateProject: (
    id: string,
    input: {
      name?: string;
      githubRepoFullName?: string | null;
      forgeRepoFullName?: string | null;
      visibility?: import("@devpulse/shared-types").ProjectVisibility;
      workspaceDefaultRole?: ProjectRole;
      keyPrefix?: string | null;
      terminology?: Terminology;
      archived?: boolean;
    },
  ) => apiRequest<Project>(`/api/v1/projects/${id}`, { method: "PATCH", body: input }),

  listWorkspaces: () => apiRequest<{ items: WorkspaceItem[] }>("/api/v1/workspaces"),
  createWorkspace: (input: { name: string }) =>
    apiRequest<WorkspaceItem>("/api/v1/workspaces", { method: "POST", body: input }),
  getWorkspace: (id: string) => apiRequest<WorkspaceItem>(`/api/v1/workspaces/${id}`),
  updateWorkspace: (id: string, input: { name: string }) =>
    apiRequest<WorkspaceItem>(`/api/v1/workspaces/${id}`, { method: "PATCH", body: input }),
  listWorkspaceMembers: (workspaceId: string) =>
    apiRequest<{ items: WorkspaceMember[] }>(`/api/v1/workspaces/${workspaceId}/members`),
  addWorkspaceMember: (workspaceId: string, input: { email: string; role?: WorkspaceRole }) =>
    apiRequest<WorkspaceMember>(`/api/v1/workspaces/${workspaceId}/members`, {
      method: "POST",
      body: input,
    }),
  updateWorkspaceMember: (workspaceId: string, userId: string, role: WorkspaceRole) =>
    apiRequest<WorkspaceMember>(`/api/v1/workspaces/${workspaceId}/members/${userId}`, {
      method: "PATCH",
      body: { role },
    }),
  removeWorkspaceMember: (workspaceId: string, userId: string) =>
    apiRequest<void>(`/api/v1/workspaces/${workspaceId}/members/${userId}`, { method: "DELETE" }),
  listWorkspaceProjects: (workspaceId: string) =>
    apiRequest<Paginated<Project>>(`/api/v1/workspaces/${workspaceId}/projects`),
  deleteProject: (id: string) =>
    apiRequest<void>(`/api/v1/projects/${id}`, { method: "DELETE" }),
  listActivity: (projectId: string, cursor?: string) =>
    apiRequest<Paginated<ActivityItem>>(
      `/api/v1/projects/${projectId}/activity${qs({ cursor })}`,
    ),
  sendGithubTestEvent: (id: string) =>
    apiRequest<{ status: string }>(`/api/v1/projects/${id}/github/test-event`, {
      method: "POST",
    }),

  listMembers: (projectId: string) =>
    apiRequest<{ items: ProjectMember[] }>(`/api/v1/projects/${projectId}/members`),
  listPresence: (projectId: string) =>
    apiRequest<{ items: PresenceItem[] }>(`/api/v1/projects/${projectId}/presence`),
  listViews: (projectId: string) =>
    apiRequest<{ items: SavedView[] }>(`/api/v1/projects/${projectId}/views`),
  createView: (projectId: string, input: { name: string; query: SavedViewQuery; shared?: boolean }) =>
    apiRequest<SavedView>(`/api/v1/projects/${projectId}/views`, { method: "POST", body: input }),
  updateView: (
    projectId: string,
    viewId: string,
    input: Partial<Pick<SavedView, "name" | "query" | "shared">>,
  ) => apiRequest<SavedView>(`/api/v1/projects/${projectId}/views/${viewId}`, { method: "PATCH", body: input }),
  deleteView: (projectId: string, viewId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/views/${viewId}`, { method: "DELETE" }),
  addMember: (projectId: string, email: string) =>
    apiRequest<ProjectMember>(`/api/v1/projects/${projectId}/members`, {
      method: "POST",
      body: { email },
    }),
  removeMember: (projectId: string, userId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/members/${userId}`, { method: "DELETE" }),
  updateMemberRole: (projectId: string, userId: string, role: ProjectRole) =>
    apiRequest<ProjectMember>(`/api/v1/projects/${projectId}/members/${userId}`, {
      method: "PATCH",
      body: { role },
    }),
  inviteMember: (projectId: string, email: string, role?: ProjectRole) =>
    apiRequest<InviteResult>(`/api/v1/projects/${projectId}/invitations`, {
      method: "POST",
      body: role ? { email, role } : { email },
    }),
  listInvitations: (projectId: string) =>
    apiRequest<{ items: Invitation[] }>(`/api/v1/projects/${projectId}/invitations`),
  revokeInvitation: (projectId: string, invitationId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/invitations/${invitationId}`, {
      method: "DELETE",
    }),
  acceptInvitation: (token: string) =>
    apiRequest<ProjectMember>("/api/v1/invitations/accept", {
      method: "POST",
      body: { token },
    }),

  listIssues: (
    projectId: string,
    filters: {
      status?: string;
      priority?: string;
      labelId?: string;
      assigneeId?: string;
      q?: string;
      cursor?: string;
    },
  ) =>
    apiRequest<Paginated<Issue>>(
      `/api/v1/projects/${projectId}/issues${qs({
        status: filters.status || undefined,
        priority: filters.priority || undefined,
        labelId: filters.labelId || undefined,
        assigneeId: filters.assigneeId || undefined,
        q: filters.q || undefined,
        cursor: filters.cursor,
      })}`,
    ),
  createIssue: (
    projectId: string,
    input: {
      title: string;
      description?: string;
      status?: IssueStatus;
      priority?: IssuePriority;
      dueDate?: string | null;
      assigneeId?: string | null;
      estimate?: number | null;
      issueTypeId?: string | null;
      customValues?: Record<string, unknown>;
      componentId?: string | null;
      versionId?: string | null;
      affectedVersionIds?: string[];
      cycleId?: string | null;
      milestoneId?: string | null;
      parentId?: string | null;
      reviewerIds?: string[];
      labelIds?: string[];
    },
  ) =>
    apiRequest<Issue>(`/api/v1/projects/${projectId}/issues`, { method: "POST", body: input }),
  getIssue: (id: string) => apiRequest<Issue>(`/api/v1/issues/${id}`),
  updateIssue: (
    id: string,
    input: Partial<
      Pick<
        Issue,
        "title" | "description" | "status" | "priority" | "dueDate" | "assigneeId" | "estimate" | "issueTypeId" | "componentId" | "versionId" | "affectedVersionIds" | "cycleId" | "milestoneId" | "parentId"
      >
    > & {
      labelIds?: string[];
      reviewerIds?: string[];
      customValues?: Record<string, unknown>;
    },
  ) => apiRequest<Issue>(`/api/v1/issues/${id}`, { method: "PATCH", body: input }),
  listIssueTypes: (projectId: string) =>
    apiRequest<{ items: IssueTypeItem[] }>(`/api/v1/projects/${projectId}/issue-types`),
  createIssueType: (projectId: string, input: { name: string; icon?: string }) =>
    apiRequest<IssueTypeItem>(`/api/v1/projects/${projectId}/issue-types`, { method: "POST", body: input }),
  deleteIssueType: (projectId: string, typeId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/issue-types/${typeId}`, { method: "DELETE" }),
  listCustomFields: (projectId: string) =>
    apiRequest<{ items: CustomFieldItem[] }>(`/api/v1/projects/${projectId}/custom-fields`),
  createCustomField: (
    projectId: string,
    input: {
      name: string;
      type: CustomFieldType;
      options?: string[];
      required?: boolean;
      issueTypeId?: string | null;
    },
  ) =>
    apiRequest<CustomFieldItem>(`/api/v1/projects/${projectId}/custom-fields`, {
      method: "POST",
      body: input,
    }),
  deleteCustomField: (projectId: string, fieldId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/custom-fields/${fieldId}`, { method: "DELETE" }),

  listPages: (scope: PageScope, scopeId: string, cursor?: string) =>
    apiRequest<Paginated<PageItem>>(
      `/api/v1/pages?scope=${scope}&${scope === "project" ? "projectId" : "workspaceId"}=${encodeURIComponent(scopeId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    ),
  createPage: (input: {
    scope: PageScope;
    projectId?: string;
    workspaceId?: string;
    parentId?: string | null;
    title: string;
    bodyMd?: string;
  }) => apiRequest<PageItem>("/api/v1/pages", { method: "POST", body: input }),
  getPage: (id: string) => apiRequest<PageItem>(`/api/v1/pages/${id}`),
  updatePage: (
    id: string,
    input: Partial<Pick<PageItem, "title" | "bodyMd" | "parentId" | "locked">>,
  ) => apiRequest<PageItem>(`/api/v1/pages/${id}`, { method: "PATCH", body: input }),
  deletePage: (id: string) => apiRequest<void>(`/api/v1/pages/${id}`, { method: "DELETE" }),
  listPageRevisions: (id: string) =>
    apiRequest<{ items: PageRevisionItem[] }>(`/api/v1/pages/${id}/revisions`),
  restorePageRevision: (id: string, revisionId: string) =>
    apiRequest<PageItem>(`/api/v1/pages/${id}/revisions/${revisionId}/restore`, {
      method: "POST",
      body: {},
    }),
  convertPageToIssue: (id: string, title?: string) =>
    apiRequest<Issue>(`/api/v1/pages/${id}/convert-to-issue`, {
      method: "POST",
      body: title ? { title } : {},
    }),
  listPageComments: (id: string, cursor?: string) =>
    apiRequest<Paginated<PageCommentItem>>(
      `/api/v1/pages/${id}/comments${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    ),
  createPageComment: (id: string, body: string) =>
    apiRequest<PageCommentItem>(`/api/v1/pages/${id}/comments`, { method: "POST", body: { body } }),
  deletePageComment: (pageId: string, commentId: string) =>
    apiRequest<void>(`/api/v1/pages/${pageId}/comments/${commentId}`, { method: "DELETE" }),

  getReportOverview: (
    projectId: string,
    params: { cycleId?: string | null; milestoneId?: string | null; days?: number } = {},
  ) =>
    apiRequest<ReportOverview>(
      `/api/v1/projects/${projectId}/reports/overview${qs({
        cycleId: params.cycleId || undefined,
        milestoneId: params.milestoneId || undefined,
        days: params.days ? String(params.days) : undefined,
      })}`,
    ),

  listIssueTemplates: (projectId: string) =>
    apiRequest<{ items: IssueTemplateItem[] }>(`/api/v1/projects/${projectId}/issue-templates`),
  createIssueTemplate: (
    projectId: string,
    input: {
      name: string;
      title: string;
      description?: string;
      priority?: IssuePriority;
      estimate?: number | null;
      issueTypeId?: string | null;
      labelIds?: string[];
      customValues?: Record<string, unknown>;
    },
  ) =>
    apiRequest<IssueTemplateItem>(`/api/v1/projects/${projectId}/issue-templates`, {
      method: "POST",
      body: input,
    }),
  deleteIssueTemplate: (projectId: string, templateId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/issue-templates/${templateId}`, { method: "DELETE" }),
  instantiateTemplate: (projectId: string, templateId: string, title?: string) =>
    apiRequest<Issue>(`/api/v1/projects/${projectId}/issue-templates/${templateId}/instantiate`, {
      method: "POST",
      body: title ? { title } : {},
    }),
  copySettings: (projectId: string, sourceProjectId: string) =>
    apiRequest<{ labels: number; issueTypes: number; customFields: number }>(
      `/api/v1/projects/${projectId}/copy-settings`,
      { method: "POST", body: { sourceProjectId } },
    ),
  listRecurringRules: (projectId: string) =>
    apiRequest<{ items: RecurringRuleItem[] }>(`/api/v1/projects/${projectId}/recurring-rules`),
  createRecurringRule: (
    projectId: string,
    input: {
      title: string;
      description?: string;
      priority?: IssuePriority;
      estimate?: number | null;
      assigneeId?: string | null;
      issueTypeId?: string | null;
      labelIds?: string[];
      customValues?: Record<string, unknown>;
      recurrence: Recurrence;
      timeOfDay?: string;
      timezone?: string;
      enabled?: boolean;
    },
  ) =>
    apiRequest<RecurringRuleItem>(`/api/v1/projects/${projectId}/recurring-rules`, {
      method: "POST",
      body: input,
    }),
  deleteRecurringRule: (projectId: string, ruleId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/recurring-rules/${ruleId}`, { method: "DELETE" }),
  runRecurringRule: (projectId: string, ruleId: string) =>
    apiRequest<{ ran: boolean; issueId: string | null }>(
      `/api/v1/projects/${projectId}/recurring-rules/${ruleId}/run-due`,
      { method: "POST", body: {} },
    ),
  listAutomationRules: (projectId: string) =>
    apiRequest<{ items: AutomationRuleItem[] }>(`/api/v1/projects/${projectId}/automation-rules`),
  createAutomationRule: (
    projectId: string,
    input: {
      name: string;
      trigger: AutomationTrigger;
      conditions?: AutomationRuleItem["conditions"];
      actions: AutomationAction[];
      enabled?: boolean;
    },
  ) =>
    apiRequest<AutomationRuleItem>(`/api/v1/projects/${projectId}/automation-rules`, {
      method: "POST",
      body: input,
    }),
  deleteAutomationRule: (projectId: string, ruleId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/automation-rules/${ruleId}`, { method: "DELETE" }),
  listAutomationRuns: (projectId: string) =>
    apiRequest<Paginated<AutomationRunItem>>(`/api/v1/projects/${projectId}/automation-runs`),

  similarIssues: (projectId: string, q: string) =>
    apiRequest<{ items: Array<{ id: string; number: number; title: string; status: IssueStatus; priority: IssuePriority; score: number }> }>(
      `/api/v1/projects/${projectId}/issues/similar?q=${encodeURIComponent(q)}`,
    ),
  exportIssuesCsv: async (projectId: string): Promise<void> => {
    const res = await fetch(`${API_URL}/api/v1/projects/${projectId}/issues/export.csv`, {
      headers: { ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...correlationHeaders() },
      credentials: "include",
    });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `project-${projectId}-issues.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },
  previewCsvImport: (projectId: string, csv: string) =>
    apiRequest<{ total: number; valid: number; errors: Array<{ index: number; message: string }>; ignoredHeaders: string[] }>(
      `/api/v1/projects/${projectId}/imports/csv/preview`,
      { method: "POST", body: { csv } },
    ),
  commitCsvImport: (projectId: string, csv: string) =>
    apiRequest<{ created: number; skipped: Array<{ index: number; message: string }> }>(
      `/api/v1/projects/${projectId}/imports/csv/commit`,
      { method: "POST", body: { csv } },
    ),
  previewJsonImport: (projectId: string, format: string, payload: unknown) =>
    apiRequest<{ total: number; valid: number; errors: Array<{ index: number; message: string }> }>(
      `/api/v1/projects/${projectId}/imports/json/preview`,
      { method: "POST", body: { format, payload } },
    ),
  commitJsonImport: (projectId: string, format: string, payload: unknown) =>
    apiRequest<{ created: number; skipped: Array<{ index: number; message: string }> }>(
      `/api/v1/projects/${projectId}/imports/json/commit`,
      { method: "POST", body: { format, payload } },
    ),

  upsertWorklog: (input: { issueId: string; date: string; minutes: number; note?: string }) =>
    apiRequest<WorklogItem>("/api/v1/me/worklogs", { method: "POST", body: input }),
  listMyWorklogs: (from: string, to: string) =>
    apiRequest<{ items: WorklogItem[] }>(`/api/v1/me/worklogs?from=${from}&to=${to}`),
  getMyWeek: (weekStart: string) =>
    apiRequest<MyTimesheetWeek>(`/api/v1/me/timesheets/${weekStart}`),
  submitMyWeek: (weekStart: string) =>
    apiRequest<{ weekStart: string; status: string }>(`/api/v1/me/timesheets/${weekStart}/submit`, {
      method: "POST",
      body: {},
    }),
  reviewTimesheet: (userId: string, weekStart: string, action: "approve" | "reject" | "lock") =>
    apiRequest<{ userId: string; weekStart: string; status: string }>(
      `/api/v1/timesheets/${userId}/${weekStart}/${action}`,
      { method: "POST", body: {} },
    ),
  listPendingTimesheets: () =>
    apiRequest<{ items: PendingTimesheet[] }>("/api/v1/timesheets/pending"),

  getDesk: (projectId: string) =>
    apiRequest<ServiceDeskItem>(`/api/v1/projects/${projectId}/desk`),
  createDesk: (projectId: string, input: { name: string; slug?: string; publicSignup?: boolean }) =>
    apiRequest<ServiceDeskItem>(`/api/v1/projects/${projectId}/desk`, { method: "POST", body: input }),
  listRequestTypes: (projectId: string) =>
    apiRequest<{ items: RequestTypeItem[] }>(`/api/v1/projects/${projectId}/desk/request-types`),
  createRequestType: (
    projectId: string,
    input: {
      name: string;
      description?: string;
      formFields?: RequestTypeItem["formFields"];
      slaMinutes?: number | null;
    },
  ) =>
    apiRequest<RequestTypeItem>(`/api/v1/projects/${projectId}/desk/request-types`, {
      method: "POST",
      body: input,
    }),
  deleteRequestType: (projectId: string, typeId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/desk/request-types/${typeId}`, { method: "DELETE" }),
  listDeskTickets: (projectId: string) =>
    apiRequest<{ items: DeskTicketItem[] }>(`/api/v1/projects/${projectId}/desk/tickets`),
  getPortalDesk: (slug: string) =>
    apiRequest<{ name: string; slug: string; publicSignup: boolean; requestTypes: RequestTypeItem[] }>(
      `/api/v1/portal/${slug}`,
      { auth: false },
    ),
  createPortalRequest: (
    slug: string,
    input: {
      requestTypeId?: string;
      title: string;
      description?: string;
      customerName: string;
      customerEmail: string;
      fields?: Record<string, unknown>;
    },
  ) =>
    apiRequest<{ number: number; issueId: string; portalUrl: string }>(`/api/v1/portal/${slug}/requests`, {
      method: "POST",
      body: input,
      auth: false,
    }),
  getPortalTicket: (slug: string, number: number, token: string) =>
    fetch(`${API_URL}/api/v1/portal/${slug}/tickets/${number}`, {
      headers: { "x-portal-token": token },
    }).then(async (res) => {
      if (!res.ok) throw new Error(`Ticket unavailable (${res.status})`);
      return (await res.json()) as {
        ticket: { number: number; key: string | null; title: string; status: IssueStatus; priority: IssuePriority; customerName: string | null; customerEmail: string | null; slaDueAt: string | null; createdAt: string };
        messages: Array<{ id: string; kind: "customer" | "agent"; authorName: string; body: string; createdAt: string }>;
      };
    }),
  postPortalComment: (slug: string, number: number, token: string, body: string) =>
    fetch(`${API_URL}/api/v1/portal/${slug}/tickets/${number}/comments`, {
      method: "POST",
      headers: { "x-portal-token": token, "content-type": "application/json" },
      body: JSON.stringify({ body }),
    }).then(async (res) => {
      if (!res.ok) throw new Error(`Could not post (${res.status})`);
      return res.json();
    }),

  listIncidents: (projectId: string) =>
    apiRequest<{ items: IncidentItem[] }>(`/api/v1/projects/${projectId}/incidents`),
  createIncident: (projectId: string, input: { issueId: string; impact: number; urgency: number; category?: string; majorIncident?: boolean }) =>
    apiRequest<IncidentItem>(`/api/v1/projects/${projectId}/incidents`, { method: "POST", body: input }),
  resolveIncident: (projectId: string, incidentId: string) =>
    apiRequest<IncidentItem>(`/api/v1/projects/${projectId}/incidents/${incidentId}/resolve`, { method: "POST", body: {} }),
  listProblems: (projectId: string) =>
    apiRequest<{ items: ProblemItem[] }>(`/api/v1/projects/${projectId}/problems`),
  createProblem: (projectId: string, input: { title: string; description?: string }) =>
    apiRequest<ProblemItem>(`/api/v1/projects/${projectId}/problems`, { method: "POST", body: input }),
  patchProblem: (projectId: string, problemId: string, input: { status?: string; rootCause?: string; workaround?: string }) =>
    apiRequest<ProblemItem>(`/api/v1/projects/${projectId}/problems/${problemId}`, { method: "PATCH", body: input }),
  linkProblemIncident: (projectId: string, problemId: string, issueId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/problems/${problemId}/incidents`, { method: "POST", body: { issueId } }),
  listChanges: (projectId: string) =>
    apiRequest<{ items: ChangeRequestItem[] }>(`/api/v1/projects/${projectId}/changes`),
  createChange: (projectId: string, input: { issueId: string; changeType: string; risk: string }) =>
    apiRequest<ChangeRequestItem>(`/api/v1/projects/${projectId}/changes`, { method: "POST", body: input }),
  cabDecision: (projectId: string, changeId: string, decision: "approved" | "rejected") =>
    apiRequest<ChangeRequestItem>(`/api/v1/projects/${projectId}/changes/${changeId}/cab`, { method: "POST", body: { decision } }),
  scheduleChange: (projectId: string, changeId: string, scheduledStart: string, scheduledEnd: string) =>
    apiRequest<ChangeRequestItem>(`/api/v1/projects/${projectId}/changes/${changeId}/schedule`, { method: "POST", body: { scheduledStart, scheduledEnd } }),
  implementChange: (projectId: string, changeId: string) =>
    apiRequest<ChangeRequestItem>(`/api/v1/projects/${projectId}/changes/${changeId}/implement`, { method: "POST", body: {} }),
  pirChange: (projectId: string, changeId: string, outcome: string) =>
    apiRequest<ChangeRequestItem>(`/api/v1/projects/${projectId}/changes/${changeId}/pir`, { method: "POST", body: { outcome } }),
  getItsmReport: (projectId: string) =>
    apiRequest<ItsmReport>(`/api/v1/projects/${projectId}/itsm/report`),

  listPlans: () => apiRequest<{ items: PlanSummary[] }>("/api/v1/plans"),
  createPlan: (input: { name: string; projectIds: string[]; startDate: string; endDate: string }) =>
    apiRequest<PlanDetail>("/api/v1/plans", { method: "POST", body: input }),
  getPlan: (planId: string) => apiRequest<PlanDetail>(`/api/v1/plans/${planId}`),
  deletePlan: (planId: string) => apiRequest<void>(`/api/v1/plans/${planId}`, { method: "DELETE" }),
  addPlanItem: (planId: string, input: { issueId: string; plannedStart: string; plannedEnd: string }) =>
    apiRequest<PlanItemRow>(`/api/v1/plans/${planId}/items`, { method: "POST", body: input }),
  deletePlanItem: (planId: string, itemId: string) =>
    apiRequest<void>(`/api/v1/plans/${planId}/items/${itemId}`, { method: "DELETE" }),
  autoSchedulePlan: (planId: string) =>
    apiRequest<{ items: PlanItemRow[] }>(`/api/v1/plans/${planId}/auto-schedule`, { method: "POST", body: {} }),
  getPlanCapacity: (planId: string, capacityPointsPerWeek?: number) =>
    apiRequest<PlanCapacity>(
      `/api/v1/plans/${planId}/capacity${capacityPointsPerWeek ? `?capacityPointsPerWeek=${capacityPointsPerWeek}` : ""}`,
    ),
  createScenario: (planId: string, input: { name: string; capacityPointsPerWeek?: number | null }) =>
    apiRequest<PlanScenarioSummary & { planId: string }>(`/api/v1/plans/${planId}/scenarios`, { method: "POST", body: input }),
  getScenario: (planId: string, scenarioId: string) =>
    apiRequest<PlanScenarioDetail>(`/api/v1/plans/${planId}/scenarios/${scenarioId}`),
  patchScenarioItem: (planId: string, scenarioId: string, itemId: string, input: { plannedStart?: string; plannedEnd?: string }) =>
    apiRequest<PlanItemRow>(`/api/v1/plans/${planId}/scenarios/${scenarioId}/items/${itemId}`, { method: "PATCH", body: input }),
  autoScheduleScenario: (planId: string, scenarioId: string) =>
    apiRequest<{ items: PlanItemRow[] }>(`/api/v1/plans/${planId}/scenarios/${scenarioId}/auto-schedule`, { method: "POST", body: {} }),
  getScenarioCapacity: (planId: string, scenarioId: string) =>
    apiRequest<PlanCapacity>(`/api/v1/plans/${planId}/scenarios/${scenarioId}/capacity`),

  listAssetTypes: (projectId: string) =>
    apiRequest<{ items: AssetTypeItem[] }>(`/api/v1/projects/${projectId}/asset-types`),
  createAssetType: (projectId: string, input: { name: string }) =>
    apiRequest<AssetTypeItem>(`/api/v1/projects/${projectId}/asset-types`, { method: "POST", body: input }),
  listAssets: (projectId: string) =>
    apiRequest<{ items: AssetItem[] }>(`/api/v1/projects/${projectId}/assets`),
  createAsset: (projectId: string, input: { name: string; typeId?: string | null; status?: string; location?: string; serialNumber?: string; attributes?: Record<string, unknown> }) =>
    apiRequest<AssetItem>(`/api/v1/projects/${projectId}/assets`, { method: "POST", body: input }),
  getAsset: (projectId: string, assetId: string) =>
    apiRequest<AssetDetail>(`/api/v1/projects/${projectId}/assets/${assetId}`),
  deleteAsset: (projectId: string, assetId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/assets/${assetId}`, { method: "DELETE" }),
  addAssetDependency: (projectId: string, assetId: string, input: { toAssetId: string; type?: string }) =>
    apiRequest<{ id: string }>(`/api/v1/projects/${projectId}/assets/${assetId}/dependencies`, { method: "POST", body: input }),
  getAssetImpact: (projectId: string, assetId: string) =>
    apiRequest<AssetImpact>(`/api/v1/projects/${projectId}/assets/${assetId}/impact`),
  linkAssetIssue: (projectId: string, assetId: string, input: { issueId: string; kind?: string }) =>
    apiRequest<{ id: string }>(`/api/v1/projects/${projectId}/assets/${assetId}/issues`, { method: "POST", body: input }),
  previewAssetImport: (projectId: string, input: { format: "csv" | "json"; payload: string }) =>
    apiRequest<AssetImportPreview>(`/api/v1/projects/${projectId}/assets/import/preview`, { method: "POST", body: input }),
  commitAssetImport: (projectId: string, input: { format: "csv" | "json"; payload: string }) =>
    apiRequest<{ created: number; updated: number; skipped: number; errors: Array<{ row: number; message: string }> }>(
      `/api/v1/projects/${projectId}/assets/import/commit`,
      { method: "POST", body: input },
    ),

  listPlugins: (projectId: string) =>
    apiRequest<{ items: PluginItem[] }>(`/api/v1/projects/${projectId}/plugins`),
  createPlugin: (
    projectId: string,
    input: {
      name: string;
      version: string;
      description?: string;
      webhookUrl?: string | null;
      events?: string[];
      permissions: string[];
      panels?: PluginPanel[];
    },
  ) => apiRequest<PluginItem>(`/api/v1/projects/${projectId}/plugins`, { method: "POST", body: input }),
  patchPlugin: (projectId: string, pluginId: string, input: { enabled?: boolean; webhookUrl?: string | null; events?: string[]; permissions?: string[] }) =>
    apiRequest<PluginItem>(`/api/v1/projects/${projectId}/plugins/${pluginId}`, { method: "PATCH", body: input }),
  deletePlugin: (projectId: string, pluginId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/plugins/${pluginId}`, { method: "DELETE" }),
  rotatePluginSecret: (projectId: string, pluginId: string) =>
    apiRequest<PluginItem>(`/api/v1/projects/${projectId}/plugins/${pluginId}/rotate-secret`, { method: "POST", body: {} }),
  listPluginTokens: (projectId: string, pluginId: string) =>
    apiRequest<{ items: PluginTokenItem[] }>(`/api/v1/projects/${projectId}/plugins/${pluginId}/tokens`),
  createPluginToken: (projectId: string, pluginId: string, input: { name: string; scopes: string[] }) =>
    apiRequest<PluginTokenItem>(`/api/v1/projects/${projectId}/plugins/${pluginId}/tokens`, { method: "POST", body: input }),
  revokePluginToken: (projectId: string, pluginId: string, tokenId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/plugins/${pluginId}/tokens/${tokenId}`, { method: "DELETE" }),

  listCycles: (projectId: string) =>
    apiRequest<{ items: CycleItem[] }>(`/api/v1/projects/${projectId}/cycles`),
  createCycle: (projectId: string, input: { name: string; startDate: string; endDate: string }) =>
    apiRequest<CycleItem>(`/api/v1/projects/${projectId}/cycles`, { method: "POST", body: input }),
  completeCycle: (projectId: string, cycleId: string, carryOverToCycleId?: string | null) =>
    apiRequest<CycleItem & { carriedOver: number }>(`/api/v1/projects/${projectId}/cycles/${cycleId}/complete`, {
      method: "POST",
      body: { carryOverToCycleId: carryOverToCycleId ?? null },
    }),
  deleteCycle: (projectId: string, cycleId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/cycles/${cycleId}`, { method: "DELETE" }),
  listMilestones: (projectId: string) =>
    apiRequest<{ items: MilestoneItem[] }>(`/api/v1/projects/${projectId}/milestones`),
  createMilestone: (projectId: string, input: { name: string; dueDate?: string | null }) =>
    apiRequest<MilestoneItem>(`/api/v1/projects/${projectId}/milestones`, { method: "POST", body: input }),
  completeMilestone: (projectId: string, milestoneId: string) =>
    apiRequest<MilestoneItem>(`/api/v1/projects/${projectId}/milestones/${milestoneId}/complete`, {
      method: "POST",
      body: {},
    }),
  deleteMilestone: (projectId: string, milestoneId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/milestones/${milestoneId}`, { method: "DELETE" }),

  listLinks: (issueId: string) =>
    apiRequest<{ items: IssueLinkItem[] }>(`/api/v1/issues/${issueId}/links`),
  createLink: (issueId: string, input: { linkedIssueId: string; type: IssueLinkType }) =>
    apiRequest<IssueLinkItem>(`/api/v1/issues/${issueId}/links`, { method: "POST", body: input }),
  deleteLink: (issueId: string, linkId: string) =>
    apiRequest<void>(`/api/v1/issues/${issueId}/links/${linkId}`, { method: "DELETE" }),
  voteIssue: (issueId: string) =>
    apiRequest<{ voteCount: number; votedByMe: boolean }>(`/api/v1/issues/${issueId}/vote`, { method: "POST" }),
  unvoteIssue: (issueId: string) =>
    apiRequest<{ voteCount: number; votedByMe: boolean }>(`/api/v1/issues/${issueId}/vote`, { method: "DELETE" }),
  listIssueRevisions: (issueId: string) =>
    apiRequest<{ items: IssueRevisionItem[] }>(`/api/v1/issues/${issueId}/revisions`),
  restoreIssueRevision: (issueId: string, revisionId: string) =>
    apiRequest<Issue>(`/api/v1/issues/${issueId}/revisions/${revisionId}/restore`, {
      method: "POST",
      body: {},
    }),
  cloneIssue: (issueId: string, title?: string) =>
    apiRequest<Issue>(`/api/v1/issues/${issueId}/clone`, { method: "POST", body: title ? { title } : {} }),
  moveIssue: (issueId: string, targetProjectId: string) =>
    apiRequest<Issue>(`/api/v1/issues/${issueId}/move`, { method: "POST", body: { targetProjectId } }),
  createShareLink: (kind: "issue" | "page", id: string, expiresInDays?: number) =>
    apiRequest<{ id: string; url: string; expiresAt: string | null; createdAt: string }>(
      `/api/v1/${kind === "issue" ? "issues" : "pages"}/${id}/share`,
      { method: "POST", body: expiresInDays ? { expiresInDays } : {} },
    ),
  deleteShareLink: (id: string) => apiRequest<void>(`/api/v1/share-links/${id}`, { method: "DELETE" }),
  listComponents: (projectId: string) =>
    apiRequest<{ items: ComponentItem[] }>(`/api/v1/projects/${projectId}/components`),
  createComponent: (projectId: string, input: { name: string; description?: string }) =>
    apiRequest<ComponentItem>(`/api/v1/projects/${projectId}/components`, { method: "POST", body: input }),
  deleteComponent: (projectId: string, componentId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/components/${componentId}`, { method: "DELETE" }),
  listVersions: (projectId: string) =>
    apiRequest<{ items: VersionItem[] }>(`/api/v1/projects/${projectId}/versions`),
  createVersion: (projectId: string, input: { name: string; description?: string; releaseDate?: string | null }) =>
    apiRequest<VersionItem>(`/api/v1/projects/${projectId}/versions`, { method: "POST", body: input }),
  releaseVersion: (projectId: string, versionId: string) =>
    apiRequest<VersionItem>(`/api/v1/projects/${projectId}/versions/${versionId}/release`, {
      method: "POST",
      body: {},
    }),
  deleteVersion: (projectId: string, versionId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/versions/${versionId}`, { method: "DELETE" }),
  search: (q: string) =>
    apiRequest<{
      issues: Array<{ id: string; number: number; key: string | null; title: string; status: IssueStatus; priority: IssuePriority; projectId: string; projectName: string | null }>;
      pages: Array<{ id: string; title: string; projectId: string | null; workspaceId: string | null }>;
    }>(`/api/v1/search?q=${encodeURIComponent(q)}`),
  searchAutocomplete: (prefix: string) =>
    apiRequest<{ fields: string[]; values: { status: string[]; priority: string[]; labels: string[]; types: string[] } }>(
      `/api/v1/search/autocomplete?prefix=${encodeURIComponent(prefix)}`,
    ),
  uploadAvatar: async (file: File): Promise<User> => {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${API_URL}/api/v1/me/avatar`, {
      method: "POST",
      headers: { ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...correlationHeaders() },
      credentials: "include",
      body: form,
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw new Error(body?.error?.message ?? `Upload failed (${res.status})`);
    }
    return (await res.json()) as User;
  },
  deleteIssue: (id: string) => apiRequest<void>(`/api/v1/issues/${id}`, { method: "DELETE" }),

  listComments: (issueId: string, cursor?: string) =>
    apiRequest<Paginated<CommentItem>>(
      `/api/v1/issues/${issueId}/comments${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    ),
  createComment: (issueId: string, body: string, parentId?: string | null, internal?: boolean) =>
    apiRequest<CommentItem>(`/api/v1/issues/${issueId}/comments`, {
      method: "POST",
      body: { body, ...(parentId ? { parentId } : {}), ...(internal ? { internal: true } : {}) },
    }),
  deleteComment: (issueId: string, commentId: string) =>
    apiRequest<void>(`/api/v1/issues/${issueId}/comments/${commentId}`, { method: "DELETE" }),

  listAttachments: (projectId: string, issueId: string) =>
    apiRequest<{ items: AttachmentItem[] }>(
      `/api/v1/projects/${projectId}/issues/${issueId}/attachments`,
    ),
  uploadAttachment: async (
    projectId: string,
    issueId: string,
    file: File,
  ): Promise<AttachmentItem> => {
    const form = new FormData();
    form.append("file", file);
    const res = await authedFetch(
      `/api/v1/projects/${projectId}/issues/${issueId}/attachments`,
      { method: "POST", body: form },
    );
    return (await requireOk(res)) as AttachmentItem;
  },
  downloadAttachment: async (attachmentId: string): Promise<Blob> => {
    const res = await authedFetch(`/api/v1/attachments/${attachmentId}/download`, {
      method: "GET",
    });
    if (res.status < 200 || res.status >= 300) {
      await requireOk(res); // throws ApiClientError with the contract message
    }
    return res.blob();
  },
  deleteAttachment: (attachmentId: string) =>
    apiRequest<void>(`/api/v1/attachments/${attachmentId}`, { method: "DELETE" }),

  listLabels: (projectId: string) =>
    apiRequest<{ items: LabelItem[] }>(`/api/v1/projects/${projectId}/labels`),
  createLabel: (projectId: string, input: { name: string; color?: string }) =>
    apiRequest<LabelItem>(`/api/v1/projects/${projectId}/labels`, { method: "POST", body: input }),
  updateLabel: (projectId: string, labelId: string, input: { name?: string; color?: string }) =>
    apiRequest<LabelItem>(`/api/v1/projects/${projectId}/labels/${labelId}`, {
      method: "PATCH",
      body: input,
    }),
  deleteLabel: (projectId: string, labelId: string) =>
    apiRequest<void>(`/api/v1/projects/${projectId}/labels/${labelId}`, { method: "DELETE" }),

  listWatchers: (issueId: string) =>
    apiRequest<{ items: WatcherItem[] }>(`/api/v1/issues/${issueId}/watchers`),
  watchIssue: (issueId: string) =>
    apiRequest<void>(`/api/v1/issues/${issueId}/watch`, { method: "POST" }),
  unwatchIssue: (issueId: string) =>
    apiRequest<void>(`/api/v1/issues/${issueId}/watch`, { method: "DELETE" }),

  listNotifications: (opts: { cursor?: string; unreadOnly?: boolean } = {}) =>
    apiRequest<Paginated<NotificationItem>>(
      `/api/v1/notifications${qs({
        cursor: opts.cursor,
        unreadOnly: opts.unreadOnly ? "true" : undefined,
      })}`,
    ),
  unreadNotificationCount: () =>
    apiRequest<{ count: number }>("/api/v1/notifications/unread-count"),
  markNotificationRead: (id: string) =>
    apiRequest<NotificationItem>(`/api/v1/notifications/${id}/read`, { method: "POST" }),
  markAllNotificationsRead: () =>
    apiRequest<{ updated: number }>("/api/v1/notifications/read-all", { method: "POST" }),
};
