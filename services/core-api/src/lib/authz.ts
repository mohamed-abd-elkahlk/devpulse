import type { Role, WorkspaceRole } from "../generated/prisma/client.js";
import { PROJECT_ROLE_RANK, WORKSPACE_ROLE_RANK } from "@devpulse/shared-types";
import { findProjectRole, findWorkspaceRole } from "../storage/members.js";
import type { Db } from "../storage/db.js";
import { forbidden, notFound } from "./errors.js";

/** Role of `userId` in `projectId`, or null when not a member (storage layer). */
export async function getProjectRole(
  db: Db,
  projectId: string,
  userId: string,
): Promise<Role | null> {
  return findProjectRole(db, projectId, userId);
}

/**
 * Non-members get 404 (CONTRACTS §1 matrix): the API must not confirm that a
 * project/issue exists to someone outside it. Members lacking the required
 * privilege get 403. Collapsing these two cases is exactly the IDOR class of
 * bugs the authz matrix tests pin down.
 */
export async function requireMembership(
  db: Db,
  projectId: string,
  userId: string,
): Promise<Role> {
  const role = await getProjectRole(db, projectId, userId);
  if (!role) throw notFound("Project not found");
  return role;
}

/**
 * Permission matrix (CONTRACTS §1): routes check permissions, never raw role
 * strings. Resource rules (reporter/assignee/author) layer on top in the
 * issue/comment routes. Grant hierarchy: nobody grants or assigns a role at
 * or above their own rank — the owner is the only exception.
 */
export type Permission =
  | "project.read"
  | "project.update"
  | "project.delete"
  | "members.manage"
  | "invitations.manage"
  | "issues.read"
  | "issues.create"
  | "issues.update"
  | "issues.delete"
  | "comments.read"
  | "comments.create"
  | "comments.delete"
  | "activity.read";

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: [
    "project.read", "project.update", "project.delete", "members.manage",
    "invitations.manage", "issues.read", "issues.create", "issues.update",
    "issues.delete", "comments.read", "comments.create", "comments.delete",
    "activity.read",
  ],
  maintainer: [
    "project.read", "project.update", "members.manage", "invitations.manage",
    "issues.read", "issues.create", "issues.update", "issues.delete",
    "comments.read", "comments.create", "comments.delete", "activity.read",
  ],
  member: [
    "project.read", "issues.read", "issues.create", "issues.update",
    "issues.delete", "comments.read", "comments.create", "comments.delete",
    "activity.read",
  ],
  commenter: [
    "project.read", "issues.read", "comments.read", "comments.create",
    "comments.delete", "activity.read",
  ],
  viewer: ["project.read", "issues.read", "comments.read", "activity.read"],
};

export const ROLE_RANK: Record<Role, number> = PROJECT_ROLE_RANK;

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function requirePermission(
  role: Role,
  permission: Permission,
  message = "Forbidden",
): void {
  if (!hasPermission(role, permission)) throw forbidden(message);
}

/** Legacy helper kept for call sites that gate on an exact role set. */
export function requireRole(role: Role, allowed: Role[], message = "Forbidden"): void {
  if (!allowed.includes(role)) throw forbidden(message);
}

/** Grant rule for add-member/invite: rank(granted) must be below the actor's,
 *  unless the actor is the owner. */
export function assertCanGrantRole(actorRole: Role, grantedRole: Role): void {
  if (actorRole === "owner") return;
  if (ROLE_RANK[grantedRole] >= ROLE_RANK[actorRole]) {
    throw forbidden("Cannot grant a role at or above your own");
  }
}

/** Manage rule for remove/role-change: the target (and any new role) must sit
 *  strictly below the actor, unless the actor is the owner. Removing an owner
 *  stays a 409 in the route; demoting the last owner is guarded there too. */
export function assertCanManageMember(
  actorRole: Role,
  targetRole: Role,
  newRole?: Role,
): void {
  if (actorRole === "owner") return;
  if (ROLE_RANK[targetRole] >= ROLE_RANK[actorRole]) {
    throw forbidden("Cannot manage a member with an equal or higher role");
  }
  if (newRole && ROLE_RANK[newRole] >= ROLE_RANK[actorRole]) {
    throw forbidden("Cannot grant a role at or above your own");
  }
}

/* ---------- Workspace layer (above projects) ---------- */

export const WORKSPACE_RANK: Record<WorkspaceRole, number> = WORKSPACE_ROLE_RANK;

export async function getWorkspaceRole(
  db: Db,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceRole | null> {
  return findWorkspaceRole(db, workspaceId, userId);
}

/** Non-members get 404, same non-enumeration rule as projects. */
export async function requireWorkspaceMembership(
  db: Db,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceRole> {
  const role = await getWorkspaceRole(db, workspaceId, userId);
  if (!role) throw notFound("Workspace not found");
  return role;
}

export function requireWorkspaceRoleAtLeast(
  role: WorkspaceRole,
  minimum: WorkspaceRole,
  message = "Forbidden",
): void {
  if (WORKSPACE_RANK[role] < WORKSPACE_RANK[minimum]) throw forbidden(message);
}

/** Workspace grant rule mirrors projects: below own rank, owner excepted. */
export function assertCanGrantWorkspaceRole(
  actorRole: WorkspaceRole,
  grantedRole: WorkspaceRole,
): void {
  if (actorRole === "owner") return;
  if (WORKSPACE_RANK[grantedRole] >= WORKSPACE_RANK[actorRole]) {
    throw forbidden("Cannot grant a role at or above your own");
  }
}

export function assertCanManageWorkspaceMember(
  actorRole: WorkspaceRole,
  targetRole: WorkspaceRole,
  newRole?: WorkspaceRole,
): void {
  if (actorRole === "owner") return;
  if (WORKSPACE_RANK[targetRole] >= WORKSPACE_RANK[actorRole]) {
    throw forbidden("Cannot manage a member with an equal or higher role");
  }
  if (newRole && WORKSPACE_RANK[newRole] >= WORKSPACE_RANK[actorRole]) {
    throw forbidden("Cannot grant a role at or above your own");
  }
}
