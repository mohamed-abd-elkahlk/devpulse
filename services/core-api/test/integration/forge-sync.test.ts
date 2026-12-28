import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addMember,
  bearer,
  makeProject,
  makeTestApp,
  registerUser,
  resetDb,
  TEST_TOKENS,
  type RegisteredUser,
  type TestApp,
} from "../helpers.js";

let ctx: TestApp;
const ISSUES_SYNC = "/internal/v1/github/issues-sync";
const PR_SYNC = "/internal/v1/github/pull-requests-sync";
const headers = { "x-internal-token": TEST_TOKENS.webhookInternalToken };

const forgeIssuePayload = (overrides: Record<string, unknown> = {}) => ({
  repoFullName: "team/demo",
  externalSource: "forgejo",
  externalId: "forge:team/demo#7",
  githubNumber: 7,
  title: "Forge bug",
  body: "from forgejo",
  state: "open",
  action: "opened",
  externalUrl: "https://forge.example.com/team/demo/issues/7",
  senderLogin: "forger",
  occurredAt: "2026-12-12T00:00:00Z",
  ...overrides,
});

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

describe("forgejo/gitea sync (backlog #7)", () => {
  let owner: RegisteredUser;
  let projectId: string;

  const setupLinkedProject = async () => {
    owner = await registerUser(ctx.app, "forge-owner@example.com");
    const member = await registerUser(ctx.app, "forge-member@example.com");
    const project = await makeProject(ctx.app, owner);
    projectId = project.id;
    await addMember(ctx.app, owner, projectId, member.email);
    const patched = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}`,
      headers: bearer(owner.accessToken),
      payload: { forgeRepoFullName: "team/demo" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ forgeRepoFullName: "team/demo" });
    return { owner, member };
  };

  it("forge issues-sync creates + updates forgejo-sourced issues in the linked project", async () => {
    await setupLinkedProject();
    const created = await ctx.app.inject({ method: "POST", url: ISSUES_SYNC, headers, payload: forgeIssuePayload() });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json() as { issueId: string; created: boolean };
    expect(createdBody.created).toBe(true);

    const issue = await ctx.prisma.issue.findUnique({ where: { id: createdBody.issueId } });
    expect(issue).toMatchObject({ externalSource: "forgejo", externalId: "forge:team/demo#7", externalNumber: 7, title: "Forge bug" });

    // Same external id closes the same issue (no duplicate).
    const closed = await ctx.app.inject({
      method: "POST",
      url: ISSUES_SYNC,
      headers,
      payload: forgeIssuePayload({ state: "closed", action: "closed", title: "Forge bug (closed)" }),
    });
    expect((closed.json() as { created: boolean }).created).toBe(false);
    expect(await ctx.prisma.issue.count({ where: { projectId } })).toBe(1);
    expect(await ctx.prisma.issue.findUnique({ where: { id: createdBody.issueId } })).toMatchObject({ status: "done" });
  });

  it("unlinked forge repo → 404 unlinked; duplicate forgeRepoFullName → 409", async () => {
    await setupLinkedProject();
    const unlinked = await ctx.app.inject({
      method: "POST",
      url: ISSUES_SYNC,
      headers,
      payload: forgeIssuePayload({ repoFullName: "team/other", externalId: "forge:team/other#1" }),
    });
    expect(unlinked.statusCode).toBe(404);
    expect(unlinked.json()).toMatchObject({ error: { details: { reason: "unlinked" } } });

    const other = await makeProject(ctx.app, owner);
    const conflict = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${other.id}`,
      headers: bearer(owner.accessToken),
      payload: { forgeRepoFullName: "team/demo" },
    });
    expect(conflict.statusCode).toBe(409);
  });

  it("forge PR sync links by #N and closing keyword + merged closes the issue", async () => {
    await setupLinkedProject();
    const created = await ctx.app.inject({ method: "POST", url: ISSUES_SYNC, headers, payload: forgeIssuePayload() });
    expect(created.statusCode).toBe(201);
    const issueId = (created.json() as { issueId: string }).issueId;
    const localNumber = (await ctx.prisma.issue.findUnique({ where: { id: issueId } }))!.number;

    const pr = await ctx.app.inject({
      method: "POST",
      url: PR_SYNC,
      headers,
      payload: {
        repoFullName: "team/demo",
        source: "forgejo",
        prNumber: 12,
        title: `Fixes #${localNumber}`,
        body: "done",
        url: "https://forge.example.com/team/demo/pulls/12",
        state: "merged",
        action: "closed",
        occurredAt: "2026-12-12T01:00:00Z",
      },
    });
    expect(pr.statusCode).toBe(200);
    expect(pr.json()).toMatchObject({ linked: 1, closed: [localNumber] });
    expect(await ctx.prisma.issue.findUnique({ where: { id: issueId } })).toMatchObject({ status: "done" });
    const link = await ctx.prisma.pullRequestLink.findFirst({ where: { projectId, prNumber: 12 } });
    expect(link).toMatchObject({ issueId, state: "merged" });
  });

  it("github sync still defaults to github source and github repo link", async () => {
    owner = await registerUser(ctx.app, "gh-owner@example.com");
    const project = await makeProject(ctx.app, owner);
    await ctx.prisma.project.update({
      where: { id: project.id },
      data: { githubRepoFullName: "octo/demo" },
    });
    const res = await ctx.app.inject({
      method: "POST",
      url: ISSUES_SYNC,
      headers,
      payload: {
        repoFullName: "octo/demo",
        externalId: "I_kwDO1",
        githubNumber: 3,
        title: "GH bug",
        body: "",
        state: "open",
        action: "opened",
        externalUrl: "https://github.com/octo/demo/issues/3",
        occurredAt: "2026-12-12T00:00:00Z",
      },
    });
    expect(res.statusCode).toBe(201);
    const issue = await ctx.prisma.issue.findFirst({ where: { projectId: project.id } });
    expect(issue).toMatchObject({ externalSource: "github", externalId: "I_kwDO1" });
  });
});
