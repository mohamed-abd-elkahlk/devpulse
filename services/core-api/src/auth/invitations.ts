import { createHash, randomBytes } from "node:crypto";
import type { Invitation, Prisma, ProjectMember, WorkspaceMember, WorkspaceRole } from "../generated/prisma/client.js";
import { recordActivity } from "../storage/activity.js";

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function hashInviteToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** Raw token is returned once (for the emailed link); only the hash is stored. */
export function newInviteToken(): { raw: string; hash: string } {
  const raw = randomBytes(32).toString("base64url");
  return { raw, hash: hashInviteToken(raw) };
}

type Tx = Prisma.TransactionClient;

/**
 * A token is valid only while pending, unexpired, and presented for the exact
 * invited email. Anything else is indistinguishable "invalid invitation".
 */
export async function findValidInvitation(
  tx: Tx,
  rawToken: string,
  email: string,
): Promise<Invitation | null> {
  const invitation = await tx.invitation.findUnique({
    where: { tokenHash: hashInviteToken(rawToken) },
  });
  if (!invitation) return null;
  if (invitation.email !== normalizeEmail(email)) return null;
  if (invitation.acceptedAt || invitation.revokedAt) return null;
  if (invitation.expiresAt.getTime() <= Date.now()) return null;
  return invitation;
}

export type AcceptedMembership =
  | { kind: "project"; member: ProjectMember }
  | { kind: "workspace"; member: WorkspaceMember };

function toWorkspaceRole(role: Invitation["role"]): WorkspaceRole {
  if (role === "owner") return "owner";
  if (role === "maintainer") return "admin";
  return "member";
}

/** Join the user to the invited project/workspace (once) and consume the invitation. */
export async function acceptInvitation(
  tx: Tx,
  invitation: Invitation,
  userId: string,
): Promise<AcceptedMembership> {
  let result: AcceptedMembership;
  if (invitation.workspaceId) {
    const workspaceId = invitation.workspaceId;
    const wsRole = toWorkspaceRole(invitation.role);
    const existing = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    const member =
      existing ??
      (await tx.workspaceMember.create({
        data: { workspaceId, userId, role: wsRole },
      }));
    if (!existing) {
      await tx.workspaceActivity.create({
        data: {
          workspaceId,
          actorId: userId,
          type: "member.added",
          subjectType: "member",
          subjectId: userId,
          metadata: { userId, role: wsRole, viaInvitation: true },
        },
      });
    }
    result = { kind: "workspace", member };
  } else if (invitation.projectId) {
    const projectId = invitation.projectId;
    const existing = await tx.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId } },
    });
    const member =
      existing ??
      (await tx.projectMember.create({
        data: { projectId, userId, role: invitation.role },
      }));
    if (!existing) {
      await recordActivity(tx, {
        projectId,
        actorId: userId,
        type: "member.added",
        subjectType: "member",
        subjectId: userId,
        metadata: { userId, role: invitation.role, viaInvitation: true },
      });
    }
    result = { kind: "project", member };
  } else {
    throw new Error("invitation_missing_scope");
  }
  await tx.invitation.update({
    where: { id: invitation.id },
    data: { acceptedAt: new Date() },
  });
  return result;
}
