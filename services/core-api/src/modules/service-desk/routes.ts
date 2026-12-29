import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { conflict, notFound, unauthorized, validationError } from "../../lib/errors.js";
import { enqueueSendEmail } from "../../lib/jobs.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { recordActivity } from "../../storage/activity.js";
import { enqueueWebhookDeliveries } from "../../lib/webhooks.js";
import { issueKeyFor } from "../../lib/issueKeys.js";

/**
 * Service desk (saved-for-later backlog #2): one portal per project.
 * Customers submit request types anonymously (no account); tickets are
 * ordinary project issues carrying requestType/customer/SLA fields, and
 * the per-ticket portal token (hashed at rest, emailed once) gates the
 * public thread. Agent work happens on the normal issue surfaces;
 * internal notes (Comment.internal) never reach the portal. SLA breach
 * is computed on queue reads and stamps `slaBreachedAt` once (+ webhook).
 */

const slugSchema = z
  .string()
  .min(2)
  .max(60)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug must be lowercase letters, digits, single hyphens");

const deskCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    slug: slugSchema.optional(),
    publicSignup: z.boolean().default(false),
  })
  .strict();
const deskPatchSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    publicSignup: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

const formFieldSchema = z
  .object({
    key: z.string().min(1).max(50).regex(/^[a-z][a-z0-9_]*$/),
    label: z.string().min(1).max(100),
    kind: z.enum(["text", "textarea", "number", "date", "select", "checkbox"]),
    required: z.boolean().default(false),
    options: z.array(z.string().min(1).max(100)).max(50).default([]),
  })
  .strict();
const requestTypeCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    description: z.string().max(2000).default(""),
    formFields: z.array(formFieldSchema).max(20).default([]),
    slaMinutes: z.number().int().min(1).max(100_080).nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .strict();
const requestTypePatchSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(2000).optional(),
    formFields: z.array(formFieldSchema).max(20).optional(),
    slaMinutes: z.number().int().min(1).max(100_080).nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base || "desk";
}

export function registerServiceDeskRoutes(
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

  const serializeDesk = (d: {
    id: string; projectId: string; name: string; slug: string; publicSignup: boolean;
    enabled: boolean; createdAt: Date; updatedAt: Date;
  }) => ({
    id: d.id,
    projectId: d.projectId,
    name: d.name,
    slug: d.slug,
    publicSignup: d.publicSignup,
    enabled: d.enabled,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
  });
  const serializeRequestType = (t: {
    id: string; deskId: string; projectId: string; name: string; description: string;
    formFields: unknown; slaMinutes: number | null; enabled: boolean; createdAt: Date; updatedAt: Date;
  }) => ({
    id: t.id,
    deskId: t.deskId,
    projectId: t.projectId,
    name: t.name,
    description: t.description,
    formFields: t.formFields,
    slaMinutes: t.slaMinutes,
    enabled: t.enabled,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  });

  const deskForProjectOr404 = async (projectId: string) => {
    const desk = await prisma.serviceDesk.findUnique({ where: { projectId } });
    if (!desk) throw notFound("Service desk not found");
    return desk;
  };

  /* ---------- Desk management ---------- */

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/desk",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(deskCreateSchema, req.body);
      try {
        const created = await prisma.serviceDesk.create({
          data: {
            projectId: req.params.id,
            name: body.name,
            slug: body.slug ?? slugify(body.name),
            publicSignup: body.publicSignup,
            createdById: req.userId,
          },
        });
        return reply.status(201).send(serializeDesk(created));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Project already has a desk (or slug is taken)");
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/desk",
    base,
    async (req, reply) => {
      await readRole(req);
      const desk = await prisma.serviceDesk.findUnique({ where: { projectId: req.params.id } });
      if (!desk) throw notFound("Service desk not found");
      return reply.send(serializeDesk(desk));
    },
  );

  app.patch<{ Params: { id: string } }>(
    "/api/v1/projects/:id/desk",
    base,
    async (req, reply) => {
      await writeRole(req);
      const body = parseBody(deskPatchSchema, req.body);
      const desk = await deskForProjectOr404(req.params.id);
      const updated = await prisma.serviceDesk.update({
        where: { id: desk.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.publicSignup !== undefined ? { publicSignup: body.publicSignup } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        },
      });
      return reply.send(serializeDesk(updated));
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/v1/projects/:id/desk",
    base,
    async (req, reply) => {
      await writeRole(req);
      const desk = await deskForProjectOr404(req.params.id);
      await prisma.serviceDesk.delete({ where: { id: desk.id } });
      return reply.status(204).send();
    },
  );

  /* ---------- Request types ---------- */

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/desk/request-types",
    base,
    async (req, reply) => {
      await readRole(req);
      const desk = await deskForProjectOr404(req.params.id);
      const rows = await prisma.requestType.findMany({
        where: { deskId: desk.id },
        orderBy: [{ createdAt: "asc" }],
      });
      return reply.send({ items: rows.map(serializeRequestType) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/projects/:id/desk/request-types",
    base,
    async (req, reply) => {
      await writeRole(req);
      const desk = await deskForProjectOr404(req.params.id);
      const body = parseBody(requestTypeCreateSchema, req.body);
      try {
        const created = await prisma.requestType.create({
          data: {
            deskId: desk.id,
            projectId: req.params.id,
            name: body.name,
            description: body.description,
            formFields: body.formFields,
            slaMinutes: body.slaMinutes ?? null,
            enabled: body.enabled,
          },
        });
        return reply.status(201).send(serializeRequestType(created));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Request type name already exists on this desk");
        throw err;
      }
    },
  );

  app.patch<{ Params: { id: string; typeId: string } }>(
    "/api/v1/projects/:id/desk/request-types/:typeId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const desk = await deskForProjectOr404(req.params.id);
      const body = parseBody(requestTypePatchSchema, req.body);
      const existing = await prisma.requestType.findFirst({
        where: { id: req.params.typeId, deskId: desk.id },
      });
      if (!existing) throw notFound("Request type not found");
      try {
        const updated = await prisma.requestType.update({
          where: { id: existing.id },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.description !== undefined ? { description: body.description } : {}),
            ...(body.formFields !== undefined ? { formFields: body.formFields } : {}),
            ...(body.slaMinutes !== undefined ? { slaMinutes: body.slaMinutes } : {}),
            ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          },
        });
        return reply.send(serializeRequestType(updated));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Request type name already exists on this desk");
        throw err;
      }
    },
  );

  app.delete<{ Params: { id: string; typeId: string } }>(
    "/api/v1/projects/:id/desk/request-types/:typeId",
    base,
    async (req, reply) => {
      await writeRole(req);
      const desk = await deskForProjectOr404(req.params.id);
      const existing = await prisma.requestType.findFirst({
        where: { id: req.params.typeId, deskId: desk.id },
      });
      if (!existing) throw notFound("Request type not found");
      await prisma.requestType.delete({ where: { id: existing.id } });
      return reply.status(204).send();
    },
  );

  /* ---------- Agent queue ---------- */

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/desk/tickets",
    base,
    async (req, reply) => {
      await readRole(req);
      const desk = await deskForProjectOr404(req.params.id);
      void desk;
      const query = req.query as { status?: string; requestTypeId?: string; q?: string };
      const qLike = query.q ? query.q.replace(/[\\%_]/g, (c) => `\\${c}`) : undefined;
      const rows = await prisma.issue.findMany({
        where: {
          projectId: req.params.id,
          requestTypeId: { not: null },
          ...(query.status && ["open", "in_progress", "done"].includes(query.status)
            ? { status: query.status as never }
            : {}),
          ...(query.requestTypeId ? { requestTypeId: query.requestTypeId } : {}),
          ...(qLike
            ? {
                OR: [
                  { title: { contains: qLike, mode: "insensitive" as const } },
                  { customerEmail: { contains: qLike, mode: "insensitive" as const } },
                  { issueKey: { contains: qLike, mode: "insensitive" as const } },
                ],
              }
            : {}),
        },
        orderBy: [{ slaDueAt: "asc" }, { createdAt: "desc" }],
        take: 100,
        include: {
          requestType: { select: { id: true, name: true, slaMinutes: true } },
          assignee: { select: { id: true, name: true, email: true } },
        },
      });
      const now = Date.now();
      const items = [];
      for (const issue of rows) {
        const breached =
          issue.slaDueAt !== null &&
          issue.slaDueAt.getTime() < now &&
          issue.status !== "done" &&
          issue.firstResponseAt === null;
        if (breached && issue.slaBreachedAt === null) {
          await prisma.issue.update({
            where: { id: issue.id },
            data: { slaBreachedAt: new Date(now) },
          });
          await enqueueWebhookDeliveries(prisma, req.params.id, "sla.breached", {
            event: "sla.breached",
            issue: { id: issue.id, number: issue.number, title: issue.title, status: issue.status },
          }).catch(() => undefined);
        }
        items.push({
          id: issue.id,
          number: issue.number,
          key: issue.issueKey,
          title: issue.title,
          status: issue.status,
          priority: issue.priority,
          customerName: issue.customerName,
          customerEmail: issue.customerEmail,
          requestType: issue.requestType,
          assignee: issue.assignee,
          slaDueAt: issue.slaDueAt?.toISOString() ?? null,
          slaBreached: breached || issue.slaBreachedAt !== null,
          responded: issue.firstResponseAt !== null,
          createdAt: issue.createdAt.toISOString(),
        });
      }
      return reply.send({ items });
    },
  );

  /* ---------- Public portal ---------- */

  const portalDeskOr404 = async (slug: string) => {
    const desk = await prisma.serviceDesk.findUnique({
      where: { slug },
      include: { requestTypes: { where: { enabled: true }, orderBy: [{ createdAt: "asc" }] } },
    });
    if (!desk || !desk.enabled) throw notFound("Service desk not found");
    return desk;
  };

  app.get<{ Params: { slug: string } }>(
    "/api/v1/portal/:slug",
    async (req, reply) => {
      const desk = await portalDeskOr404(req.params.slug);
      return reply.send({
        name: desk.name,
        slug: desk.slug,
        publicSignup: desk.publicSignup,
        requestTypes: desk.requestTypes.map(serializeRequestType),
      });
    },
  );

  const portalCreateSchema = z
    .object({
      requestTypeId: z.string().uuid().optional(),
      title: z.string().min(1).max(200),
      description: z.string().max(10_000).default(""),
      customerName: z.string().min(1).max(100),
      customerEmail: z.string().email().max(254),
      fields: z.record(z.string(), z.unknown()).default({}),
    })
    .strict();

  app.post<{ Params: { slug: string } }>(
    "/api/v1/portal/:slug/requests",
    async (req, reply) => {
      const desk = await portalDeskOr404(req.params.slug);
      const body = parseBody(portalCreateSchema, req.body);
      const requestType = body.requestTypeId
        ? desk.requestTypes.find((t) => t.id === body.requestTypeId) ?? null
        : (desk.requestTypes[0] ?? null);
      if (body.requestTypeId && !requestType) throw validationError("Unknown request type");
      const formFields = (requestType?.formFields as Array<Record<string, unknown>>) ?? [];
      const submittedFields = body.fields ?? {};
      for (const f of formFields) {
        if (f.required === true) {
          const v = submittedFields[String(f.key)];
          if (v === undefined || v === null || v === "") {
            throw validationError(`Missing required field: ${String(f.label ?? f.key)}`);
          }
        }
      }
      const rawToken = randomBytes(24).toString("base64url");
      const issue = await prisma.$transaction(async (tx) => {
        const updated = await tx.project.update({
          where: { id: desk.projectId },
          data: { issueCounter: { increment: 1 } },
          select: { issueCounter: true, keyPrefix: true },
        });
        const fieldLines = Object.entries(submittedFields)
          .map(([k, v]) => `${k}: ${String(v)}`)
          .join("\n");
        const created = await tx.issue.create({
          data: {
            projectId: desk.projectId,
            number: updated.issueCounter,
            issueKey: issueKeyFor(updated.keyPrefix, updated.issueCounter),
            title: body.title,
            description: [body.description, fieldLines ? `---\n${fieldLines}` : ""].filter(Boolean).join("\n"),
            requestTypeId: requestType?.id ?? null,
            customerName: body.customerName,
            customerEmail: body.customerEmail.toLowerCase(),
            slaDueAt:
              requestType?.slaMinutes != null
                ? new Date(Date.now() + requestType.slaMinutes * 60_000)
                : null,
            portalTokenHash: createHash("sha256").update(rawToken).digest("hex"),
            reporterId: null,
          },
        });
        await tx.portalMessage.create({
          data: {
            issueId: created.id,
            authorKind: "customer",
            authorName: body.customerName,
            authorEmail: body.customerEmail.toLowerCase(),
            body: body.description || body.title,
          },
        });
        await recordActivity(tx, {
          projectId: desk.projectId,
          actorId: null,
          type: "issue.created",
          subjectType: "issue",
          subjectId: created.id,
          metadata: { issueNumber: created.number, serviceDesk: true },
        });
        await enqueueWebhookDeliveries(tx, desk.projectId, "issue.created", {
          event: "issue.created",
          issue: { id: created.id, number: created.number, title: created.title, status: created.status, priority: created.priority },
        });
        return created;
      });
      const portalUrl = `/portal/${desk.slug}/tickets/${issue.number}?token=${rawToken}`;
      await prisma.$transaction(async (tx) => {
        await enqueueSendEmail(tx, {
          to: body.customerEmail.toLowerCase(),
          subject: `Your request #${issue.number} was received: ${issue.title}`,
          body: `Thanks ${body.customerName}. Track your request here: ${config.webOrigin}${portalUrl}\nKeep this link private — it is your access to the ticket.`,
          dedupeKey: `send_email:portal-confirm:${issue.id}`,
        });
      });
      return reply.status(201).send({
        number: issue.number,
        issueId: issue.id,
        portalUrl,
      });
    },
  );

  const loadPortalTicket = async (slug: string, numberRaw: string, req: { headers: Record<string, unknown> }) => {
    const desk = await portalDeskOr404(slug);
    const number = Number(numberRaw);
    if (!Number.isInteger(number) || number <= 0) throw notFound("Ticket not found");
    const issue = await prisma.issue.findFirst({
      where: { projectId: desk.projectId, number, requestTypeId: { not: null } },
    });
    const token = req.headers["x-portal-token"] as string | undefined;
    if (!issue || !issue.portalTokenHash || !token) throw notFound("Ticket not found");
    const presented = Buffer.from(createHash("sha256").update(token).digest("hex"), "hex");
    const expected = Buffer.from(issue.portalTokenHash, "hex");
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
      throw unauthorized("Invalid portal token");
    }
    return { desk, issue };
  };

  app.get<{ Params: { slug: string; number: string } }>(
    "/api/v1/portal/:slug/tickets/:number",
    async (req, reply) => {
      const { issue } = await loadPortalTicket(req.params.slug, req.params.number, req);
      const [portalMessages, comments] = await Promise.all([
        prisma.portalMessage.findMany({
          where: { issueId: issue.id },
          orderBy: [{ createdAt: "asc" }],
        }),
        prisma.comment.findMany({
          where: { issueId: issue.id, internal: false },
          orderBy: [{ createdAt: "asc" }],
          include: { author: { select: { name: true } } },
        }),
      ]);
      const messages = [
        ...portalMessages.map((m) => ({
          id: m.id,
          kind: "customer" as const,
          authorName: m.authorName,
          body: m.body,
          createdAt: m.createdAt.toISOString(),
        })),
        ...comments.map((c) => ({
          id: c.id,
          kind: "agent" as const,
          authorName: c.author.name,
          body: c.body,
          createdAt: c.createdAt.toISOString(),
        })),
      ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return reply.send({
        ticket: {
          number: issue.number,
          key: issue.issueKey,
          title: issue.title,
          status: issue.status,
          priority: issue.priority,
          customerName: issue.customerName,
          customerEmail: issue.customerEmail,
          slaDueAt: issue.slaDueAt?.toISOString() ?? null,
          createdAt: issue.createdAt.toISOString(),
        },
        messages,
      });
    },
  );

  app.post<{ Params: { slug: string; number: string } }>(
    "/api/v1/portal/:slug/tickets/:number/comments",
    async (req, reply) => {
      const body = parseBody(z.object({ body: z.string().min(1).max(5000) }).strict(), req.body);
      const { desk, issue } = await loadPortalTicket(req.params.slug, req.params.number, req);
      const message = await prisma.$transaction(async (tx) => {
        const created = await tx.portalMessage.create({
          data: {
            issueId: issue.id,
            authorKind: "customer",
            authorName: issue.customerName ?? "Customer",
            authorEmail: issue.customerEmail,
            body: body.body,
          },
        });
        // Mirror into the agent-visible issue thread, attributed to the desk creator.
        await tx.comment.create({
          data: {
            issueId: issue.id,
            authorId: desk.createdById,
            body: `[Customer] ${body.body}`,
          },
        });
        return created;
      });
      return reply.status(201).send({
        id: message.id,
        kind: "customer",
        authorName: message.authorName,
        body: message.body,
        createdAt: message.createdAt.toISOString(),
      });
    },
  );
}
