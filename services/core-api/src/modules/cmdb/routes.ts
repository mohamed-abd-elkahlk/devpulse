import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { conflict, notFound, validationError } from "../../lib/errors.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { ASSET_DEPENDENCY_TYPES, ASSET_ISSUE_KINDS, ASSET_STATUSES } from "../../lib/enums.js";

/**
 * CMDB/assets (saved-for-later backlog #5), project-scoped like components:
 * asset types carry a field schema (JSON list) that validates asset
 * attributes; assets form a dependency graph (from → to edges) with an
 * impact query (BFS over dependents + dependencies) and asset↔issue links.
 * Imports upsert by (project, name); unknown type names auto-create a
 * schemaless type on commit. Types need project.update; assets/issues
 * links need issues.update; reads need project.read (non-member → 404).
 */

const MAX_IMPORT_ROWS = 1000;
const MAX_IMPORT_BYTES = 2_000_000;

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

const attributeFieldSchema = z
  .object({
    key: z.string().min(1).max(50).regex(/^[a-z][a-z0-9_]*$/),
    label: z.string().min(1).max(100),
    kind: z.enum(["text", "textarea", "number", "date", "select", "checkbox"]),
    required: z.boolean().default(false),
    options: z.array(z.string().min(1).max(100)).max(50).default([]),
  })
  .strict();

const assetTypeCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    description: z.string().max(2000).default(""),
    schema: z.array(attributeFieldSchema).max(20).default([]),
  })
  .strict();
const assetTypePatchSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(2000).optional(),
    schema: z.array(attributeFieldSchema).max(20).optional(),
  })
  .strict();

const attributesSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]));
const assetCreateSchema = z
  .object({
    name: z.string().min(1).max(200),
    typeId: z.string().uuid().nullable().optional(),
    description: z.string().max(5000).default(""),
    status: z.enum(ASSET_STATUSES).default("active"),
    location: z.string().max(500).default(""),
    serialNumber: z.string().max(200).default(""),
    attributes: attributesSchema.default({}),
  })
  .strict();
const assetPatchSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    typeId: z.string().uuid().nullable().optional(),
    description: z.string().max(5000).optional(),
    status: z.enum(ASSET_STATUSES).optional(),
    location: z.string().max(500).optional(),
    serialNumber: z.string().max(200).optional(),
    attributes: attributesSchema.optional(),
  })
  .strict();

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

type SchemaField = { key: string; label: string; kind: string; required: boolean; options: string[] };

function validateAttributes(
  schemaFields: SchemaField[],
  attributes: Record<string, unknown>,
): void {
  if (schemaFields.length === 0) return;
  const known = new Map(schemaFields.map((f) => [f.key, f]));
  for (const key of Object.keys(attributes)) {
    if (!known.has(key)) throw validationError(`Unknown attribute: ${key}`);
  }
  for (const f of schemaFields) {
    const v = attributes[f.key];
    if (f.required && (v === undefined || v === null || v === "")) {
      throw validationError(`Missing required attribute: ${f.label}`);
    }
    if (v === undefined) continue;
    if (f.kind === "number" && typeof v !== "number") throw validationError(`Attribute ${f.label} must be a number`);
    if (f.kind === "checkbox" && typeof v !== "boolean") throw validationError(`Attribute ${f.label} must be a boolean`);
    if (f.kind === "select" && f.options.length > 0 && (typeof v !== "string" || !f.options.includes(v))) {
      throw validationError(`Attribute ${f.label} must be one of: ${f.options.join(", ")}`);
    }
    if ((f.kind === "text" || f.kind === "textarea" || f.kind === "date") && typeof v !== "string") {
      throw validationError(`Attribute ${f.label} must be a string`);
    }
  }
}

interface ImportRow {
  name: string;
  typeName?: string;
  status?: string;
  location?: string;
  serialNumber?: string;
  description?: string;
  attributes?: Record<string, unknown>;
}

export function registerCmdbRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  const readRole = async (projectId: string, userId: string) => {
    const role = await requireMembership(prisma, projectId, userId);
    requirePermission(role, "project.read");
    return role;
  };
  const writeRole = async (projectId: string, userId: string) => {
    const role = await requireMembership(prisma, projectId, userId);
    requirePermission(role, "issues.update");
    return role;
  };
  const maintainerRole = async (projectId: string, userId: string) => {
    const role = await requireMembership(prisma, projectId, userId);
    requirePermission(role, "project.update");
    return role;
  };

  const assetInclude = {
    type: { select: { id: true, name: true } },
  } as const;

  const serializeType = (t: {
    id: string; projectId: string; name: string; description: string; schema: unknown;
    createdAt: Date; updatedAt: Date; _count?: { assets: number };
  }) => ({
    id: t.id,
    projectId: t.projectId,
    name: t.name,
    description: t.description,
    schema: t.schema,
    assetCount: t._count?.assets ?? 0,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  });

  const serializeAsset = (a: {
    id: string; projectId: string; typeId: string | null; name: string; description: string;
    status: string; location: string; serialNumber: string; attributes: unknown;
    createdAt: Date; updatedAt: Date;
    type?: { id: string; name: string } | null;
  }) => ({
    id: a.id,
    projectId: a.projectId,
    typeId: a.typeId,
    type: a.type ?? null,
    name: a.name,
    description: a.description,
    status: a.status,
    location: a.location,
    serialNumber: a.serialNumber,
    attributes: a.attributes,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  });

  const assetInProject = async (projectId: string, assetId: string) => {
    const asset = await prisma.asset.findFirst({ where: { id: assetId, projectId } });
    if (!asset) throw notFound("Asset not found");
    return asset;
  };

  const resolveType = async (projectId: string, typeId: string | null | undefined) => {
    if (!typeId) return null;
    const t = await prisma.assetType.findFirst({ where: { id: typeId, projectId } });
    if (!t) throw validationError("Unknown asset type for this project");
    return t;
  };

  /* ---------- Asset types ---------- */

  app.post<{ Params: { id: string } }>("/api/v1/projects/:id/asset-types", base, async (req, reply) => {
    await maintainerRole(req.params.id, req.userId);
    const body = parseBody(assetTypeCreateSchema, req.body);
    try {
      const created = await prisma.assetType.create({
        data: { projectId: req.params.id, createdById: req.userId, ...body },
        include: { _count: { select: { assets: true } } },
      });
      return reply.status(201).send(serializeType(created));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Asset type name already exists in this project");
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>("/api/v1/projects/:id/asset-types", base, async (req, reply) => {
    await readRole(req.params.id, req.userId);
    const rows = await prisma.assetType.findMany({
      where: { projectId: req.params.id },
      orderBy: [{ createdAt: "asc" }],
      include: { _count: { select: { assets: true } } },
    });
    return reply.send({ items: rows.map(serializeType) });
  });

  app.patch<{ Params: { id: string; typeId: string } }>(
    "/api/v1/projects/:id/asset-types/:typeId",
    base,
    async (req, reply) => {
      await maintainerRole(req.params.id, req.userId);
      const body = parseBody(assetTypePatchSchema, req.body);
      const existing = await prisma.assetType.findFirst({
        where: { id: req.params.typeId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Asset type not found");
      try {
        const updated = await prisma.assetType.update({
          where: { id: existing.id },
          data: body,
          include: { _count: { select: { assets: true } } },
        });
        return reply.send(serializeType(updated));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Asset type name already exists in this project");
        throw err;
      }
    },
  );

  app.delete<{ Params: { id: string; typeId: string } }>(
    "/api/v1/projects/:id/asset-types/:typeId",
    base,
    async (req, reply) => {
      await maintainerRole(req.params.id, req.userId);
      const existing = await prisma.assetType.findFirst({
        where: { id: req.params.typeId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Asset type not found");
      await prisma.assetType.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  /* ---------- Assets ---------- */

  app.post<{ Params: { id: string } }>("/api/v1/projects/:id/assets", base, async (req, reply) => {
    await writeRole(req.params.id, req.userId);
    const body = parseBody(assetCreateSchema, req.body);
    const type = await resolveType(req.params.id, body.typeId);
    validateAttributes((type?.schema as SchemaField[]) ?? [], body.attributes ?? {});
    try {
      const created = await prisma.asset.create({
        data: { projectId: req.params.id, createdById: req.userId, ...body },
        include: assetInclude,
      });
      return reply.status(201).send(serializeAsset(created));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Asset name already exists in this project");
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>("/api/v1/projects/:id/assets", base, async (req, reply) => {
    await readRole(req.params.id, req.userId);
    const query = req.query as { typeId?: string; status?: string; q?: string };
    const rows = await prisma.asset.findMany({
      where: {
        projectId: req.params.id,
        ...(query.typeId ? { typeId: query.typeId } : {}),
        ...(query.status && (ASSET_STATUSES as readonly string[]).includes(query.status)
          ? { status: query.status }
          : {}),
        ...(query.q ? { name: { contains: query.q.replace(/[\\%_]/g, (c) => `\\${c}`), mode: "insensitive" as const } } : {}),
      },
      orderBy: [{ name: "asc" }],
      take: 200,
      include: assetInclude,
    });
    return reply.send({ items: rows.map(serializeAsset) });
  });

  app.get<{ Params: { id: string; assetId: string } }>(
    "/api/v1/projects/:id/assets/:assetId",
    base,
    async (req, reply) => {
      await readRole(req.params.id, req.userId);
      const asset = await prisma.asset.findFirst({
        where: { id: req.params.assetId, projectId: req.params.id },
        include: {
          ...assetInclude,
          dependsOn: {
            include: { toAsset: { select: { id: true, name: true, status: true, typeId: true } } },
          },
          dependedBy: {
            include: { fromAsset: { select: { id: true, name: true, status: true, typeId: true } } },
          },
          issues: {
            include: {
              issue: { select: { id: true, number: true, title: true, status: true, issueKey: true } },
            },
          },
        },
      });
      if (!asset) throw notFound("Asset not found");
      return reply.send({
        ...serializeAsset(asset),
        dependencies: asset.dependsOn.map((d) => ({ id: d.id, type: d.type, asset: d.toAsset })),
        dependents: asset.dependedBy.map((d) => ({ id: d.id, type: d.type, asset: d.fromAsset })),
        issues: asset.issues.map((l) => ({ linkId: l.id, kind: l.kind, issue: l.issue })),
      });
    },
  );

  app.patch<{ Params: { id: string; assetId: string } }>(
    "/api/v1/projects/:id/assets/:assetId",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(assetPatchSchema, req.body);
      const existing = await assetInProject(req.params.id, req.params.assetId);
      const typeId = body.typeId !== undefined ? body.typeId : existing.typeId;
      const type = await resolveType(req.params.id, typeId);
      const attributes = (body.attributes ?? existing.attributes) as Record<string, unknown>;
      validateAttributes((type?.schema as SchemaField[]) ?? [], attributes);
      try {
        const updated = await prisma.asset.update({
          where: { id: existing.id },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.typeId !== undefined ? { typeId: body.typeId } : {}),
            ...(body.description !== undefined ? { description: body.description } : {}),
            ...(body.status !== undefined ? { status: body.status } : {}),
            ...(body.location !== undefined ? { location: body.location } : {}),
            ...(body.serialNumber !== undefined ? { serialNumber: body.serialNumber } : {}),
            ...(body.attributes !== undefined ? { attributes: body.attributes } : {}),
          },
          include: assetInclude,
        });
        return reply.send(serializeAsset(updated));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Asset name already exists in this project");
        throw err;
      }
    },
  );

  app.delete<{ Params: { id: string; assetId: string } }>(
    "/api/v1/projects/:id/assets/:assetId",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const existing = await assetInProject(req.params.id, req.params.assetId);
      await prisma.asset.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  /* ---------- Dependency graph ---------- */

  app.post<{ Params: { id: string; assetId: string } }>(
    "/api/v1/projects/:id/assets/:assetId/dependencies",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(
        z.object({ toAssetId: z.string().uuid(), type: z.enum(ASSET_DEPENDENCY_TYPES).default("depends_on") }).strict(),
        req.body,
      );
      const from = await assetInProject(req.params.id, req.params.assetId);
      const to = await prisma.asset.findFirst({
        where: { id: body.toAssetId, projectId: req.params.id },
        select: { id: true },
      });
      if (!to) throw validationError("Unknown target asset for this project");
      if (to.id === from.id) throw validationError("An asset cannot depend on itself");
      // Cycle guard: reject if `to` can already reach `from` following edges.
      const edges = await prisma.assetDependency.findMany({
        where: { fromAsset: { projectId: req.params.id } },
        select: { fromAssetId: true, toAssetId: true },
      });
      const adjacency = new Map<string, string[]>();
      for (const e of edges) adjacency.set(e.fromAssetId, [...(adjacency.get(e.fromAssetId) ?? []), e.toAssetId]);
      const seen = new Set<string>();
      const stack = [to.id];
      while (stack.length) {
        const cur = stack.pop()!;
        if (cur === from.id) throw conflict("Dependency would create a cycle");
        if (seen.has(cur)) continue;
        seen.add(cur);
        stack.push(...(adjacency.get(cur) ?? []));
      }
      try {
        const created = await prisma.assetDependency.create({
          data: { fromAssetId: from.id, toAssetId: to.id, type: body.type },
        });
        return reply.status(201).send({ id: created.id, fromAssetId: created.fromAssetId, toAssetId: created.toAssetId, type: created.type });
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Dependency already exists");
        throw err;
      }
    },
  );

  app.delete<{ Params: { id: string; assetId: string; dependencyId: string } }>(
    "/api/v1/projects/:id/assets/:assetId/dependencies/:dependencyId",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const existing = await prisma.assetDependency.findFirst({
        where: { id: req.params.dependencyId, fromAssetId: req.params.assetId, fromAsset: { projectId: req.params.id } },
      });
      if (!existing) throw notFound("Dependency not found");
      await prisma.assetDependency.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  app.get<{ Params: { id: string; assetId: string } }>(
    "/api/v1/projects/:id/assets/:assetId/impact",
    base,
    async (req, reply) => {
      await readRole(req.params.id, req.userId);
      const asset = await assetInProject(req.params.id, req.params.assetId);
      const query = req.query as { depth?: string };
      const depth = query.depth === undefined ? 3 : Number(query.depth);
      if (!Number.isInteger(depth) || depth < 1 || depth > 10) {
        throw validationError("depth must be an integer 1..10");
      }
      const [assets, edges] = await Promise.all([
        prisma.asset.findMany({
          where: { projectId: req.params.id },
          select: { id: true, name: true, status: true, typeId: true },
        }),
        prisma.assetDependency.findMany({
          where: { fromAsset: { projectId: req.params.id } },
          select: { fromAssetId: true, toAssetId: true, type: true },
        }),
      ]);
      const summary = new Map(assets.map((a) => [a.id, a]));
      const walk = (start: string, forward: boolean) => {
        const adjacency = new Map<string, string[]>();
        for (const e of edges) {
          const [a, b] = forward ? [e.fromAssetId, e.toAssetId] : [e.toAssetId, e.fromAssetId];
          adjacency.set(a, [...(adjacency.get(a) ?? []), b]);
        }
        const found = new Map<string, number>();
        let frontier = [start];
        for (let d = 1; d <= depth; d++) {
          const next: string[] = [];
          for (const cur of frontier) {
            for (const nb of adjacency.get(cur) ?? []) {
              if (nb !== start && !found.has(nb)) {
                found.set(nb, d);
                next.push(nb);
              }
            }
          }
          frontier = next;
          if (frontier.length === 0) break;
        }
        return [...found.entries()].map(([assetId, dist]) => ({ asset: summary.get(assetId) ?? { id: assetId }, depth: dist }));
      };
      const impacted = walk(asset.id, false);
      const dependsOn = walk(asset.id, true);
      const affectedAssetIds = [asset.id, ...impacted.map((i) => i.asset.id)];
      const links = await prisma.assetIssue.findMany({
        where: { assetId: { in: affectedAssetIds } },
        include: { issue: { select: { id: true, number: true, title: true, status: true, issueKey: true } } },
      });
      const seenIssues = new Set<string>();
      const affectedIssues = links
        .filter((l) => (seenIssues.has(l.issueId) ? false : (seenIssues.add(l.issueId), true)))
        .map((l) => ({ assetId: l.assetId, kind: l.kind, issue: l.issue }));
      return reply.send({
        assetId: asset.id,
        depth,
        impacted,
        dependsOn,
        impactedCount: impacted.length,
        affectedIssues,
      });
    },
  );

  /* ---------- Asset ↔ issue links ---------- */

  app.post<{ Params: { id: string; assetId: string } }>(
    "/api/v1/projects/:id/assets/:assetId/issues",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(
        z.object({ issueId: z.string().uuid(), kind: z.enum(ASSET_ISSUE_KINDS).default("related") }).strict(),
        req.body,
      );
      const asset = await assetInProject(req.params.id, req.params.assetId);
      const issue = await prisma.issue.findFirst({
        where: { id: body.issueId, projectId: req.params.id },
        select: { id: true },
      });
      if (!issue) throw notFound("Issue not found");
      try {
        const created = await prisma.assetIssue.create({
          data: { assetId: asset.id, issueId: issue.id, kind: body.kind },
        });
        return reply.status(201).send({ id: created.id, assetId: created.assetId, issueId: created.issueId, kind: created.kind });
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Issue already linked to this asset");
        throw err;
      }
    },
  );

  app.delete<{ Params: { id: string; assetId: string; linkId: string } }>(
    "/api/v1/projects/:id/assets/:assetId/issues/:linkId",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const existing = await prisma.assetIssue.findFirst({
        where: { id: req.params.linkId, assetId: req.params.assetId, asset: { projectId: req.params.id } },
      });
      if (!existing) throw notFound("Asset issue link not found");
      await prisma.assetIssue.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  /* ---------- Import (CSV/JSON upsert by name) ---------- */

  const importBodySchema = z
    .object({ format: z.enum(["csv", "json"]), payload: z.string().min(1).max(MAX_IMPORT_BYTES) })
    .strict();

  const rowsFromPayload = (format: "csv" | "json", payload: string): ImportRow[] => {
    if (format === "json") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch {
        throw validationError("Malformed JSON payload");
      }
      const list = Array.isArray(parsed)
        ? parsed
        : (parsed as { assets?: unknown })?.assets;
      if (!Array.isArray(list)) throw validationError("JSON payload must be an array or {assets:[...]}");
      return list.map((raw) => {
        const r = (raw ?? {}) as Record<string, unknown>;
        const str = (v: unknown) => (typeof v === "string" ? v : undefined);
        return {
          name: str(r.name) ?? "",
          typeName: str(r.type) ?? str(r.typeName),
          status: andStatus(r.status),
          location: str(r.location),
          serialNumber: str(r.serialNumber) ?? str(r.serial_number),
          description: str(r.description),
          attributes: r.attributes && typeof r.attributes === "object" && !Array.isArray(r.attributes)
            ? (r.attributes as Record<string, unknown>)
            : undefined,
        };
      });
    }
    const rows = parseCsv(payload);
    if (rows.length === 0) throw validationError("CSV payload is empty");
    const header = rows[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
    const col = (names: string[]) => header.findIndex((h) => names.includes(h));
    const nameIdx = col(["name"]);
    if (nameIdx < 0) throw validationError("CSV must include a name column");
    const typeIdx = col(["type", "type_name", "asset_type"]);
    const statusIdx = col(["status"]);
    const locationIdx = col(["location"]);
    const serialIdx = col(["serialnumber", "serial_number", "serial"]);
    const descIdx = col(["description"]);
    const pick = (r: string[], idx: number) => (idx >= 0 && r[idx] ? r[idx]!.trim() : undefined);
    return rows.slice(1).map((r) => ({
      name: pick(r, nameIdx) ?? "",
      typeName: pick(r, typeIdx),
      status: pick(r, statusIdx),
      location: pick(r, locationIdx),
      serialNumber: pick(r, serialIdx),
      description: pick(r, descIdx),
      attributes: undefined,
    }));
  };

  function andStatus(v: unknown): string | undefined {
    return typeof v === "string" ? v : undefined;
  }

  const validateImportRows = (rows: ImportRow[]) => {
    if (rows.length > MAX_IMPORT_ROWS) throw validationError(`Import exceeds ${MAX_IMPORT_ROWS} rows`);
    const errors: Array<{ row: number; message: string }> = [];
    const seen = new Set<string>();
    rows.forEach((r, i) => {
      const row = i + 1;
      if (!r.name) errors.push({ row, message: "name is required" });
      else if (r.name.length > 200) errors.push({ row, message: "name exceeds 200 chars" });
      else if (seen.has(r.name)) errors.push({ row, message: `duplicate name in payload: ${r.name}` });
      else seen.add(r.name);
      if (r.status && !(ASSET_STATUSES as readonly string[]).includes(r.status)) {
        errors.push({ row, message: `invalid status: ${r.status}` });
      }
    });
    return errors;
  };

  const previewImport = async (projectId: string, rows: ImportRow[]) => {
    const errors = validateImportRows(rows);
    const errorRows = new Set(errors.map((e) => e.row));
    let create = 0;
    let update = 0;
    const previewRows: Array<{ row: number; name: string; action: "create" | "update" | "error" }> = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      if (errorRows.has(i + 1) || !r.name) {
        previewRows.push({ row: i + 1, name: r.name, action: "error" });
      } else {
        const existing = await prisma.asset.findUnique({
          where: { projectId_name: { projectId, name: r.name } },
          select: { id: true },
        });
        if (existing) update++;
        else create++;
        previewRows.push({ row: i + 1, name: r.name, action: existing ? "update" : "create" });
      }
    }
    return { rows: previewRows, errors, summary: { total: rows.length, create, update, errorRows: errorRows.size } };
  };

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/assets/import/preview",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(importBodySchema, req.body);
      const rows = rowsFromPayload(body.format, body.payload);
      return reply.send(await previewImport(req.params.id, rows));
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/assets/import/commit",
    base,
    async (req, reply) => {
      await writeRole(req.params.id, req.userId);
      const body = parseBody(importBodySchema, req.body);
      const rows = rowsFromPayload(body.format, body.payload);
      const errors = validateImportRows(rows);
      const errorRows = new Set(errors.map((e) => e.row));
      let created = 0;
      let updated = 0;
      let skipped = 0;
      await prisma.$transaction(async (tx) => {
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i]!;
          if (errorRows.has(i + 1) || !r.name) {
            skipped++;
            continue;
          }
          let typeId: string | null | undefined;
          if (r.typeName) {
            const existingType = await tx.assetType.findUnique({
              where: { projectId_name: { projectId: req.params.id, name: r.typeName } },
            });
            const type =
              existingType ??
              (await tx.assetType.create({
                data: { projectId: req.params.id, name: r.typeName, createdById: req.userId, schema: [] },
              }));
            typeId = type.id;
          }
          const existing = await tx.asset.findUnique({
            where: { projectId_name: { projectId: req.params.id, name: r.name } },
          });
          if (existing) {
            await tx.asset.update({
              where: { id: existing.id },
              data: {
                ...(r.typeName ? { typeId: typeId as string } : {}),
                ...(r.status ? { status: r.status } : {}),
                ...(r.location !== undefined ? { location: r.location } : {}),
                ...(r.serialNumber !== undefined ? { serialNumber: r.serialNumber } : {}),
                ...(r.description !== undefined ? { description: r.description } : {}),
                ...(r.attributes !== undefined ? { attributes: r.attributes as unknown as Prisma.InputJsonValue } : {}),
              },
            });
            updated++;
          } else {
            await tx.asset.create({
              data: {
                projectId: req.params.id,
                createdById: req.userId,
                name: r.name,
                typeId: typeId ?? null,
                status: r.status ?? "active",
                location: r.location ?? "",
                serialNumber: r.serialNumber ?? "",
                description: r.description ?? "",
                attributes: (r.attributes ?? {}) as unknown as Prisma.InputJsonValue,
              },
            });
            created++;
          }
        }
      });
      return reply.send({ created, updated, skipped, errors });
    },
  );
}
