import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { ISSUE_PRIORITIES, ISSUE_STATUSES } from "@devpulse/shared-types";
import type { Config } from "../../config.js";
import { validationError } from "../../lib/errors.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

/**
 * Global search (Step 7m): JQL-lite over the caller's visible projects.
 * Free-text words match title/description/issueKey (insensitive contains);
 * `status:`, `priority:`, `assignee:<email|me>`, `label:<name>`,
 * `type:<name>`, `before:YYYY-MM-DD`, `after:YYYY-MM-DD` filter issues.
 * Unknown keys fall back to free text. Scope is always limited to projects
 * the caller can effectively access (explicit or workspace-visible), so
 * search never becomes an existence oracle for other projects' content.
 */

const FILTER_KEYS = new Set(["status", "priority", "assignee", "label", "type", "before", "after"]);

interface ParsedQuery {
  words: string[];
  status?: string;
  priority?: string;
  assigneeEmail?: string;
  labelName?: string;
  typeName?: string;
  before?: Date;
  after?: Date;
}

/** Escape LIKE metachars so user input matches literally (Prisma `contains`
 *  passes %/_ through as wildcards — "%_" would otherwise match everything). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function parseQuery(q: string): ParsedQuery {
  const out: ParsedQuery = { words: [] };
  for (const token of q.split(/\s+/).filter(Boolean)) {
    const colon = token.indexOf(":");
    const key = colon > 0 ? token.slice(0, colon).toLowerCase() : "";
    if (colon > 0 && FILTER_KEYS.has(key)) {
      const value = token.slice(colon + 1);
      if (key === "status" && (ISSUE_STATUSES as readonly string[]).includes(value)) out.status = value;
      else if (key === "priority" && (ISSUE_PRIORITIES as readonly string[]).includes(value)) out.priority = value;
      else if (key === "assignee") out.assigneeEmail = value.toLowerCase();
      else if (key === "label") out.labelName = value;
      else if (key === "type") out.typeName = value;
      else if (key === "before" || key === "after") {
        const d = new Date(`${value}T00:00:00.000Z`);
        if (!Number.isNaN(d.getTime())) {
          if (key === "before") out.before = d;
          else out.after = d;
        } else out.words.push(token);
      } else {
        out.words.push(token);
      }
      continue;
    }
    out.words.push(token);
  }
  out.words = out.words.slice(0, 8).map(escapeLike);
  return out;
}

export function registerSearchRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  const visibleProjectIds = async (userId: string): Promise<Map<string, string>> => {
    const rows = await prisma.project.findMany({
      where: {
        OR: [
          { members: { some: { userId } } },
          { visibility: "workspace", workspace: { is: { members: { some: { userId } } } } },
        ],
      },
      select: { id: true, name: true },
    });
    return new Map(rows.map((p) => [p.id, p.name]));
  };

  app.get("/api/v1/search", base, async (req, reply) => {
    const query = req.query as { q?: string };
    const q = String(query.q ?? "").trim();
    if (q.length < 2) throw validationError("q must be at least 2 characters");
    const parsed = parseQuery(q);
    const projects = await visibleProjectIds(req.userId);
    const projectIds = [...projects.keys()];
    if (projectIds.length === 0) {
      return reply.send({ issues: [], pages: [], filtersApplied: parsed });
    }

    let assigneeId: string | null | undefined;
    if (parsed.assigneeEmail) {
      if (parsed.assigneeEmail === "me") assigneeId = req.userId;
      else {
        const u = await prisma.user.findUnique({
          where: { email: parsed.assigneeEmail },
          select: { id: true },
        });
        assigneeId = u?.id ?? null;
      }
    }
    let labelIds: string[] | undefined;
    if (parsed.labelName) {
      const labels = await prisma.label.findMany({
        where: { projectId: { in: projectIds }, name: { equals: parsed.labelName, mode: "insensitive" } },
        select: { id: true },
      });
      labelIds = labels.map((l) => l.id);
    }
    let typeIds: string[] | undefined;
    if (parsed.typeName) {
      const types = await prisma.projectIssueType.findMany({
        where: { projectId: { in: projectIds }, name: { equals: parsed.typeName, mode: "insensitive" } },
        select: { id: true },
      });
      typeIds = types.map((t) => t.id);
    }

    const issues =
      assigneeId === null || labelIds?.length === 0 || typeIds?.length === 0
        ? []
        : await prisma.issue.findMany({
            where: {
              projectId: { in: projectIds },
              ...(parsed.status ? { status: parsed.status as never } : {}),
              ...(parsed.priority ? { priority: parsed.priority as never } : {}),
              ...(assigneeId ? { assigneeId } : {}),
              ...(labelIds ? { issueLabels: { some: { labelId: { in: labelIds } } } } : {}),
              ...(typeIds ? { issueTypeId: { in: typeIds } } : {}),
              ...(parsed.before ? { createdAt: { lt: parsed.before } } : {}),
              ...(parsed.after ? { createdAt: { gte: parsed.after } } : {}),
              ...(parsed.words.length
                ? {
                    OR: parsed.words.flatMap((w) => [
                      { title: { contains: w, mode: "insensitive" as const } },
                      { description: { contains: w, mode: "insensitive" as const } },
                      { issueKey: { contains: w, mode: "insensitive" as const } },
                    ]),
                  }
                : {}),
            },
            orderBy: [{ createdAt: "desc" }],
            take: 50,
            select: { id: true, number: true, issueKey: true, title: true, status: true, priority: true, projectId: true },
          });

    let pages: Array<{ id: string; title: string; projectId: string | null; workspaceId: string | null }> = [];
    if (parsed.words.length > 0) {
      const wsMemberships = await prisma.workspaceMember.findMany({
        where: { userId: req.userId },
        select: { workspaceId: true },
      });
      const wsIds = wsMemberships.map((m) => m.workspaceId);
      pages = await prisma.page.findMany({
        where: {
          OR: [
            { scope: "project", projectId: { in: projectIds } },
            ...(wsIds.length ? [{ scope: "workspace" as const, workspaceId: { in: wsIds } }] : []),
          ],
          AND: [
            {
              OR: parsed.words.flatMap((w) => [
                { title: { contains: w, mode: "insensitive" as const } },
                { bodyMd: { contains: w, mode: "insensitive" as const } },
              ]),
            },
          ],
        },
        orderBy: [{ updatedAt: "desc" }],
        take: 20,
        select: { id: true, title: true, projectId: true, workspaceId: true },
      });
    }

    return reply.send({
      issues: issues.map((i) => ({ ...i, projectName: projects.get(i.projectId) ?? null })),
      pages,
      filtersApplied: parsed,
    });
  });

  app.get("/api/v1/search/autocomplete", base, async (req, reply) => {
    const query = req.query as { prefix?: string };
    const prefix = String(query.prefix ?? "").trim().toLowerCase();
    const projects = await visibleProjectIds(req.userId);
    const projectIds = [...projects.keys()];
    const [labels, types] = projectIds.length
      ? await Promise.all([
          prisma.label.findMany({
            where: { projectId: { in: projectIds } },
            select: { name: true },
            distinct: ["name"],
            take: 50,
          }),
          prisma.projectIssueType.findMany({
            where: { projectId: { in: projectIds } },
            select: { name: true },
            distinct: ["name"],
            take: 50,
          }),
        ])
      : [[], []];
    const match = (value: string) => !prefix || value.toLowerCase().includes(prefix);
    return reply.send({
      fields: ["status", "priority", "assignee", "label", "type", "before", "after"],
      values: {
        status: [...ISSUE_STATUSES].filter(match),
        priority: [...ISSUE_PRIORITIES].filter(match),
        labels: labels.map((l) => l.name).filter(match),
        types: types.map((t) => t.name).filter(match),
      },
    });
  });
}
