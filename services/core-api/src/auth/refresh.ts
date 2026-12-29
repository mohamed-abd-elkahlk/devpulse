import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client.js";
import { unauthorized } from "../lib/errors.js";

/**
 * Why this works (learning piece — refresh rotation):
 * - Tokens are opaque random strings; only SHA-256 hashes are stored, so a DB
 *   leak doesn't hand out usable sessions.
 * - Each token belongs to a family. Rotation marks the presented token consumed
 *   and links it to its successor (`replacedById`).
 * - Reuse of a consumed token is the classic theft signal — BUT a legitimate
 *   client can also reuse one when two refreshes race (parallel 401s). The 10s
 *   grace window separates the cases: reuse within 10s issues a successor
 *   (race), reuse after that revokes the whole family (theft). Both paths are
 *   pinned by integration tests; removing the grace check breaks them.
 */
export const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REUSE_GRACE_MS = 10_000;

export function hashRefreshToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function newRawToken(): string {
  return randomBytes(32).toString("base64url");
}

export interface IssuedRefresh {
  raw: string;
  familyId: string;
}

export async function issueRefreshToken(
  prisma: PrismaClient,
  userId: string,
  familyId: string = randomUUID(),
): Promise<IssuedRefresh> {
  const raw = newRawToken();
  await prisma.refreshToken.create({
    data: {
      userId,
      familyId,
      tokenHash: hashRefreshToken(raw),
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    },
  });
  return { raw, familyId };
}

export async function revokeFamily(prisma: PrismaClient, familyId: string): Promise<void> {
  await prisma.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function rotateRefreshToken(
  prisma: PrismaClient,
  raw: string,
): Promise<{ userId: string; issued: IssuedRefresh }> {
  const now = new Date();
  const row = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashRefreshToken(raw) },
  });
  if (!row || row.revokedAt || row.expiresAt <= now) {
    throw unauthorized("Invalid refresh token");
  }

  if (row.consumedAt) {
    const sinceConsumed = now.getTime() - row.consumedAt.getTime();
    if (sinceConsumed <= REUSE_GRACE_MS) {
      // Concurrent-refresh race: hand out a successor, keep the family alive.
      const issued = await issueRefreshToken(prisma, row.userId, row.familyId);
      return { userId: row.userId, issued };
    }
    // Theft signal: kill the entire family.
    await revokeFamily(prisma, row.familyId);
    throw unauthorized("Refresh token reuse detected");
  }

  const issued = await issueRefreshToken(prisma, row.userId, row.familyId);
  const successor = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashRefreshToken(issued.raw) },
  });
  await prisma.refreshToken.update({
    where: { id: row.id },
    data: { consumedAt: now, replacedById: successor?.id },
  });
  return { userId: row.userId, issued };
}

export async function revokeTokenFamilyByRaw(
  prisma: PrismaClient,
  raw: string,
): Promise<void> {
  const row = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashRefreshToken(raw) },
  });
  if (row) await revokeFamily(prisma, row.familyId);
}
