import { isOnline } from "./presence.js";
import type {
  Attachment,
  Comment,
  Invitation,
  Issue,
  Label,
  Notification,
  Project,
  ProjectActivity,
  ProjectMember,
  User,
} from "../generated/prisma/client.js";

export const serializeUser = (u: User) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  title: u.title,
  timezone: u.timezone,
  status: u.status,
  notificationPrefs: u.notificationPrefs ?? {},
  avatarUrl: u.avatarKey ? `/api/v1/users/${u.id}/avatar` : null,
  online: isOnline(u.lastSeenAt),
  lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
  createdAt: u.createdAt.toISOString(),
  updatedAt: u.updatedAt.toISOString(),
});

export const serializeProject = (p: Project) => ({
  id: p.id,
  name: p.name,
  githubRepoFullName: p.githubRepoFullName,
  forgeRepoFullName: p.forgeRepoFullName,
  keyPrefix: p.keyPrefix,
  archivedAt: p.archivedAt?.toISOString() ?? null,
  terminology: p.terminology,
  workspaceId: p.workspaceId,
  visibility: p.visibility,
  workspaceDefaultRole: p.workspaceDefaultRole,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

export const serializeMember = (
  m: ProjectMember & {
    source?: "direct" | "workspace";
    user?: {
      id: string;
      email: string;
      name: string;
      title?: string | null;
      timezone?: string;
      status?: string;
      lastSeenAt?: Date | string | null;
      online?: boolean;
      avatarKey?: string | null;
    };
  },
) => {
  const { avatarKey, ...userRest } = m.user ?? {};
  return {
    projectId: m.projectId,
    userId: m.userId,
    role: m.role,
    source: m.source ?? "direct",
    createdAt: m.createdAt.toISOString(),
    // Additive display summary (web assignee/member pickers); ids remain canonical.
    // Legacy rows without a user include stay null; presence fields derive from
    // lastSeenAt freshness (lib/presence.ts) when the include selects it.
    user: m.user
      ? {
          ...userRest,
          avatarUrl: avatarKey ? `/api/v1/users/${m.user.id}/avatar` : null,
          online: m.user.online ?? isOnline(m.user.lastSeenAt),
          lastSeenAt:
            m.user.lastSeenAt instanceof Date
              ? m.user.lastSeenAt.toISOString()
              : (m.user.lastSeenAt ?? null),
        }
      : null,
  };
};

/** Never includes tokenHash — the raw token exists only in the emailed link. */
export const serializeInvitation = (inv: Invitation) => ({
  id: inv.id,
  projectId: inv.projectId,
  workspaceId: inv.workspaceId,
  email: inv.email,
  role: inv.role,
  invitedById: inv.invitedById,
  expiresAt: inv.expiresAt.toISOString(),
  createdAt: inv.createdAt.toISOString(),
  updatedAt: inv.updatedAt.toISOString(),
});

export const serializeLabel = (l: Label) => ({
  id: l.id,
  projectId: l.projectId,
  name: l.name,
  color: l.color,
  createdAt: l.createdAt.toISOString(),
});

export const serializeIssue = (
  i: Issue,
  labels: Label[] = [],
  reviewerIds: string[] = [],
  votes?: { count: number; votedByMe: boolean },
) => ({
  id: i.id,
  projectId: i.projectId,
  number: i.number,
  key: i.issueKey,
  componentId: i.componentId,
  versionId: i.versionId,
  affectedVersionIds: i.affectedVersionIds,
  voteCount: votes?.count ?? 0,
  votedByMe: votes?.votedByMe ?? false,
  requestTypeId: i.requestTypeId,
  customerName: i.customerName,
  customerEmail: i.customerEmail,
  slaDueAt: i.slaDueAt?.toISOString() ?? null,
  slaBreachedAt: i.slaBreachedAt?.toISOString() ?? null,
  firstResponseAt: i.firstResponseAt?.toISOString() ?? null,
  title: i.title,
  description: i.description,
  status: i.status,
  priority: i.priority,
  dueDate: i.dueDate?.toISOString() ?? null,
  estimate: i.estimate,
  issueTypeId: i.issueTypeId,
  customValues: i.customValues,
  cycleId: i.cycleId,
  milestoneId: i.milestoneId,
  parentId: i.parentId,
  reviewers: reviewerIds,
  labels: labels.map((l) => ({ id: l.id, name: l.name, color: l.color })),
  assigneeId: i.assigneeId,
  reporterId: i.reporterId,
  externalSource: i.externalSource,
  externalId: i.externalId,
  externalNumber: i.externalNumber,
  externalUrl: i.externalUrl,
  createdAt: i.createdAt.toISOString(),
  updatedAt: i.updatedAt.toISOString(),
});

export const serializeActivity = (
  a: ProjectActivity & { actor?: { id: string; email: string; name: string } | null },
) => ({
  id: a.id,
  type: a.type,
  actorId: a.actorId,
  subjectType: a.subjectType,
  subjectId: a.subjectId,
  metadata: a.metadata as Record<string, unknown>,
  createdAt: a.createdAt.toISOString(),
  actor: a.actor ?? null,
});

/** Never exposes bucket/objectKey — storage internals stay server-side. */
export const serializeAttachment = (a: Attachment) => ({
  id: a.id,
  projectId: a.projectId,
  issueId: a.issueId,
  uploadedById: a.uploadedById,
  filename: a.filename,
  contentType: a.contentType,
  sizeBytes: a.sizeBytes,
  sha256: a.sha256,
  createdAt: a.createdAt.toISOString(),
});

export const serializeComment = (
  c: Comment & { mentions?: Array<{ userId: string }> },
) => ({
  id: c.id,
  issueId: c.issueId,
  parentId: c.parentId,
  internal: c.internal,
  authorId: c.authorId,
  body: c.body,
  mentions: c.mentions?.map((m) => m.userId) ?? [],
  createdAt: c.createdAt.toISOString(),
  updatedAt: c.updatedAt.toISOString(),
});

export const serializeNotification = (
  n: Notification & { actor?: { id: string; email: string; name: string } | null },
) => ({
  id: n.id,
  type: n.type,
  projectId: n.projectId,
  issueId: n.issueId,
  actorId: n.actorId,
  issueNumber: n.issueNumber,
  message: n.message,
  readAt: n.readAt?.toISOString() ?? null,
  createdAt: n.createdAt.toISOString(),
  actor: n.actor ?? null,
});
