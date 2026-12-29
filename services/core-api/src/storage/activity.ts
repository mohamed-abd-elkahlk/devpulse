import type { Prisma, ProjectActivity } from "../generated/prisma/client.js";
import { cursorWhere, encodeCursor, type Cursor } from "../lib/pagination.js";
import type { Db } from "./db.js";

/**
 * Storage layer for the activity/audit log (logging layer over storage):
 * `recordActivity` is called inside the mutation's transaction so the log
 * row commits or rolls back with the change. `metadata` carries ids, enums
 * and counts only — never emails, tokens, or bodies (CONTRACTS §0/§1).
 */
export interface ActivityInput {
  projectId: string;
  actorId: string | null;
  type: string;
  subjectType?: string | null;
  subjectId?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordActivity(db: Db, input: ActivityInput): Promise<ProjectActivity> {
  return db.projectActivity.create({
    data: {
      projectId: input.projectId,
      actorId: input.actorId,
      type: input.type,
      subjectType: input.subjectType ?? null,
      subjectId: input.subjectId ?? null,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });
}

export type ActivityWithActor = ProjectActivity & {
  actor: { id: string; email: string; name: string } | null;
};

export async function listActivity(
  db: Db,
  projectId: string,
  opts: { limit: number; cursor?: Cursor },
): Promise<{ rows: ActivityWithActor[]; nextCursor: string | null }> {
  const rows = (await db.projectActivity.findMany({
    where: {
      projectId,
      ...(opts.cursor ? cursorWhere(opts.cursor, "desc") : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: opts.limit + 1,
    include: { actor: { select: { id: true, email: true, name: true } } },
  })) as ActivityWithActor[];
  const items = rows.slice(0, opts.limit);
  const last = items[items.length - 1];
  const nextCursor =
    rows.length > opts.limit && last
      ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
      : null;
  return { rows: items, nextCursor };
}
