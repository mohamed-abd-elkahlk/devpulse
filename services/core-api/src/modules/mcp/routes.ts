import { issueKeyFor } from "../../lib/issueKeys.js";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { z } from "zod";
import { ISSUE_PRIORITIES, ISSUE_STATUSES } from "@devpulse/shared-types";
import type { Config } from "../../config.js";
import {
  getProjectRole,
  hasPermission,
  requireMembership,
  requirePermission,
} from "../../lib/authz.js";
import { ApiError, validationError } from "../../lib/errors.js";
import { cursorWhere, decodeCursor, encodeCursor } from "../../lib/pagination.js";
import { serializeIssue, serializeProject } from "../../lib/serialize.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { recordActivity } from "../../storage/activity.js";
import { addWatcher } from "../../storage/notifications.js";

/**
 * MCP server (Step 7k): JSON-RPC 2.0 tools over the existing authenticated
 * API surface. Auth is the normal bearer/PAT pipeline (app.ts converts
 * PATs and stamps `x-pat-scope`); tool-level checks re-run the same
 * membership/permission rules as the REST routes, and read-scope PATs can
 * only call read tools. No model/AI is involved — this is a tool bridge
 * for external agents, scoped to the caller's own permissions.
 */

const READ_TOOLS = new Set(["list_projects", "list_issues", "search_issues", "get_issue"]);

const TOOLS = [
  {
    name: "list_projects",
    description: "List projects visible to the caller.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_issues",
    description: "List issues in a project with optional filters.",
    inputSchema: {
      type: "object",
      required: ["projectId"],
      properties: {
        projectId: { type: "string" },
        status: { type: "string", enum: ["open", "in_progress", "done"] },
        priority: { type: "string" },
        assigneeId: { type: "string" },
        cursor: { type: "string" },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "search_issues",
    description: "Search issues in a project by text (title/description contains).",
    inputSchema: {
      type: "object",
      required: ["projectId", "q"],
      properties: { projectId: { type: "string" }, q: { type: "string" }, cursor: { type: "string" } },
    },
  },
  {
    name: "get_issue",
    description: "Get one issue by id, including labels and reviewers.",
    inputSchema: { type: "object", required: ["issueId"], properties: { issueId: { type: "string" } } },
  },
  {
    name: "create_issue",
    description: "Create an issue in a project.",
    inputSchema: {
      type: "object",
      required: ["projectId", "title"],
      properties: {
        projectId: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        status: { type: "string", enum: ["open", "in_progress", "done"] },
        priority: { type: "string" },
        estimate: { type: "number" },
        assigneeId: { type: "string" },
        labelIds: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "update_issue",
    description: "Update issue fields (title/description/status/priority/estimate/assigneeId).",
    inputSchema: {
      type: "object",
      required: ["issueId"],
      properties: {
        issueId: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        status: { type: "string", enum: ["open", "in_progress", "done"] },
        priority: { type: "string" },
        estimate: { type: "number" },
        assigneeId: { type: "string" },
      },
    },
  },
  {
    name: "add_comment",
    description: "Add a comment to an issue (mentions are not processed via MCP in v1).",
    inputSchema: {
      type: "object",
      required: ["issueId", "body"],
      properties: { issueId: { type: "string" }, body: { type: "string" } },
    },
  },
] as const;

export function registerMcpRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);

  const rpcError = (id: unknown, code: number, message: string) => ({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
  });
  const toolResult = (id: unknown, value: unknown, isError = false) => ({
    jsonrpc: "2.0",
    id: id ?? null,
    result: {
      content: [{ type: "text", text: JSON.stringify(value) }],
      ...(isError ? { isError: true } : {}),
    },
  });

  const loadIssue = async (issueId: string) =>
    prisma.issue.findUnique({
      where: { id: issueId },
      include: {
        issueLabels: { include: { label: true } },
        reviewers: { select: { userId: true } },
      },
    });

  const serializeLoaded = (row: NonNullable<Awaited<ReturnType<typeof loadIssue>>>) =>
    serializeIssue(row, row.issueLabels.map((x) => x.label), row.reviewers.map((r) => r.userId));

  async function callTool(name: string, args: Record<string, unknown>, userId: string, patScope: string | undefined): Promise<unknown> {
    if (patScope === "read" && !READ_TOOLS.has(name)) {
      throw new ApiError("FORBIDDEN", `Read-only token cannot call ${name}`);
    }
    switch (name) {
      case "list_projects": {
        const rows = await prisma.project.findMany({
          where: {
            OR: [
              { members: { some: { userId } } },
              { visibility: "workspace", workspace: { is: { members: { some: { userId } } } } },
            ],
          },
          orderBy: [{ createdAt: "asc" }],
          take: 100,
        });
        return { projects: rows.map(serializeProject) };
      }
      case "list_issues":
      case "search_issues": {
        const parsed = z
          .object({
            projectId: z.string().uuid(),
            status: z.enum(ISSUE_STATUSES).optional(),
            priority: z.enum(ISSUE_PRIORITIES).optional(),
            assigneeId: z.string().uuid().optional(),
            q: z.string().max(100).optional(),
            cursor: z.string().optional(),
            limit: z.number().int().min(1).max(100).optional(),
          })
          .strict()
          .parse(args);
        if (name === "search_issues" && !parsed.q) throw validationError("q is required");
        const role = await requireMembership(prisma, parsed.projectId, userId);
        requirePermission(role, "issues.read");
        const limit = parsed.limit ?? 25;
        const cursor = parsed.cursor ? decodeCursor(parsed.cursor) : undefined;
        const rows = await prisma.issue.findMany({
          where: {
            projectId: parsed.projectId,
            ...(name === "list_issues" && parsed.status ? { status: parsed.status } : {}),
            ...(name === "list_issues" && parsed.priority ? { priority: parsed.priority } : {}),
            ...(name === "list_issues" && parsed.assigneeId ? { assigneeId: parsed.assigneeId } : {}),
            ...(parsed.q
              ? {
                  OR: [
                    { title: { contains: parsed.q, mode: "insensitive" as const } },
                    { description: { contains: parsed.q, mode: "insensitive" as const } },
                  ],
                }
              : {}),
            ...(cursor ? cursorWhere(cursor, "desc") : {}),
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: limit + 1,
          include: {
            issueLabels: { include: { label: true } },
            reviewers: { select: { userId: true } },
          },
        });
        const items = rows.slice(0, limit);
        const last = items[items.length - 1];
        return {
          issues: items.map(serializeLoaded),
          nextCursor:
            rows.length > limit && last
              ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
              : null,
        };
      }
      case "get_issue": {
        const parsed = z.object({ issueId: z.string().uuid() }).strict().parse(args);
        const row = await loadIssue(parsed.issueId);
        if (!row) throw new ApiError("NOT_FOUND", "Issue not found");
        const role = await requireMembership(prisma, row.projectId, userId);
        requirePermission(role, "issues.read");
        return serializeLoaded(row);
      }
      case "create_issue": {
        const parsed = z
          .object({
            projectId: z.string().uuid(),
            title: z.string().min(1).max(200),
            description: z.string().max(10_000).default(""),
            status: z.enum(ISSUE_STATUSES).default("open"),
            priority: z.enum(ISSUE_PRIORITIES).default("none"),
            estimate: z.number().int().min(0).max(10_000).nullable().optional(),
            assigneeId: z.string().uuid().nullable().optional(),
            labelIds: z.array(z.string().uuid()).max(20).default([]),
          })
          .strict()
          .parse(args);
        const role = await requireMembership(prisma, parsed.projectId, userId);
        requirePermission(role, "issues.create");
        const created = await prisma.$transaction(async (tx) => {
          if (parsed.assigneeId) {
            const ar = await getProjectRole(tx, parsed.projectId, parsed.assigneeId);
            if (!ar || !hasPermission(ar, "issues.update")) {
              throw validationError("assigneeId must be a project member with an issue-working role");
            }
          }
          const uniqueLabels = [...new Set(parsed.labelIds)];
          const labels = uniqueLabels.length
            ? await tx.label.findMany({ where: { id: { in: uniqueLabels }, projectId: parsed.projectId } })
            : [];
          if (labels.length !== uniqueLabels.length) {
            throw validationError("labelIds must belong to this project");
          }
          const updated = await tx.project.update({
            where: { id: parsed.projectId },
            data: { issueCounter: { increment: 1 } },
            select: { issueCounter: true, keyPrefix: true },
          });
          const issue = await tx.issue.create({
            data: {
              projectId: parsed.projectId,
              number: updated.issueCounter,
              issueKey: issueKeyFor(updated.keyPrefix, updated.issueCounter),
              title: parsed.title,
              description: parsed.description,
              status: parsed.status,
              priority: parsed.priority,
              estimate: parsed.estimate ?? null,
              assigneeId: parsed.assigneeId ?? null,
              reporterId: userId,
            },
          });
          if (labels.length > 0) {
            await tx.issueLabel.createMany({
              data: labels.map((l) => ({ issueId: issue.id, labelId: l.id })),
              skipDuplicates: true,
            });
          }
          await addWatcher(tx, issue.id, userId);
          if (parsed.assigneeId) await addWatcher(tx, issue.id, parsed.assigneeId);
          await recordActivity(tx, {
            projectId: parsed.projectId,
            actorId: userId,
            type: "issue.created",
            subjectType: "issue",
            subjectId: issue.id,
            metadata: { issueNumber: issue.number },
          });
          return tx.issue.findUniqueOrThrow({
            where: { id: issue.id },
            include: {
              issueLabels: { include: { label: true } },
              reviewers: { select: { userId: true } },
            },
          });
        });
        return serializeLoaded(created);
      }
      case "update_issue": {
        const parsed = z
          .object({
            issueId: z.string().uuid(),
            title: z.string().min(1).max(200).optional(),
            description: z.string().max(10_000).optional(),
            status: z.enum(ISSUE_STATUSES).optional(),
            priority: z.enum(ISSUE_PRIORITIES).optional(),
            estimate: z.number().int().min(0).max(10_000).nullable().optional(),
            assigneeId: z.string().uuid().nullable().optional(),
          })
          .strict()
          .parse(args);
        const existing = await prisma.issue.findUnique({ where: { id: parsed.issueId } });
        if (!existing) throw new ApiError("NOT_FOUND", "Issue not found");
        const role = await requireMembership(prisma, existing.projectId, userId);
        requirePermission(role, "issues.update");
        const updated = await prisma.$transaction(async (tx) => {
          if (parsed.assigneeId) {
            const ar = await getProjectRole(tx, existing.projectId, parsed.assigneeId);
            if (!ar || !hasPermission(ar, "issues.update")) {
              throw validationError("assigneeId must be a project member with an issue-working role");
            }
          }
          const next = await tx.issue.update({
            where: { id: existing.id },
            data: {
              ...(parsed.title !== undefined ? { title: parsed.title } : {}),
              ...(parsed.description !== undefined ? { description: parsed.description } : {}),
              ...(parsed.status !== undefined ? { status: parsed.status } : {}),
              ...(parsed.priority !== undefined ? { priority: parsed.priority } : {}),
              ...(parsed.estimate !== undefined ? { estimate: parsed.estimate } : {}),
              ...(parsed.assigneeId !== undefined ? { assigneeId: parsed.assigneeId } : {}),
            },
          });
          await recordActivity(tx, {
            projectId: existing.projectId,
            actorId: userId,
            type: "issue.updated",
            subjectType: "issue",
            subjectId: next.id,
            metadata: {
              issueNumber: next.number,
              changedFields: Object.keys(parsed).filter((k) => k !== "issueId"),
            },
          });
          return tx.issue.findUniqueOrThrow({
            where: { id: next.id },
            include: {
              issueLabels: { include: { label: true } },
              reviewers: { select: { userId: true } },
            },
          });
        });
        return serializeLoaded(updated);
      }
      case "add_comment": {
        const parsed = z
          .object({ issueId: z.string().uuid(), body: z.string().min(1).max(5000) })
          .strict()
          .parse(args);
        const existing = await prisma.issue.findUnique({
          where: { id: parsed.issueId },
          select: { id: true, projectId: true, number: true },
        });
        if (!existing) throw new ApiError("NOT_FOUND", "Issue not found");
        const role = await requireMembership(prisma, existing.projectId, userId);
        requirePermission(role, "comments.create");
        const comment = await prisma.$transaction(async (tx) => {
          const created = await tx.comment.create({
            data: { issueId: existing.id, authorId: userId, body: parsed.body },
          });
          await recordActivity(tx, {
            projectId: existing.projectId,
            actorId: userId,
            type: "comment.created",
            subjectType: "comment",
            subjectId: created.id,
            metadata: { issueId: existing.id, issueNumber: existing.number },
          });
          return created;
        });
        return {
          id: comment.id,
          issueId: comment.issueId,
          authorId: comment.authorId,
          body: comment.body,
          createdAt: comment.createdAt.toISOString(),
        };
      }
      default:
        throw new ApiError("NOT_FOUND", `Unknown tool: ${name}`);
    }
  }

  app.post(
    "/api/v1/mcp",
    { preHandler: authenticate },
    async (req, reply) => {
      const body = (req.body ?? {}) as { id?: unknown; method?: unknown; params?: unknown };
      const id = body.id ?? null;
      if (typeof body.method !== "string") {
        return reply.send(rpcError(id, -32600, "Invalid request: method required"));
      }
      try {
        switch (body.method) {
          case "initialize":
            return reply.send({
              jsonrpc: "2.0",
              id,
              result: {
                protocolVersion: "2024-11-05",
                serverInfo: { name: "devpulse", version: "0.1.0" },
                capabilities: { tools: {} },
              },
            });
          case "ping":
            return reply.send({ jsonrpc: "2.0", id, result: {} });
          case "tools/list":
            return reply.send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
          case "tools/call": {
            const params = (body.params ?? {}) as { name?: unknown; arguments?: Record<string, unknown> };
            if (typeof params.name !== "string") {
              return reply.send(rpcError(id, -32602, "tools/call requires a tool name"));
            }
            const patScope = req.headers["x-pat-scope"] as string | undefined;
            try {
              const value = await callTool(params.name, params.arguments ?? {}, req.userId, patScope);
              return reply.send(toolResult(id, value));
            } catch (err) {
              if (err instanceof ApiError) {
                return reply.send(
                  toolResult(id, { error: err.message, code: err.code }, true),
                );
              }
              if (err instanceof z.ZodError) {
                return reply.send(
                  toolResult(id, { error: "Invalid tool arguments", code: "VALIDATION_ERROR" }, true),
                );
              }
              throw err;
            }
          }
          default:
            // Notifications (no id) and unknown methods.
            if (id === null) return reply.status(204).send();
            return reply.send(rpcError(id, -32601, `Method not found: ${body.method}`));
        }
      } catch (err) {
        if (err instanceof ApiError) {
          return reply.status(err.status).send(rpcError(id, -32000, err.message));
        }
        throw err;
      }
    },
  );
}
