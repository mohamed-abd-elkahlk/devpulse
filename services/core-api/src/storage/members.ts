import type { Role, WorkspaceRole } from "../generated/prisma/client.js";
import { PROJECT_ROLE_RANK } from "@devpulse/shared-types";
import type { Db } from "./db.js";

/** Storage layer: member/role lookups. Routes and authz go through here, not
 *  at Prisma directly, so the access pattern lives in one place.
 *
 *  Effective project role (workspace layer): an explicit ProjectMember role
 *  always wins. Otherwise, when the project is workspace-visible, a
 *  workspace member receives the baseline the project owner assigned
 *  (`workspaceDefaultRole`), raised to a floor by their workspace role
 *  (owner->maintainer, admin->member, member->viewer). Private projects
 *  and non-workspace projects never grant baseline access — every existing
 *  permission check (issues/comments/members) therefore picks the
 *  workspace rules up for free through requireMembership. */

const WORKSPACE_ROLE_FLOOR: Record<WorkspaceRole, Role> = {
  owner: "maintainer",
  admin: "member",
  member: "viewer",
};

/** Explicit ProjectMember role only (no workspace baseline). */
export async function findExplicitProjectRole(
  db: Db,
  projectId: string,
  userId: string,
): Promise<Role | null> {
  const member = await db.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { role: true },
  });
  return member?.role ?? null;
}

export async function findWorkspaceRole(
  db: Db,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceRole | null> {
  const member = await db.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { role: true },
  });
  return member?.role ?? null;
}

/** Baseline effective role for a workspace member on a workspace-visible
 *  project: max(assigned default, workspace-role floor). */
export function effectiveWorkspaceBaselineRole(
  workspaceRole: WorkspaceRole,
  workspaceDefaultRole: Role,
): Role {
  const floor = WORKSPACE_ROLE_FLOOR[workspaceRole];
  return PROJECT_ROLE_RANK[floor] >= PROJECT_ROLE_RANK[workspaceDefaultRole]
    ? floor
    : workspaceDefaultRole;
}

/** Effective role: explicit project role, else workspace-visibility baseline. */
export async function findProjectRole(
  db: Db,
  projectId: string,
  userId: string,
): Promise<Role | null> {
  const explicit = await findExplicitProjectRole(db, projectId, userId);
  if (explicit) return explicit;
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { workspaceId: true, visibility: true, workspaceDefaultRole: true },
  });
  if (!project?.workspaceId || project.visibility !== "workspace") return null;
  const workspaceRole = await findWorkspaceRole(db, project.workspaceId, userId);
  if (!workspaceRole) return null;
  return effectiveWorkspaceBaselineRole(workspaceRole, project.workspaceDefaultRole);
}
