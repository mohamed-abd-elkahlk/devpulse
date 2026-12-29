import { issueKeyFor } from "../../lib/issueKeys.js";
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { z } from "zod";
import type { Config } from "../../config.js";
import { makeEvent, publishBestEffort, type EventPublisher } from "../../events/publisher.js";
import { ApiError, unauthorized } from "../../lib/errors.js";
import { dedupeNotifyTeam, enqueueNotifyTeam } from "../../lib/jobs.js";
import { parseBody } from "../../lib/validate.js";
import { recordActivity } from "../../storage/activity.js";
import { clearPresence, touchPresence } from "../../storage/presence.js";
import { recordNotifications } from "../../storage/notifications.js";

export function tokenMatches(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const syncSchema = z
  .object({
    repoFullName: z.string().min(1).max(200),
    externalSource: z.enum(["github", "forgejo"]).default("github"),
    externalId: z.string().min(1).max(200),
    githubNumber: z.number().int().positive(),
    title: z.string().min(1).max(200),
    body: z.string().max(50_000).default(""),
    state: z.enum(["open", "closed"]),
    action: z.string().min(1).max(50),
    externalUrl: z.string().url().max(2_000),
    senderLogin: z.string().max(100).optional(),
    assigneeLogin: z.string().max(100).nullable().optional(),
    occurredAt: z.string().datetime(),
  })
  .strict();

export function registerInternalRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config; publisher: EventPublisher },
): void {
  const { prisma, config, publisher } = deps;

  const requireToken = (expected: string) => async (req: FastifyRequest): Promise<void> => {
    if (!tokenMatches(req.headers["x-internal-token"] as string | undefined, expected)) {
      throw unauthorized("Invalid internal token");
    }
  };

  app.get(
    "/internal/v1/projects/:projectId/members/:userId",
    { preHandler: requireToken(config.wsInternalToken) },
    async (req, reply) => {
      const { projectId, userId } = req.params as { projectId: string; userId: string };
      const member = await prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId, userId } },
      });
      if (!member) {
        throw new ApiError("NOT_FOUND", "Not found");
      }
      return reply.send({ role: member.role });
    },
  );

  // ws-service presence reports (WS_INTERNAL_TOKEN): connect touches
  // lastSeenAt; last-connection close clears it so REST reads offline now
  // instead of after the 90s freshness window decays.
  app.post(
    "/internal/v1/presence",
    { preHandler: requireToken(config.wsInternalToken) },
    async (req, reply) => {
      const body = parseBody(
        z.object({ userId: z.string().uuid(), online: z.boolean() }).strict(),
        req.body,
      );
      const user = await prisma.user.findUnique({
        where: { id: body.userId },
        select: { id: true },
      });
      if (!user) throw new ApiError("NOT_FOUND", "Not found");
      if (body.online) {
        const lastSeenAt = await touchPresence(prisma, body.userId);
        return reply.send({ userId: body.userId, online: true, lastSeenAt: lastSeenAt.toISOString() });
      }
      await clearPresence(prisma, body.userId);
      return reply.send({ userId: body.userId, online: false, lastSeenAt: null });
    },
  );

  app.post(
    "/internal/v1/github/issues-sync",
    { preHandler: requireToken(config.webhookInternalToken) },
    async (req, reply) => {
      const body = parseBody(syncSchema, req.body);
      const externalSource = body.externalSource ?? "github";
      const sourceLabel = externalSource === "forgejo" ? "Forgejo" : "GitHub";
      const project = await prisma.project.findUnique({
        where:
          externalSource === "forgejo"
            ? { forgeRepoFullName: body.repoFullName }
            : { githubRepoFullName: body.repoFullName },
      });
      if (!project) {
        throw new ApiError("NOT_FOUND", "No DevPulse project is linked to this repository", {
          reason: "unlinked",
        });
      }
      const status = body.state === "closed" ? "done" : "open";

      const { issue, created, changes } = await prisma.$transaction(async (tx) => {
        const existing = await tx.issue.findUnique({
          where: {
            projectId_externalSource_externalId: {
              projectId: project.id,
              externalSource,
              externalId: body.externalId,
            },
          },
        });

        if (!existing) {
          const updated = await tx.project.update({
            where: { id: project.id },
            data: { issueCounter: { increment: 1 } },
            select: { issueCounter: true, keyPrefix: true },
          });
          const createdIssue = await tx.issue.create({
            data: {
              projectId: project.id,
              number: updated.issueCounter,
              issueKey: issueKeyFor(updated.keyPrefix, updated.issueCounter),
              title: body.title,
              description: body.body,
              status,
              reporterId: null,
              externalSource,
              externalId: body.externalId,
              externalNumber: body.githubNumber,
              externalUrl: body.externalUrl,
            },
          });
          const members = await tx.projectMember.findMany({
            where: { projectId: project.id },
            include: { user: { select: { id: true, email: true } } },
          });
          await enqueueNotifyTeam(tx, {
            projectId: project.id,
            issueId: createdIssue.id,
            externalId: body.externalId,
            message: `${sourceLabel} issue #${body.githubNumber} ${body.action}: ${body.title}`,
            recipients: members.map((m) => ({ userId: m.user.id, email: m.user.email })),
            dedupeKey: dedupeNotifyTeam(body.externalId, body.action, body.occurredAt),
          });
          await recordActivity(tx, {
            projectId: project.id,
            actorId: null,
            type: "issue.created",
            subjectType: "issue",
            subjectId: createdIssue.id,
            metadata: {
              issueNumber: createdIssue.number,
              externalSource: "github",
              externalNumber: body.githubNumber,
            },
          });
          return { issue: createdIssue, created: true, changes: {} as Record<string, [unknown, unknown]> };
        }

        const changes: Record<string, [unknown, unknown]> = {};
        if (existing.title !== body.title) changes.title = [existing.title, body.title];
        if (existing.status !== status) changes.status = [existing.status, status];
        const changed = Object.keys(changes).length > 0 || existing.description !== body.body;
        const updatedIssue = await tx.issue.update({
          where: { id: existing.id },
          data: { title: body.title, description: body.body, status },
        });
        if (changed) {
          const members = await tx.projectMember.findMany({
            where: { projectId: project.id },
            include: { user: { select: { id: true, email: true } } },
          });
          await enqueueNotifyTeam(tx, {
            projectId: project.id,
            issueId: updatedIssue.id,
            externalId: body.externalId,
            message: `${sourceLabel} issue #${body.githubNumber} ${body.action}: ${body.title}`,
            recipients: members.map((m) => ({ userId: m.user.id, email: m.user.email })),
            dedupeKey: dedupeNotifyTeam(body.externalId, body.action, body.occurredAt),
          });
          const watcherRows = await tx.issueWatcher.findMany({
            where: { issueId: updatedIssue.id },
            select: { userId: true },
          });
          await recordNotifications(
            tx,
            watcherRows.map((w) => ({
              userId: w.userId,
              type: "updated",
              projectId: project.id,
              issueId: updatedIssue.id,
              actorId: null,
              issueNumber: updatedIssue.number,
              message: `GitHub updated issue #${body.githubNumber}`,
            })),
          );
          await recordActivity(tx, {
            projectId: project.id,
            actorId: null,
            type: "issue.updated",
            subjectType: "issue",
            subjectId: updatedIssue.id,
            metadata: {
              issueNumber: updatedIssue.number,
              changedFields: [
                ...Object.keys(changes),
                ...(existing.description !== body.body ? ["description"] : []),
              ],
              externalSource: "github",
              externalNumber: body.githubNumber,
            },
          });
        }
        return { issue: updatedIssue, created: false, changes };
      });

      await publishBestEffort(
        publisher,
        makeEvent(created ? "issue.created" : "issue.updated", issue.projectId, null, {
          issueId: issue.id,
          ...(created ? {} : { changes }),
        }),
      );
      return reply.status(created ? 201 : 200).send({ issueId: issue.id, created });
    },
  );

  // PR ↔ issue linking (Step 7h): webhook-api forwards pull_request events
  // here. References are `#N` project-local issue numbers found in the PR
  // title/body; closing keywords (fixes/closes/resolves #N) plus a merged
  // state move the referenced issue to done.
  app.post(
    "/internal/v1/github/pull-requests-sync",
    { preHandler: requireToken(config.webhookInternalToken) },
    async (req, reply) => {
      const body = parseBody(
        z
          .object({
            repoFullName: z.string().min(1).max(200),
            source: z.enum(["github", "forgejo"]).default("github"),
            prNumber: z.number().int().positive(),
            title: z.string().min(1).max(500),
            body: z.string().max(50_000).default(""),
            url: z.string().url().max(2000),
            state: z.enum(["open", "closed", "merged"]),
            action: z.string().min(1).max(50),
            occurredAt: z.string().datetime(),
          })
          .strict(),
        req.body,
      );
      const project = await prisma.project.findUnique({
        where:
          body.source === "forgejo"
            ? { forgeRepoFullName: body.repoFullName }
            : { githubRepoFullName: body.repoFullName },
      });
      if (!project) {
        throw new ApiError("NOT_FOUND", "No DevPulse project is linked to this repository", {
          reason: "unlinked",
        });
      }
      const text = `${body.title}\n${body.body}`;
      const allRefs = new Set([...text.matchAll(/#(\d+)/g)].map((m) => Number(m[1])));
      const closingRefs = new Set(
        [...text.matchAll(/\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+#(\d+)/gi)].map((m) =>
          Number(m[1]),
        ),
      );

      const closedNumbers: number[] = [];
      await prisma.$transaction(async (tx) => {
        for (const number of allRefs) {
          const issue = await tx.issue.findFirst({
            where: { projectId: project.id, number },
            select: { id: true, status: true },
          });
          if (!issue) continue;
          await tx.pullRequestLink.upsert({
            where: {
              projectId_prNumber_issueId: {
                projectId: project.id,
                prNumber: body.prNumber,
                issueId: issue.id,
              },
            },
            update: { prTitle: body.title, prUrl: body.url, state: body.state },
            create: {
              projectId: project.id,
              issueId: issue.id,
              prNumber: body.prNumber,
              prTitle: body.title,
              prUrl: body.url,
              state: body.state,
            },
          });
          if (body.state === "merged" && closingRefs.has(number) && issue.status !== "done") {
            await tx.issue.update({ where: { id: issue.id }, data: { status: "done" } });
            await recordActivity(tx, {
              projectId: project.id,
              actorId: null,
              type: "issue.updated",
              subjectType: "issue",
              subjectId: issue.id,
              metadata: {
                issueNumber: number,
                changedFields: ["status"],
                pullRequest: body.prNumber,
              },
            });
            closedNumbers.push(number);
          }
        }
      });
      for (const number of closedNumbers) {
        const issue = await prisma.issue.findFirst({
          where: { projectId: project.id, number },
          select: { id: true },
        });
        if (issue) {
          await publishBestEffort(
            publisher,
            makeEvent("issue.updated", project.id, null, {
              issueId: issue.id,
              changes: { status: ["open", "done"] },
            }),
          );
        }
      }
      return reply.send({ linked: allRefs.size, closed: closedNumbers });
    },
  );
}
