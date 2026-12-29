import { issueKeyFor } from "../../lib/issueKeys.js";
import type { FastifyInstance } from "fastify";
import type { IssuePriority, IssueStatus, PrismaClient } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import {
  getProjectRole,
  hasPermission,
  requireMembership,
  requirePermission,
} from "../../lib/authz.js";
import { validationError } from "../../lib/errors.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { recordActivity } from "../../storage/activity.js";
import { enqueueWebhookDeliveries } from "../../lib/webhooks.js";

/**
 * Import/export (Step 7j). One normalized draft pipeline feeds CSV, vendor
 * JSON (Plane/Linear/Trello/Asana/ClickUp), and Redmine API imports:
 * preview validates + resolves assignees/labels without writing; commit
 * re-runs the same normalization and creates issues in one transaction
 * (invalid rows are reported and skipped, never half-written). Wiki import
 * (Confluence/XWiki XML) creates project pages instead of issues.
 */

interface Draft {
  title: string;
  description: string;
  status: IssueStatus;
  priority: IssuePriority;
  estimate: number | null;
  dueDate: string | null;
  assigneeEmail: string | null;
  labelNames: string[];
  parentNumber: number | null;
  parentKey: string | null;
  key: string | null;
  sourceIndex: number;
}

interface DraftError {
  index: number;
  message: string;
}

const MAX_IMPORT_ROWS = 1000;

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (inQuotes) throw validationError("Malformed CSV: unterminated quote");
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

const HEADER_ALIASES: Record<string, keyof Draft | "ignore"> = {
  title: "title",
  summary: "title",
  name: "title",
  description: "description",
  body: "description",
  notes: "description",
  status: "status",
  state: "status",
  priority: "priority",
  estimate: "estimate",
  points: "estimate",
  story_points: "estimate",
  duedate: "dueDate",
  due_date: "dueDate",
  due: "dueDate",
  assignee: "assigneeEmail",
  assigneeemail: "assigneeEmail",
  assignee_email: "assigneeEmail",
  labels: "labelNames",
  tags: "labelNames",
  parentnumber: "parentNumber",
  parent_number: "parentNumber",
};

function normalizeStatus(raw: unknown): IssueStatus {
  const s = String(raw ?? "").toLowerCase();
  if (s.includes("done") || s.includes("complete") || s.includes("closed")) return "done";
  if (s.includes("progress") || s.includes("doing")) return "in_progress";
  return "open";
}

function normalizePriority(raw: unknown): IssuePriority {
  if (typeof raw === "number") {
    // Linear numeric priorities: 0 none, 1 urgent, 2 high, 3 medium, 4 low.
    return (["none", "urgent", "high", "medium", "low"] as IssuePriority[])[Math.min(4, Math.max(0, raw))]!;
  }
  const p = String(raw ?? "").toLowerCase();
  if (p === "urgent" || p === "critical" || p === "highest") return "urgent";
  if (p === "high") return "high";
  if (p === "medium" || p === "normal" || p === "med") return "medium";
  if (p === "low") return "low";
  return "none";
}

function baseDraft(index: number): Draft {
  return {
    title: "",
    description: "",
    status: "open",
    priority: "none",
    estimate: null,
    dueDate: null,
    assigneeEmail: null,
    labelNames: [],
    parentNumber: null,
    parentKey: null,
    key: null,
    sourceIndex: index,
  };
}

function draftsFromCsv(csv: string): { drafts: Draft[]; errors: DraftError[]; ignoredHeaders: string[] } {
  if (csv.length > 2_000_000) throw validationError("CSV too large (max 2MB)");
  const rows = parseCsv(csv);
  if (rows.length === 0) throw validationError("CSV is empty");
  const headers = rows[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const dataRows = rows.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw validationError(`Too many rows (max ${MAX_IMPORT_ROWS})`);
  }
  const columnField: Array<keyof Draft | "ignore" | null> = headers.map(
    (h) => HEADER_ALIASES[h] ?? "ignore",
  );
  const ignoredHeaders = headers.filter((_, i) => columnField[i] === "ignore");
  if (!columnField.includes("title")) {
    throw validationError("CSV must include a title column");
  }
  const errors: DraftError[] = [];
  const drafts: Draft[] = [];
  dataRows.forEach((cells, index) => {
    const draft = baseDraft(index);
    cells.forEach((cell, col) => {
      const field = columnField[col];
      if (!field || field === "ignore") return;
      const value = cell.trim();
      if (value === "") return;
      switch (field) {
        case "title":
          draft.title = value.slice(0, 200);
          break;
        case "description":
          draft.description = value.slice(0, 10_000);
          break;
        case "status":
          draft.status = normalizeStatus(value);
          break;
        case "priority":
          draft.priority = normalizePriority(value);
          break;
        case "estimate": {
          const n = Number(value);
          if (!Number.isInteger(n) || n < 0 || n > 10_000) {
            errors.push({ index, message: `Invalid estimate "${value}"` });
          } else {
            draft.estimate = n;
          }
          break;
        }
        case "dueDate":
          if (Number.isNaN(new Date(value).getTime())) {
            errors.push({ index, message: `Invalid due date "${value}"` });
          } else {
            draft.dueDate = new Date(value).toISOString();
          }
          break;
        case "assigneeEmail":
          draft.assigneeEmail = value.toLowerCase();
          break;
        case "labelNames":
          draft.labelNames = value.split(/[;|]/).map((s) => s.trim()).filter(Boolean).slice(0, 20);
          break;
        case "parentNumber": {
          const n = Number(value);
          if (!Number.isInteger(n) || n <= 0) {
            errors.push({ index, message: `Invalid parent number "${value}"` });
          } else {
            draft.parentNumber = n;
          }
          break;
        }
        default:
          break;
      }
    });
    if (!draft.title) errors.push({ index, message: "Missing title" });
    else drafts.push(draft);
  });
  return { drafts, errors, ignoredHeaders };
}

function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function draftsFromJson(format: string, payload: unknown): { drafts: Draft[]; errors: DraftError[] } {
  const errors: DraftError[] = [];
  const drafts: Draft[] = [];
  const root = (payload ?? {}) as Record<string, unknown>;
  const push = (index: number, partial: Partial<Draft>) => {
    const draft = { ...baseDraft(index), ...partial, sourceIndex: index };
    if (!draft.title) errors.push({ index, message: "Missing title" });
    else drafts.push(draft);
  };

  if (format === "plane") {
    const items = (root.issues as Array<Record<string, unknown>>) ?? [];
    items.forEach((it, i) =>
      push(i, {
        title: String(it.name ?? it.title ?? ""),
        description: stripTags(String(it.description_html ?? it.description ?? "")),
        status: normalizeStatus((it.state as Record<string, unknown>)?.name ?? it.state),
        priority: normalizePriority(it.priority),
        estimate: typeof it.estimate_point === "number" ? it.estimate_point : null,
        labelNames: (((it.label_names as string[]) ?? (it.labels as string[]) ?? []) as string[]).slice(0, 20),
        key: typeof it.id === "string" ? it.id : null,
        parentKey: typeof it.parent === "string" ? it.parent : null,
      }),
    );
  } else if (format === "linear") {
    const nodes =
      ((root.issues as Record<string, unknown>)?.nodes as Array<Record<string, unknown>>) ??
      (root.issues as Array<Record<string, unknown>>) ??
      [];
    nodes.forEach((it, i) =>
      push(i, {
        title: String(it.title ?? ""),
        description: String(it.description ?? ""),
        status: normalizeStatus((it.state as Record<string, unknown>)?.name),
        priority: normalizePriority(it.priority),
        assigneeEmail: ((it.assignee as Record<string, unknown>)?.email as string) ?? null,
        labelNames: (
          (((it.labels as Record<string, unknown>)?.nodes as Array<Record<string, unknown>>) ?? []).map((l) =>
            String(l.name ?? ""),
          )
        ).filter(Boolean),
        key: typeof it.id === "string" ? it.id : null,
        parentKey: typeof it.parentId === "string" ? it.parentId : null,
      }),
    );
  } else if (format === "trello") {
    const lists = (root.lists as Array<Record<string, unknown>>) ?? [];
    const listName = new Map(lists.map((l) => [String(l.id), String(l.name ?? "")]));
    const cards = (root.cards as Array<Record<string, unknown>>) ?? [];
    cards.forEach((it, i) =>
      push(i, {
        title: String(it.name ?? it.title ?? ""),
        description: String(it.desc ?? it.description ?? ""),
        status: normalizeStatus(listName.get(String(it.idList))),
        dueDate: typeof it.due === "string" ? it.due : null,
        labelNames: (((it.labels as Array<Record<string, unknown>>) ?? []).map((l) => String(l.name ?? ""))).filter(Boolean),
        key: typeof it.id === "string" ? it.id : null,
      }),
    );
  } else if (format === "asana") {
    const tasks = (root.tasks as Array<Record<string, unknown>>) ?? (root.data as Array<Record<string, unknown>>) ?? [];
    tasks.forEach((it, i) =>
      push(i, {
        title: String(it.name ?? it.title ?? ""),
        description: String(it.notes ?? it.description ?? ""),
        status: it.completed === true ? "done" : "open",
        dueDate: typeof it.due_on === "string" ? it.due_on : typeof it.due_at === "string" ? it.due_at : null,
        assigneeEmail: ((it.assignee as Record<string, unknown>)?.email as string) ?? null,
        labelNames: (((it.tags as Array<Record<string, unknown>>) ?? []).map((t) => String(t.name ?? ""))).filter(Boolean),
        key: typeof it.gid === "string" ? it.gid : null,
      }),
    );
  } else if (format === "clickup") {
    const tasks = (root.tasks as Array<Record<string, unknown>>) ?? [];
    tasks.forEach((it, i) =>
      push(i, {
        title: String(it.name ?? it.title ?? ""),
        description: String(it.description ?? ""),
        status: normalizeStatus((it.status as Record<string, unknown>)?.status ?? it.status),
        priority: normalizePriority((it.priority as Record<string, unknown>)?.priority ?? it.priority),
        assigneeEmail:
          (((it.assignees as Array<Record<string, unknown>>) ?? [])[0]?.email as string) ?? null,
        labelNames: (((it.tags as Array<Record<string, unknown>>) ?? []).map((t) => String(t.name ?? ""))).filter(Boolean),
        key: typeof it.id === "string" ? it.id : null,
        parentKey: typeof it.parent === "string" ? it.parent : null,
      }),
    );
  } else {
    throw validationError(`Unknown import format: ${format}`);
  }
  if (drafts.length + errors.length > MAX_IMPORT_ROWS) {
    throw validationError(`Too many rows (max ${MAX_IMPORT_ROWS})`);
  }
  return { drafts, errors };
}

function csvEscape(value: string | number | null): string {
  if (value === null) return "";
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function registerImportRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  const writeRole = async (req: { params: { id: string }; userId: string }) => {
    const role = await requireMembership(prisma, req.params.id, req.userId);
    requirePermission(role, "issues.create");
    return role;
  };

  /** Resolve assignees against effective members; invalid rows become errors. */
  async function validateDrafts(
    projectId: string,
    drafts: Draft[],
  ): Promise<{ valid: Draft[]; errors: DraftError[] }> {
    const errors: DraftError[] = [];
    const valid: Draft[] = [];
    const assigneeCache = new Map<string, boolean>();
    for (const draft of drafts) {
      if (draft.assigneeEmail) {
        const cached = assigneeCache.get(draft.assigneeEmail);
        let ok = cached;
        if (ok === undefined) {
          const user = await prisma.user.findUnique({
            where: { email: draft.assigneeEmail },
            select: { id: true },
          });
          if (!user) ok = false;
          else {
            const role = await getProjectRole(prisma, projectId, user.id);
            ok = role !== null && hasPermission(role, "issues.update");
          }
          assigneeCache.set(draft.assigneeEmail, ok);
        }
        if (!ok) {
          errors.push({
            index: draft.sourceIndex,
            message: `Assignee ${draft.assigneeEmail} is not an issue-working project member`,
          });
          continue;
        }
      }
      if (draft.dueDate && Number.isNaN(new Date(draft.dueDate).getTime())) {
        errors.push({ index: draft.sourceIndex, message: "Invalid due date" });
        continue;
      }
      valid.push(draft);
    }
    return { valid, errors };
  }

  async function commitDrafts(
    projectId: string,
    actorId: string,
    drafts: Draft[],
  ): Promise<{ created: number; issueIds: string[] }> {
    return prisma.$transaction(async (tx) => {
      const labelByName = new Map(
        (await tx.label.findMany({ where: { projectId } })).map((l) => [l.name, l.id]),
      );
      const ensureLabel = async (name: string): Promise<string> => {
        const existing = labelByName.get(name);
        if (existing) return existing;
        const created = await tx.label.create({ data: { projectId, name } });
        labelByName.set(name, created.id);
        return created.id;
      };
      const existingByNumber = new Map(
        (await tx.issue.findMany({ where: { projectId }, select: { id: true, number: true } })).map((i) => [
          i.number,
          i.id,
        ]),
      );
      const userIdByEmail = new Map<string, string | null>();
      const assigneeFor = async (email: string | null): Promise<string | null> => {
        if (!email) return null;
        if (!userIdByEmail.has(email)) {
          const u = await tx.user.findUnique({ where: { email }, select: { id: true } });
          userIdByEmail.set(email, u?.id ?? null);
        }
        return userIdByEmail.get(email) ?? null;
      };

      const createdByKey = new Map<string, string>();
      const issueIds: string[] = [];
      for (const draft of drafts) {
        const updated = await tx.project.update({
          where: { id: projectId },
          data: { issueCounter: { increment: 1 } },
          select: { issueCounter: true, keyPrefix: true },
        });
        const parentId =
          (draft.parentKey ? createdByKey.get(draft.parentKey) : undefined) ??
          (draft.parentNumber ? existingByNumber.get(draft.parentNumber) : undefined) ??
          null;
        const created = await tx.issue.create({
          data: {
            projectId,
            number: updated.issueCounter,
            issueKey: issueKeyFor(updated.keyPrefix, updated.issueCounter),
            title: draft.title,
            description: draft.description,
            status: draft.status,
            priority: draft.priority,
            estimate: draft.estimate,
            dueDate: draft.dueDate ? new Date(draft.dueDate) : null,
            assigneeId: await assigneeFor(draft.assigneeEmail),
            parentId,
            reporterId: actorId,
          },
        });
        if (draft.key) createdByKey.set(draft.key, created.id);
        existingByNumber.set(created.number, created.id);
        issueIds.push(created.id);
        if (draft.labelNames.length > 0) {
          const ids: string[] = [];
          for (const name of draft.labelNames) ids.push(await ensureLabel(name));
          await tx.issueLabel.createMany({
            data: ids.map((labelId) => ({ issueId: created.id, labelId })),
            skipDuplicates: true,
          });
        }
        await recordActivity(tx, {
          projectId,
          actorId,
          type: "issue.created",
          subjectType: "issue",
          subjectId: created.id,
          metadata: { issueNumber: created.number, imported: true },
        });
        await enqueueWebhookDeliveries(tx, projectId, "issue.created", {
          event: "issue.created",
          issue: { id: created.id, number: created.number, title: created.title, status: created.status, priority: created.priority },
        });
      }
      return { created: issueIds.length, issueIds };
    });
  }

  /* ---------- CSV export ---------- */

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/issues/export.csv",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "issues.read");
      const issues = await prisma.issue.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ number: "asc" }],
        include: {
          assignee: { select: { email: true } },
          reporter: { select: { email: true } },
          parent: { select: { number: true } },
          issueLabels: { include: { label: { select: { name: true } } } },
        },
      });
      const header = ["number", "title", "description", "status", "priority", "estimate", "dueDate", "assigneeEmail", "reporterEmail", "parentNumber", "labels"];
      const lines = [header.join(",")];
      for (const issue of issues) {
        lines.push(
          [
            issue.number,
            csvEscape(issue.title),
            csvEscape(issue.description),
            issue.status,
            issue.priority,
            csvEscape(issue.estimate?.toString() ?? null),
            csvEscape(issue.dueDate?.toISOString() ?? null),
            csvEscape(issue.assignee?.email ?? null),
            csvEscape(issue.reporter?.email ?? null),
            csvEscape(issue.parent?.number?.toString() ?? null),
            csvEscape(issue.issueLabels.map((l) => l.label.name).join(";")),
          ].join(","),
        );
      }
      return reply
        .header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="project-${req.params.id}-issues.csv"`)
        .send(lines.join("\n") + "\n");
    },
  );

  /* ---------- CSV import ---------- */

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/imports/csv/preview",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(z.object({ csv: z.string().min(1).max(2_000_000) }).strict(), req.body);
      const { drafts, errors, ignoredHeaders } = draftsFromCsv(body.csv);
      const { valid, errors: validationErrors } = await validateDrafts(req.params.id, drafts);
      return reply.send({
        total: drafts.length + errors.filter((e) => e.message === "Missing title").length,
        valid: valid.length,
        errors: [...errors, ...validationErrors],
        ignoredHeaders,
        drafts: valid.map((d) => ({ title: d.title, status: d.status, priority: d.priority, assigneeEmail: d.assigneeEmail, labels: d.labelNames })),
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/imports/csv/commit",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(z.object({ csv: z.string().min(1).max(2_000_000) }).strict(), req.body);
      const { drafts, errors } = draftsFromCsv(body.csv);
      const { valid, errors: validationErrors } = await validateDrafts(req.params.id, drafts);
      const result = await commitDrafts(req.params.id, req.userId, valid);
      return reply.send({ ...result, skipped: [...errors, ...validationErrors] });
    },
  );

  /* ---------- JSON vendor imports ---------- */

  const jsonImportSchema = z.object({
    format: z.enum(["plane", "linear", "trello", "asana", "clickup"]),
    payload: z.unknown(),
  });

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/imports/json/preview",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(jsonImportSchema, req.body);
      const { drafts, errors } = draftsFromJson(body.format, body.payload);
      const { valid, errors: validationErrors } = await validateDrafts(req.params.id, drafts);
      return reply.send({
        total: drafts.length,
        valid: valid.length,
        errors: [...errors, ...validationErrors],
        drafts: valid.map((d) => ({ title: d.title, status: d.status, priority: d.priority, assigneeEmail: d.assigneeEmail, labels: d.labelNames })),
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/imports/json/commit",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(jsonImportSchema, req.body);
      const { drafts, errors } = draftsFromJson(body.format, body.payload);
      const { valid, errors: validationErrors } = await validateDrafts(req.params.id, drafts);
      const result = await commitDrafts(req.params.id, req.userId, valid);
      return reply.send({ ...result, skipped: [...errors, ...validationErrors] });
    },
  );

  /* ---------- Redmine API import ---------- */

  const redmineSchema = z
    .object({
      baseUrl: z.string().url().max(2000),
      apiKey: z.string().min(1).max(500),
      projectRef: z.string().min(1).max(200),
    })
    .strict();

  async function fetchRedmineDrafts(body: z.infer<typeof redmineSchema>): Promise<{ drafts: Draft[]; errors: DraftError[] }> {
    const base = body.baseUrl.replace(/\/+$/, "");
    const host = new URL(base).hostname.toLowerCase();
    if (host === "169.254.169.254" || host === "metadata.google.internal") {
      throw validationError("Blocked base URL");
    }
    const url = `${base}/projects/${encodeURIComponent(body.projectRef)}/issues.json?limit=100&status_id=*`;
    const res = await fetch(url, {
      headers: { "x-redmine-api-key": body.apiKey, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (!res || !res.ok) throw validationError(`Redmine request failed${res ? `: HTTP ${res.status}` : ""}`);
    const data = (await res.json().catch(() => null)) as { issues?: Array<Record<string, unknown>> } | null;
    const issues = data?.issues ?? [];
    const drafts: Draft[] = [];
    const errors: DraftError[] = [];
    issues.forEach((it, i) => {
      const draft = baseDraft(i);
      draft.title = String(it.subject ?? "").slice(0, 200);
      draft.description = String(it.description ?? "").slice(0, 10_000);
      draft.status = normalizeStatus((it.status as Record<string, unknown>)?.name);
      draft.priority = normalizePriority((it.priority as Record<string, unknown>)?.name);
      const due = it.due_date as string | undefined;
      draft.dueDate = due ? new Date(due).toISOString() : null;
      if (!draft.title) errors.push({ index: i, message: "Missing title" });
      else drafts.push(draft);
    });
    return { drafts, errors };
  }

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/imports/redmine/preview",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(redmineSchema, req.body);
      const { drafts, errors } = await fetchRedmineDrafts(body);
      const { valid, errors: validationErrors } = await validateDrafts(req.params.id, drafts);
      return reply.send({
        total: drafts.length,
        valid: valid.length,
        errors: [...errors, ...validationErrors],
        drafts: valid.map((d) => ({ title: d.title, status: d.status, priority: d.priority })),
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/imports/redmine/commit",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(redmineSchema, req.body);
      const { drafts, errors } = await fetchRedmineDrafts(body);
      const { valid, errors: validationErrors } = await validateDrafts(req.params.id, drafts);
      const result = await commitDrafts(req.params.id, req.userId, valid);
      return reply.send({ ...result, skipped: [...errors, ...validationErrors] });
    },
  );

  /* ---------- Wiki import (Confluence/XWiki XML → project pages) ---------- */

  function extractWikiPages(format: string, payload: string): Array<{ title: string; bodyMd: string }> {
    if (payload.length > 5_000_000) throw validationError("Wiki payload too large (max 5MB)");
    const pages: Array<{ title: string; bodyMd: string }> = [];
    if (format === "xwiki") {
      const chunks = payload.split(/<xwiki:document|<document[\s>]/i).slice(1);
      for (const chunk of chunks) {
        const title = chunk.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
        const content = chunk.match(/<content>([\s\S]*?)<\/content>/i)?.[1] ?? chunk;
        if (title) pages.push({ title: stripTags(title).slice(0, 200), bodyMd: stripTags(content).slice(0, 50_000) });
      }
    } else {
      // Confluence storage format: one <h1> per page-ish block is unreliable;
      // treat the whole export as one page titled by <title> when present.
      const title = payload.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
      pages.push({
        title: title ? stripTags(title).slice(0, 200) : "Imported wiki page",
        bodyMd: stripTags(payload).slice(0, 50_000),
      });
    }
    if (pages.length === 0) throw validationError("No pages found in wiki payload");
    if (pages.length > 200) throw validationError("Too many pages (max 200)");
    return pages;
  }

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/imports/wiki/preview",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(
        z.object({ format: z.enum(["confluence", "xwiki"]), payload: z.string().min(1) }).strict(),
        req.body,
      );
      const pages = extractWikiPages(body.format, body.payload);
      return reply.send({ total: pages.length, titles: pages.map((p) => p.title) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/imports/wiki/commit",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "issues.update");
      const body = parseBody(
        z.object({ format: z.enum(["confluence", "xwiki"]), payload: z.string().min(1) }).strict(),
        req.body,
      );
      const pages = extractWikiPages(body.format, body.payload);
      const created = await prisma.$transaction(async (tx) => {
        const ids: string[] = [];
        for (const p of pages) {
          const page = await tx.page.create({
            data: {
              scope: "project",
              projectId: req.params.id,
              title: p.title,
              bodyMd: p.bodyMd,
              createdById: req.userId,
            },
          });
          await tx.pageRevision.create({
            data: { pageId: page.id, editorId: req.userId, title: page.title, bodyMd: page.bodyMd },
          });
          await recordActivity(tx, {
            projectId: req.params.id,
            actorId: req.userId,
            type: "page.created",
            subjectType: "page",
            subjectId: page.id,
            metadata: { imported: true },
          });
          ids.push(page.id);
        }
        return ids;
      });
      return reply.send({ created: created.length, pageIds: created });
    },
  );
}
