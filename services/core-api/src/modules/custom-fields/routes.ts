import type { FastifyInstance } from "fastify";
import type { CustomField, PrismaClient, ProjectIssueType } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import { CUSTOM_FIELD_TYPES } from "@devpulse/shared-types";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { conflict, notFound, validationError } from "../../lib/errors.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

/**
 * Issue types + custom field definitions (Step 7d), nested under projects.
 * Reads: any effective member. Writes: `project.update` (owner/maintainer).
 * Field values live on Issue.customValues and are validated in the issues
 * module on every write; deleting a field scrubs its key from all issues
 * in the project within the same transaction.
 */

const typeCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    icon: z.string().max(50).default(""),
  })
  .strict();
const typePatchSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    icon: z.string().max(50).optional(),
  })
  .strict();
const optionsSchema = z.array(z.string().min(1).max(100)).max(50).default([]);
const fieldCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    type: z.enum(CUSTOM_FIELD_TYPES),
    options: optionsSchema,
    required: z.boolean().default(false),
    issueTypeId: z.string().uuid().nullable().optional(),
  })
  .strict();
const fieldPatchSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    type: z.enum(CUSTOM_FIELD_TYPES).optional(),
    options: z.array(z.string().min(1).max(100)).max(50).optional(),
    required: z.boolean().optional(),
    issueTypeId: z.string().uuid().nullable().optional(),
  })
  .strict();

const serializeType = (t: ProjectIssueType) => ({
  id: t.id,
  projectId: t.projectId,
  name: t.name,
  icon: t.icon,
  createdAt: t.createdAt.toISOString(),
  updatedAt: t.updatedAt.toISOString(),
});

const serializeField = (f: CustomField) => ({
  id: f.id,
  projectId: f.projectId,
  issueTypeId: f.issueTypeId,
  name: f.name,
  type: f.type,
  options: f.options,
  required: f.required,
  createdAt: f.createdAt.toISOString(),
  updatedAt: f.updatedAt.toISOString(),
});

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

function assertOptionsRule(type: string, options: string[]): void {
  if (type === "select" || type === "multi_select") {
    if (options.length === 0) {
      throw validationError(`${type} fields require at least one option`);
    }
  } else if (options.length > 0) {
    throw validationError(`options are only allowed for select/multi_select fields`);
  }
  if (new Set(options).size !== options.length) {
    throw validationError("options must be unique");
  }
}

export function registerCustomFieldRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  const readRole = async (req: { params: { id: string }; userId: string }) => {
    const role = await requireMembership(prisma, req.params.id, req.userId);
    requirePermission(role, "project.read");
    return role;
  };
  const writeRole = async (req: { params: { id: string }; userId: string }) => {
    const role = await requireMembership(prisma, req.params.id, req.userId);
    requirePermission(role, "project.update");
    return role;
  };

  const assertTypeBelongs = async (projectId: string, issueTypeId: string | null | undefined) => {
    if (!issueTypeId) return;
    const t = await prisma.projectIssueType.findUnique({ where: { id: issueTypeId } });
    if (!t || t.projectId !== projectId) {
      throw validationError("issueTypeId must belong to this project");
    }
  };

  /* ---------- Issue types ---------- */

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/issue-types",
    base,
    async (req, reply) => {
      await readRole(req);
      const types = await prisma.projectIssueType.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ createdAt: "asc" }, { name: "asc" }],
      });
      return reply.send({ items: types.map(serializeType) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/issue-types",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(typeCreateSchema, req.body);
      try {
        const created = await prisma.projectIssueType.create({
          data: { projectId: req.params.id, name: body.name, icon: body.icon },
        });
        return reply.status(201).send(serializeType(created));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Issue type name already exists in this project");
        throw err;
      }
    },
  );

  app.patch<{ Params: { id: string; typeId: string } }>(
    "/api/v1/projects/:id/issue-types/:typeId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(typePatchSchema, req.body);
      const existing = await prisma.projectIssueType.findFirst({
        where: { id: req.params.typeId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Issue type not found");
      try {
        const updated = await prisma.projectIssueType.update({
          where: { id: existing.id },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.icon !== undefined ? { icon: body.icon } : {}),
          },
        });
        return reply.send(serializeType(updated));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Issue type name already exists in this project");
        throw err;
      }
    },
  );

  app.delete<{ Params: { id: string; typeId: string } }>(
    "/api/v1/projects/:id/issue-types/:typeId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await prisma.projectIssueType.findFirst({
        where: { id: req.params.typeId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Issue type not found");
      // Issues referencing the type become untyped (FK SetNull); fields
      // scoped to the type cascade away with it.
      await prisma.projectIssueType.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  /* ---------- Custom fields ---------- */

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/custom-fields",
    base,
    async (req, reply) => {
      await readRole(req);
      const fields = await prisma.customField.findMany({
        where: { projectId: req.params.id },
        orderBy: [{ createdAt: "asc" }, { name: "asc" }],
      });
      return reply.send({ items: fields.map(serializeField) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/custom-fields",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(fieldCreateSchema, req.body);
      assertOptionsRule(body.type, body.options ?? []);
      await assertTypeBelongs(req.params.id, body.issueTypeId ?? null);
      try {
        const created = await prisma.customField.create({
          data: {
            projectId: req.params.id,
            issueTypeId: body.issueTypeId ?? null,
            name: body.name,
            type: body.type,
            options: body.options ?? [],
            required: body.required,
          },
        });
        return reply.status(201).send(serializeField(created));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Custom field name already exists in this project");
        throw err;
      }
    },
  );

  app.patch<{ Params: { id: string; fieldId: string } }>(
    "/api/v1/projects/:id/custom-fields/:fieldId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(fieldPatchSchema, req.body);
      const existing = await prisma.customField.findFirst({
        where: { id: req.params.fieldId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Custom field not found");
      const nextType = body.type ?? existing.type;
      const nextOptions: string[] = body.options ?? ((existing.options as string[] | undefined) ?? []);
      assertOptionsRule(nextType, nextOptions);
      if (body.issueTypeId !== undefined) {
        await assertTypeBelongs(req.params.id, body.issueTypeId);
      }
      try {
        const updated = await prisma.customField.update({
          where: { id: existing.id },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.type !== undefined ? { type: body.type } : {}),
            ...(body.options !== undefined ? { options: body.options } : {}),
            ...(body.required !== undefined ? { required: body.required } : {}),
            ...(body.issueTypeId !== undefined ? { issueTypeId: body.issueTypeId } : {}),
          },
        });
        return reply.send(serializeField(updated));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Custom field name already exists in this project");
        throw err;
      }
    },
  );

  app.delete<{ Params: { id: string; fieldId: string } }>(
    "/api/v1/projects/:id/custom-fields/:fieldId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const existing = await prisma.customField.findFirst({
        where: { id: req.params.fieldId, projectId: req.params.id },
      });
      if (!existing) throw notFound("Custom field not found");
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "issues" SET "custom_values" = "custom_values" - ${existing.id}::text WHERE "project_id" = ${req.params.id}::uuid`;
        await tx.customField.delete({ where: { id: existing.id } });
      });
      return reply.status(204).send();
    },
  );
}
