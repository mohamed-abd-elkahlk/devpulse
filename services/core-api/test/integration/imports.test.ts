import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addMember,
  bearer,
  makeProject,
  makeTestApp,
  registerUser,
  resetDb,
  type RegisteredUser,
  type TestApp,
} from "../helpers.js";

describe("import/export (Step 7j)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let outsider: RegisteredUser;
  let projectId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    outsider = await registerUser(ctx.app, "outsider@example.com", "Outsider");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
  });

  afterEach(async () => {
    await ctx.close();
    vi.unstubAllGlobals();
  });

  const csvPreview = (user: RegisteredUser, csv: string) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/imports/csv/preview`,
      headers: bearer(user.accessToken),
      payload: { csv },
    });
  const csvCommit = (user: RegisteredUser, csv: string) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/imports/csv/commit`,
      headers: bearer(user.accessToken),
      payload: { csv },
    });

  const SAMPLE =
    "title,description,status,priority,estimate,assigneeEmail,labels\n" +
    'First task,"Has, comma",open,high,3,member@example.com,bug;ui\n' +
    "Second task,,done,low,,,\n" +
    ",missing title,open,low,,,\n" +
    "Bad assignee,,open,low,,ghost@example.com,\n";

  it("CSV preview validates rows without writing; commit creates valid rows only", async () => {
    const preview = await csvPreview(owner, SAMPLE);
    expect(preview.statusCode).toBe(200);
    const body = preview.json() as {
      valid: number;
      errors: Array<{ index: number; message: string }>;
      drafts: Array<{ title: string }>;
    };
    expect(body.valid).toBe(2);
    expect(body.drafts.map((d) => d.title)).toEqual(["First task", "Second task"]);

    const before = await ctx.prisma.issue.count({ where: { projectId } });
    expect(before).toBe(0);

    const committed = await csvCommit(owner, SAMPLE);
    expect(committed.statusCode).toBe(200);
    expect(committed.json()).toMatchObject({ created: 2 });
    expect(await ctx.prisma.issue.count({ where: { projectId } })).toBe(2);

    const first = await ctx.prisma.issue.findFirst({ where: { projectId, title: "First task" }, include: { issueLabels: { include: { label: true } } } });
    expect(first?.estimate).toBe(3);
    expect(first?.issueLabels.map((l) => l.label.name).sort()).toEqual(["bug", "ui"]);
  });

  it("CSV export renders header + escaped rows", async () => {
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: 'Export "me", please', description: "line1\nline2", status: "open", priority: "high" },
    });
    const res = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues/export.csv`,
      headers: bearer(member.accessToken),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    const text = res.payload;
    expect(text.split("\n")[0]).toContain("number,title,description");
    expect(text).toContain('"Export ""me"", please"');
  });

  it("JSON importers map vendor shapes (Linear priorities, Plane states/labels, Trello lists)", async () => {
    const linear = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/imports/json/commit`,
      headers: bearer(owner.accessToken),
      payload: {
        format: "linear",
        payload: {
          issues: {
            nodes: [
              {
                id: "l1",
                title: "Linear bug",
                description: "d",
                state: { name: "In Progress" },
                priority: 1,
                assignee: { email: "member@example.com" },
                labels: { nodes: [{ name: "regression" }] },
              },
              { id: "l2", title: "Linear done", state: { name: "Done" }, priority: 4 },
            ],
          },
        },
      },
    });
    expect(linear.json()).toMatchObject({ created: 2 });
    const linIssue = await ctx.prisma.issue.findFirst({ where: { projectId, title: "Linear bug" } });
    expect(linIssue).toMatchObject({ status: "in_progress", priority: "urgent" });

    const plane = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/imports/json/commit`,
      headers: bearer(owner.accessToken),
      payload: {
        format: "plane",
        payload: {
          issues: [
            { id: "p1", name: "Plane task", description_html: "<p>Hello <b>world</b></p>", state: { name: "Backlog" }, priority: "high", label_names: ["backend"] },
          ],
        },
      },
    });
    expect(plane.json()).toMatchObject({ created: 1 });
    const planeIssue = await ctx.prisma.issue.findFirst({ where: { projectId, title: "Plane task" } });
    expect(planeIssue).toMatchObject({ status: "open", priority: "high" });
    expect(planeIssue?.description).toContain("Hello world");

    const trello = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/imports/json/preview`,
      headers: bearer(owner.accessToken),
      payload: {
        format: "trello",
        payload: {
          lists: [{ id: "list1", name: "Doing" }],
          cards: [{ id: "c1", name: "Trello card", desc: "", idList: "list1", labels: [{ name: "card-label" }] }],
        },
      },
    });
    expect(trello.json()).toMatchObject({ valid: 1, drafts: [expect.objectContaining({ status: "in_progress" })] });
  });

  it("Redmine preview maps stubbed API responses; bad base fails cleanly", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(
        JSON.stringify({
          issues: [
            { id: 5, subject: "Redmine bug", description: "d", status: { name: "New" }, priority: { name: "High" } },
          ],
        }),
        { status: 200 },
      )),
    );
    const preview = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/imports/redmine/preview`,
      headers: bearer(owner.accessToken),
      payload: { baseUrl: "https://redmine.example.com", apiKey: "k", projectRef: "demo" },
    });
    expect(preview.json()).toMatchObject({
      valid: 1,
      drafts: [expect.objectContaining({ title: "Redmine bug", priority: "high" })],
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    const bad = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/imports/redmine/preview`,
      headers: bearer(owner.accessToken),
      payload: { baseUrl: "https://redmine.example.com", apiKey: "k", projectRef: "demo" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("wiki import creates project pages with text extracted", async () => {
    const payload =
      '<xwiki:document><title>Onboarding</title><content>&lt;p&gt;Welcome&lt;/p&gt; <b>team</b></content></xwiki:document>';
    const commit = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/imports/wiki/commit`,
      headers: bearer(owner.accessToken),
      payload: { format: "xwiki", payload },
    });
    expect(commit.statusCode).toBe(200);
    expect(commit.json()).toMatchObject({ created: 1 });
    const page = await ctx.prisma.page.findFirst({ where: { projectId } });
    expect(page).toMatchObject({ title: "Onboarding", scope: "project" });
    expect(page?.bodyMd).toContain("team");
  });

  it("permissions: viewer cannot import (403), outsider 404, export needs read", async () => {
    await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/members/${member.id}`,
      headers: bearer(owner.accessToken),
      payload: { role: "viewer" },
    });
    expect((await csvCommit(member, SAMPLE)).statusCode).toBe(403);
    const exp = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues/export.csv`,
      headers: bearer(member.accessToken),
    });
    expect(exp.statusCode).toBe(200); // viewer can read/export
    expect((await csvPreview(outsider, SAMPLE)).statusCode).toBe(404);
  });
});
