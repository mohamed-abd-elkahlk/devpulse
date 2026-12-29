import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Issue, PrismaClient } from "../../generated/prisma/client.js";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { ApiError, forbidden, notFound, validationError } from "../../lib/errors.js";
import { createLogger } from "../../lib/logger.js";
import { serializeAttachment } from "../../lib/serialize.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";
import { recordActivity } from "../../storage/activity.js";
import type { ObjectStorage } from "../../storage/objectStorage.js";

/**
 * Issue attachments (ROADMAP Step 6): metadata in Postgres, bytes in the
 * private object-storage bucket (MinIO dev / S3 prod). Bytes are only ever
 * streamed through core-api after membership + permission checks — no public
 * bucket, no presigned URLs in v1. Non-members always 404 (CONTRACTS §1).
 */
const ALLOWED_CONTENT_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "application/json",
  "application/zip",
]);

const TEXT_CONTENT_TYPES = new Set(["text/plain", "text/markdown", "application/json"]);

/** Sniff the real type from magic bytes (declared MIME is attacker-controlled).
 *  Text family = no NUL in the first 8 KiB (heuristic; downloads are always
 *  `attachment` + `nosniff`, so this is defense-in-depth, not the only barrier). */
export function sniffContentType(body: Buffer): string | null {
  const starts = (bytes: number[]) => bytes.every((b, i) => body[i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  const head6 = body.subarray(0, 6).toString("ascii");
  if (head6 === "GIF87a" || head6 === "GIF89a") return "image/gif";
  if (
    body.length >= 12 &&
    body.subarray(0, 4).toString("ascii") === "RIFF" &&
    body.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (body.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
  if (starts([0x50, 0x4b, 0x03, 0x04]) || starts([0x50, 0x4b, 0x05, 0x06])) return "application/zip";
  if (!body.subarray(0, Math.min(body.length, 8192)).includes(0)) return "text/plain";
  return null;
}

function contentMatchesDeclared(body: Buffer, declared: string): boolean {
  const detected = sniffContentType(body);
  if (!detected) return false;
  if (TEXT_CONTENT_TYPES.has(declared)) return detected === "text/plain";
  return detected === declared;
}

/** Display-only filename: basename, no controls/path separators, capped. */
function sanitizeFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const cleaned = [...base]
    .filter((ch) => {
      const c = ch.codePointAt(0) ?? 0;
      return c >= 0x20 && c !== 0x7f;
    })
    .join("")
    .trim()
    .slice(0, 200);
  return cleaned || "attachment";
}

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e"]/g, "_") || "attachment";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export interface AttachmentDeps {
  prisma: PrismaClient;
  config: Config;
  storage?: ObjectStorage;
}

export function registerAttachmentRoutes(app: FastifyInstance, deps: AttachmentDeps): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };
  const logger = createLogger({ service: "core-api", level: config.logLevel });

  const requireStorage = (): ObjectStorage => {
    if (!deps.storage) {
      throw new ApiError("INTERNAL", "Attachment storage is not configured");
    }
    return deps.storage;
  };

  const getIssueInProject = async (projectId: string, issueId: string): Promise<Issue> => {
    const issue = await prisma.issue.findUnique({ where: { id: issueId } });
    if (!issue || issue.projectId !== projectId) throw notFound("Issue not found");
    return issue;
  };

  app.post<{ Params: { id: string; issueId: string } }>(
    "/api/v1/projects/:id/issues/:issueId/attachments",
    base,
    async (req, reply) => {
      const issue = await getIssueInProject(req.params.id, req.params.issueId);
      const role = await requireMembership(prisma, req.params.id, req.userId);
      // Upload needs comments.create: commenters can attach screenshots,
      // viewers (read-only) cannot.
      requirePermission(role, "comments.create");
      const storage = requireStorage();

      let part;
      try {
        part = await req.file();
      } catch {
        throw validationError("file field is required");
      }
      if (!part) throw validationError("file field is required");
      if (!ALLOWED_CONTENT_TYPES.has(part.mimetype)) {
        throw validationError("Unsupported attachment type");
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of part.file) {
        total += chunk.length;
        if (total > config.maxAttachmentBytes) {
          throw validationError("Attachment exceeds maximum size");
        }
        chunks.push(Buffer.from(chunk));
      }
      if (part.file.truncated) throw validationError("Attachment exceeds maximum size");
      const body = Buffer.concat(chunks);
      if (body.length === 0) throw validationError("Attachment is empty");
      if (!contentMatchesDeclared(body, part.mimetype)) {
        throw validationError("Attachment content does not match its declared type");
      }

      const attachmentId = randomUUID();
      const objectKey = `projects/${req.params.id}/issues/${issue.id}/${attachmentId}`;
      const filename = sanitizeFilename(part.filename);
      const sha256 = createHash("sha256").update(body).digest("hex");

      // Object first, metadata second; a DB failure deletes the object again
      // so a failed upload never leaves metadata pointing at missing bytes
      // (the reverse order would leave orphan metadata, which is worse).
      await storage.put(objectKey, body, part.mimetype);
      try {
        const attachment = await prisma.$transaction(async (tx) => {
          const created = await tx.attachment.create({
            data: {
              id: attachmentId,
              projectId: req.params.id,
              issueId: issue.id,
              uploadedById: req.userId,
              bucket: storage.bucket,
              objectKey,
              filename,
              contentType: part.mimetype,
              sizeBytes: body.length,
              sha256,
            },
          });
          await recordActivity(tx, {
            projectId: req.params.id,
            actorId: req.userId,
            type: "attachment.added",
            subjectType: "attachment",
            subjectId: created.id,
            metadata: {
              attachmentId: created.id,
              issueId: issue.id,
              issueNumber: issue.number,
              sizeBytes: body.length,
              contentType: part.mimetype,
            },
          });
          return created;
        });
        return reply.status(201).send(serializeAttachment(attachment));
      } catch (err) {
        await storage.delete(objectKey).catch(() => undefined);
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string; issueId: string } }>(
    "/api/v1/projects/:id/issues/:issueId/attachments",
    base,
    async (req, reply) => {
      const issue = await getIssueInProject(req.params.id, req.params.issueId);
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "issues.read");
      const attachments = await prisma.attachment.findMany({
        where: { issueId: issue.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      return reply.send({ items: attachments.map(serializeAttachment) });
    },
  );

  app.get<{ Params: { attachmentId: string } }>(
    "/api/v1/attachments/:attachmentId/download",
    base,
    async (req, reply) => {
      const attachment = await prisma.attachment.findUnique({
        where: { id: req.params.attachmentId },
      });
      if (!attachment) throw notFound("Attachment not found");
      const role = await requireMembership(prisma, attachment.projectId, req.userId);
      requirePermission(role, "issues.read");
      const storage = requireStorage();
      let bytes: Buffer;
      try {
        bytes = await storage.get(attachment.objectKey);
      } catch {
        throw new ApiError("INTERNAL", "Attachment content unavailable");
      }
      return reply
        .header("content-type", attachment.contentType)
        .header("content-disposition", contentDisposition(attachment.filename))
        .header("x-content-type-options", "nosniff")
        .header("content-length", String(bytes.length))
        .send(bytes);
    },
  );

  app.delete<{ Params: { attachmentId: string } }>(
    "/api/v1/attachments/:attachmentId",
    base,
    async (req, reply) => {
      const attachment = await prisma.attachment.findUnique({
        where: { id: req.params.attachmentId },
      });
      if (!attachment) throw notFound("Attachment not found");
      const role = await requireMembership(prisma, attachment.projectId, req.userId);
      const allowed =
        attachment.uploadedById === req.userId || role === "owner" || role === "maintainer";
      if (!allowed) {
        throw forbidden("Only the uploader, a maintainer, or the project owner can delete this attachment");
      }
      const issue = await prisma.issue.findUnique({
        where: { id: attachment.issueId },
        select: { number: true },
      });
      await prisma.$transaction(async (tx) => {
        await tx.attachment.delete({ where: { id: attachment.id } });
        await recordActivity(tx, {
          projectId: attachment.projectId,
          actorId: req.userId,
          type: "attachment.removed",
          subjectType: "attachment",
          subjectId: attachment.id,
          metadata: {
            attachmentId: attachment.id,
            issueId: attachment.issueId,
            issueNumber: issue?.number ?? null,
            sizeBytes: attachment.sizeBytes,
            contentType: attachment.contentType,
          },
        });
      });
      // Metadata is gone; remove the bytes best-effort (a private orphan is
      // harmless; a dangling row would break downloads).
      if (deps.storage) {
        await deps.storage.delete(attachment.objectKey).catch(() => {
          logger.error("attachment_object_delete_failed", { attachmentId: attachment.id });
        });
      }
      return reply.status(204).send();
    },
  );
}
