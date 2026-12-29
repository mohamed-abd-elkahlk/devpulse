import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import type { Config } from "../../config.js";
import { requireMembership, requirePermission } from "../../lib/authz.js";
import { validationError } from "../../lib/errors.js";
import { cacheKey, type RedisCache } from "../../lib/cache.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

/**
 * Project reports overview (Step 7f): one aggregated, member-readable
 * snapshot computed from current issue rows + the activity log.
 *
 * Snapshot honesty: there is no status-history table, so time-based series
 * (velocity, cycle time, cumulative flow, burndown) use `updatedAt` as the
 * done-date proxy for done issues — the same approximation as the cycle
 * burndown (§7c). Churn = issues with the most `issue.updated` activity in
 * the last 14 days. All windows/scopes are documented in CONTRACTS §1.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type StatusKey = "open" | "in_progress" | "done";

function emptyByStatus(): Record<StatusKey, number> {
  return { open: 0, in_progress: 0, done: 0 };
}

export function registerReportRoutes(
  app: FastifyInstance,
  deps: { prisma: PrismaClient; config: Config; cache?: RedisCache },
): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const base = { preHandler: authenticate };

  // Similar issues (Step 7k): token-overlap scoring over title (×2) +
  // description (×1). No embeddings/model required; deterministic and
  // explainable. Used by the create form's "similar issues" hint.
  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/issues/similar",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "issues.read");
      const query = req.query as { q?: string; excludeId?: string };
      const stopwords = new Set(["the", "and", "for", "with", "this", "that", "from", "when", "issue"]);
      const tokens = [
        ...new Set(
          String(query.q ?? "")
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter((t) => t.length >= 3 && !stopwords.has(t)),
        ),
      ].slice(0, 8);
      if (tokens.length === 0) return reply.send({ items: [] });
      const candidates = await prisma.issue.findMany({
        where: {
          projectId: req.params.id,
          ...(query.excludeId && UUID_RE.test(query.excludeId) ? { id: { not: query.excludeId } } : {}),
          OR: tokens.flatMap((t) => [
            { title: { contains: t, mode: "insensitive" as const } },
            { description: { contains: t, mode: "insensitive" as const } },
          ]),
        },
        select: { id: true, number: true, title: true, description: true, status: true, priority: true, createdAt: true },
        take: 100,
        orderBy: [{ createdAt: "desc" }],
      });
      const scored = candidates
        .map((issue) => {
          const title = issue.title.toLowerCase();
          const description = issue.description.toLowerCase();
          let score = 0;
          for (const token of tokens) {
            if (title.includes(token)) score += 2;
            if (description.includes(token)) score += 1;
          }
          return { id: issue.id, number: issue.number, title: issue.title, status: issue.status, priority: issue.priority, score, createdAt: issue.createdAt };
        })
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score || b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, 10)
        .map((s) => {
          const { createdAt: _createdAt, ...rest } = s;
          void _createdAt;
          return rest;
        });
      return reply.send({ items: scored });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/projects/:id/reports/overview",
    base,
    async (req, reply) => {
      const role = await requireMembership(prisma, req.params.id, req.userId);
      requirePermission(role, "project.read");
      const query = req.query as { cycleId?: string; milestoneId?: string; days?: string };
      const days = query.days !== undefined ? Number.parseInt(query.days, 10) : 30;
      if (!Number.isInteger(days) || days < 1 || days > 90) {
        throw validationError("days must be an integer between 1 and 90");
      }
      if (query.cycleId !== undefined && !UUID_RE.test(query.cycleId)) {
        throw validationError("Invalid cycleId");
      }
      if (query.milestoneId !== undefined && !UUID_RE.test(query.milestoneId)) {
        throw validationError("Invalid milestoneId");
      }
      if (query.cycleId) {
        const cycle = await prisma.cycle.findUnique({ where: { id: query.cycleId } });
        if (!cycle || cycle.projectId !== req.params.id) {
          throw validationError("cycleId must belong to this project");
        }
      }
      if (query.milestoneId) {
        const milestone = await prisma.milestone.findUnique({ where: { id: query.milestoneId } });
        if (!milestone || milestone.projectId !== req.params.id) {
          throw validationError("milestoneId must belong to this project");
        }
      }

      const key = cacheKey(
        "reports",
        req.params.id,
        query.cycleId ?? "-",
        query.milestoneId ?? "-",
        days,
      );
      const cached = await deps.cache?.get<Record<string, unknown>>(key);
      if (cached) return reply.send(cached);

      const now = Date.now();
      const windowStart = now - days * DAY_MS;
      const scopeWhere = {
        projectId: req.params.id,
        ...(query.cycleId ? { cycleId: query.cycleId } : {}),
        ...(query.milestoneId ? { milestoneId: query.milestoneId } : {}),
      };
      const issues = await prisma.issue.findMany({
        where: scopeWhere,
        select: {
          id: true, number: true, title: true, status: true, priority: true,
          assigneeId: true, issueTypeId: true, estimate: true, parentId: true,
          createdAt: true, updatedAt: true,
        },
      });
      const byStatus = emptyByStatus();
      const estimateByStatus: Record<StatusKey, number> = { open: 0, in_progress: 0, done: 0 };
      const byPriority = new Map<string, Record<StatusKey, number>>();
      const byType = new Map<string | null, Record<StatusKey, number>>();
      const byAssignee = new Map<string | null, Record<StatusKey, number>>();
      const bump = (map: Map<string | null, Record<StatusKey, number>>, key: string | null, status: StatusKey) => {
        const row = map.get(key) ?? emptyByStatus();
        row[status]++;
        map.set(key, row);
      };
      let doneCount = 0;
      let cycleTimeSumDays = 0;
      const currentStatusAgeSum: Record<StatusKey, number> = { open: 0, in_progress: 0, done: 0 };
      const currentStatusAgeCount: Record<StatusKey, number> = { open: 0, in_progress: 0, done: 0 };
      const velocity = { last7Days: 0, last14Days: 0, inWindow: 0 };
      for (const issue of issues) {
        const status = issue.status as StatusKey;
        byStatus[status]++;
        estimateByStatus[status] += issue.estimate ?? 0;
        if (!byPriority.has(issue.priority)) byPriority.set(issue.priority, emptyByStatus());
        byPriority.get(issue.priority)![status]++;
        bump(byType, issue.issueTypeId, status);
        bump(byAssignee, issue.assigneeId, status);
        const ageSinceUpdate = (now - Math.max(issue.createdAt.getTime(), issue.updatedAt.getTime())) / DAY_MS;
        currentStatusAgeSum[status] += ageSinceUpdate;
        currentStatusAgeCount[status]++;
        if (status === "done") {
          doneCount++;
          cycleTimeSumDays += (issue.updatedAt.getTime() - issue.createdAt.getTime()) / DAY_MS;
          if (issue.updatedAt.getTime() >= now - 7 * DAY_MS) velocity.last7Days++;
          if (issue.updatedAt.getTime() >= now - 14 * DAY_MS) velocity.last14Days++;
          if (issue.updatedAt.getTime() >= windowStart) velocity.inWindow++;
        }
      }
      const total = issues.length;
      const avg = (sum: number, count: number) => (count === 0 ? null : Math.round((sum / count) * 10) / 10);

      // Label pivot (issues may carry several labels; counts overlap).
      const issueIds = issues.map((i) => i.id);
      const byLabel = new Map<string, Record<StatusKey, number>>();
      if (issueIds.length > 0) {
        const links = await prisma.issueLabel.findMany({
          where: { issueId: { in: issueIds } },
          select: { labelId: true, issue: { select: { status: true } } },
        });
        for (const link of links) {
          bump(byLabel, link.labelId, link.issue.status as StatusKey);
        }
      }

      // Blockers: not-done issues targeted by a blocks link from a not-done issue.
      const blockEdges = issueIds.length
        ? await prisma.issueLink.findMany({
            where: { type: "blocks", issueId: { in: issueIds } },
            select: {
              issueId: true,
              linkedIssueId: true,
              issue: { select: { status: true } },
              linkedIssue: { select: { id: true, number: true, title: true, status: true } },
            },
          })
        : [];
      const blockedMap = new Map<string, { id: string; number: number; title: string; status: string }>();
      for (const edge of blockEdges) {
        if (edge.issue.status !== "done" && edge.linkedIssue.status !== "done") {
          blockedMap.set(edge.linkedIssue.id, edge.linkedIssue);
        }
      }
      // `issueId` in edges above is the source; `linkedIssue` is the blocked one.

      // Churn: most issue.updated activity per issue in the last 14 days.
      const churnRows = await prisma.projectActivity.groupBy({
        by: ["subjectId"],
        where: {
          projectId: req.params.id,
          type: "issue.updated",
          subjectId: { not: null },
          createdAt: { gte: new Date(now - 14 * DAY_MS) },
        },
        _count: { _all: true },
      });
      const churnById = new Map(churnRows.map((r) => [r.subjectId as string, r._count._all]));
      const churn = issues
        .filter((i) => churnById.has(i.id))
        .map((i) => ({ id: i.id, number: i.number, title: i.title, status: i.status, updates14d: churnById.get(i.id)! }))
        .sort((a, b) => b.updates14d - a.updates14d)
        .slice(0, 10);

      // Cumulative flow + burndown series over the window (snapshot proxy).
      const flow: Array<{ date: string; open: number; in_progress: number; done: number }> = [];
      const burndown: Array<{ date: string; remaining: number; ideal: number }> = [];
      for (let d = days - 1; d >= 0; d--) {
        const dayEnd = now - d * DAY_MS + DAY_MS;
        const counts = emptyByStatus();
        let remaining = 0;
        for (const issue of issues) {
          if (issue.createdAt.getTime() >= dayEnd) continue;
          const doneByNow = issue.status === "done" && issue.updatedAt.getTime() < dayEnd;
          const bucket: StatusKey = doneByNow ? "done" : issue.status === "done" ? "open" : (issue.status as StatusKey);
          counts[bucket]++;
          if (bucket !== "done") remaining++;
        }
        const date = new Date(dayEnd - DAY_MS).toISOString();
        flow.push({ date, ...counts });
        const elapsed = days - d;
        burndown.push({
          date,
          remaining,
          ideal: Math.max(0, Math.round(total * (1 - elapsed / days) * 10) / 10),
        });
      }

      // Epic rollups: root issues (no parent) with descendant totals.
      const childrenByParent = new Map<string, string[]>();
      const byId = new Map(issues.map((i) => [i.id, i]));
      for (const issue of issues) {
        if (issue.parentId && byId.has(issue.parentId)) {
          const list = childrenByParent.get(issue.parentId) ?? [];
          list.push(issue.id);
          childrenByParent.set(issue.parentId, list);
        }
      }
      const rollup = (rootId: string) => {
        let total = 0;
        let done = 0;
        let estimateSum = 0;
        const seen = new Set<string>();
        const stack = [...(childrenByParent.get(rootId) ?? [])];
        while (stack.length > 0) {
          const id = stack.pop()!;
          if (seen.has(id)) continue;
          seen.add(id);
          const node = byId.get(id);
          if (!node) continue;
          total++;
          if (node.status === "done") done++;
          estimateSum += node.estimate ?? 0;
          stack.push(...(childrenByParent.get(id) ?? []));
        }
        return { totalIssues: total, doneIssues: done, estimateSum };
      };
      const epics = issues
        .filter((i) => !i.parentId)
        .map((root) => ({ id: root.id, number: root.number, title: root.title, status: root.status, ...rollup(root.id) }))
        .filter((e) => e.totalIssues > 0)
        .sort((a, b) => b.totalIssues - a.totalIssues)
        .slice(0, 20);

      const pivot = (map: Map<string | null, Record<StatusKey, number>>) =>
        [...map.entries()].map(([key, counts]) => ({ key, ...counts, total: counts.open + counts.in_progress + counts.done }));

      const payload = {
        projectId: req.params.id,
        cycleId: query.cycleId ?? null,
        milestoneId: query.milestoneId ?? null,
        days,
        generatedAt: new Date(now).toISOString(),
        total,
        byStatus,
        percentDone: total === 0 ? 0 : Math.round((doneCount / total) * 1000) / 10,
        estimateByStatus,
        velocity,
        avgCycleTimeDays: avg(cycleTimeSumDays, doneCount),
        avgCurrentStatusAgeDays: {
          open: avg(currentStatusAgeSum.open, currentStatusAgeCount.open),
          in_progress: avg(currentStatusAgeSum.in_progress, currentStatusAgeCount.in_progress),
          done: avg(currentStatusAgeSum.done, currentStatusAgeCount.done),
        },
        workload: pivot(byAssignee),
        byPriority: pivot(byPriority),
        byType: pivot(byType),
        byLabel: pivot(byLabel),
        blockers: [...blockedMap.values()],
        churn,
        cumulativeFlow: flow,
        burndown,
        epics,
      };
      await deps.cache?.set(key, payload, 30);
      return reply.send(payload);
    },
  );
}
