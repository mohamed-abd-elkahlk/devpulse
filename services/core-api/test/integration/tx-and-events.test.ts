import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { enqueueNotifyUser } from "../../src/lib/jobs.js";
import {
  bearer,
  makeProject,
  makeTestApp,
  registerUser,
  resetDb,
  type TestApp,
} from "../helpers.js";

let ctx: TestApp;

beforeAll(async () => {
  ctx = await makeTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  await ctx.publisherClient.flushDb();
  ctx.events.length = 0;
});

describe("transactional enqueue (the dual-write proof)", () => {
  it("rollback leaves neither the issue nor the job", async () => {
    const owner = await registerUser(ctx.app, "tx-owner@example.com");
    const project = await makeProject(ctx.app, owner);

    await expect(
      ctx.prisma.$transaction(async (tx) => {
        const issue = await tx.issue.create({
          data: { projectId: project.id, number: 1, title: "Doomed", reporterId: owner.id },
        });
        await enqueueNotifyUser(tx, {
          userId: owner.id,
          to: owner.email,
          projectId: project.id,
          issueId: issue.id,
          issueNumber: 1,
          issueTitle: "Doomed",
          kind: "assigned",
          actorId: null,
          dedupeKey: "test:rollback",
        });
        throw new Error("simulated failure after enqueue");
      }),
    ).rejects.toThrow("simulated failure");

    const issues = await ctx.prisma.issue.count();
    const jobs = await ctx.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM jobs`;
    expect(issues).toBe(0);
    expect(Number(jobs[0]?.n)).toBe(0);
  });

  it("duplicate dedupe_key inserts exactly one job", async () => {
    const owner = await registerUser(ctx.app, "tx-owner2@example.com");
    const project = await makeProject(ctx.app, owner);
    const input = {
      userId: owner.id,
      to: owner.email,
      projectId: project.id,
      issueId: "00000000-0000-0000-0000-000000000001",
      issueNumber: 1,
      issueTitle: "Once",
      kind: "assigned" as const,
      actorId: null,
      dedupeKey: "test:dedupe",
    };
    await ctx.prisma.$transaction((tx) => enqueueNotifyUser(tx, input));
    await ctx.prisma.$transaction((tx) => enqueueNotifyUser(tx, input));
    const jobs = await ctx.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM jobs`;
    expect(Number(jobs[0]?.n)).toBe(1);
  });
});

describe("domain events + redis-down resilience", () => {
  it("publishes issue.created / comment.created / issue.updated after commit", async () => {
    const owner = await registerUser(ctx.app, "ev-owner@example.com");
    const project = await makeProject(ctx.app, owner);

    const created = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "Observable" },
    });
    const issue = created.json() as { id: string };
    const createdEvent = await ctx.waitForEvent("issue.created");
    expect(createdEvent.version).toBe(1);
    expect(createdEvent.payload).toMatchObject({ issueId: issue.id });

    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: bearer(owner.accessToken),
      payload: { body: "hi" },
    });
    const commentEvent = await ctx.waitForEvent("comment.created");
    expect(commentEvent.payload).toMatchObject({ issueId: issue.id });
    expect(typeof commentEvent.payload.commentId).toBe("string");

    await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
      payload: { status: "in_progress" },
    });
    const updatedEvent = await ctx.waitForEvent("issue.updated");
    expect(updatedEvent.payload.changes).toMatchObject({ status: ["open", "in_progress"] });
  });

  it("a failing publisher never fails the committed write", async () => {
    const broken = await makeTestApp({
      publisher: {
        publish: async () => {
          throw new Error("redis is down");
        },
      },
    });
    try {
      await resetDb(broken.prisma);
      const owner = await registerUser(broken.app, "resilient@example.com");
      const project = await makeProject(broken.app, owner);
      const res = await broken.app.inject({
        method: "POST",
        url: `/api/v1/projects/${project.id}/issues`,
        headers: bearer(owner.accessToken),
        payload: { title: "Still commits" },
      });
      expect(res.statusCode).toBe(201);
      expect(await broken.prisma.issue.count()).toBe(1);
    } finally {
      await broken.close();
    }
  });
});
