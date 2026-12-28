import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import { InMemoryObjectStorage } from "../../src/storage/objectStorage.js";

describe("parity leftovers (Step 7m)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let outsider: RegisteredUser;
  let projectId: string;

  beforeEach(async () => {
    ctx = await makeTestApp({ storage: new InMemoryObjectStorage() });
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    outsider = await registerUser(ctx.app, "outsider@example.com", "Outsider");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
  });

  afterEach(async () => {
    await ctx.close();
  });

  const createIssue = (user: RegisteredUser, body: Record<string, unknown>, project = projectId) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${project}/issues`,
      headers: bearer(user.accessToken),
      payload: { title: "Issue", ...body },
    });
  const patchIssue = (user: RegisteredUser, id: string, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${id}`,
      headers: bearer(user.accessToken),
      payload: body,
    });
  const getIssue = (user: RegisteredUser, id: string) =>
    ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${id}`,
      headers: bearer(user.accessToken),
    });

  it("issue keys: derived prefix on create, serialized, searchable", async () => {
    const project = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}`,
      headers: bearer(owner.accessToken),
    });
    expect(project.json()).toMatchObject({ keyPrefix: "P" });

    const created = await createIssue(owner, { title: "Keyed issue" });
    expect(created.json()).toMatchObject({ key: "P-1" });

    const found = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?q=P-1`,
      headers: bearer(member.accessToken),
    });
    expect((found.json() as { items: Array<{ title: string }> }).items.map((i) => i.title)).toEqual(["Keyed issue"]);
  });

  it("custom prefix at project creation; patch terminology + archive lifecycle", async () => {
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: bearer(owner.accessToken),
      payload: { name: "Apollo App", keyPrefix: "APL", terminology: "ticket" },
    });
    expect(created.statusCode).toBe(201);
    const cloneId = (created.json() as { id: string }).id;
    expect(created.json()).toMatchObject({ keyPrefix: "APL", terminology: "ticket", archivedAt: null });

    const issue = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${cloneId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "First" },
    });
    expect(issue.json()).toMatchObject({ key: "APL-1" });

    // Member-role user cannot archive (owner-only); owner can.
    const memberJoin = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${cloneId}/members`,
      headers: bearer(owner.accessToken),
      payload: { email: member.email },
    });
    expect(memberJoin.statusCode).toBe(201);
    const archiveByMember = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${cloneId}`,
      headers: bearer(member.accessToken),
      payload: { archived: true },
    });
    expect(archiveByMember.statusCode).toBe(403);

    const archived = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${cloneId}`,
      headers: bearer(owner.accessToken),
      payload: { archived: true },
    });
    expect(archived.json()).toMatchObject({ archivedAt: expect.any(String) });

    // Mutations under an archived project are blocked; reads still work.
    const blocked = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${cloneId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "Nope" },
    });
    expect(blocked.statusCode).toBe(403);
    expect((await getIssue(owner, (issue.json() as { id: string }).id)).statusCode).toBe(200);

    const unarchived = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${cloneId}`,
      headers: bearer(owner.accessToken),
      payload: { archived: false },
    });
    expect(unarchived.json()).toMatchObject({ archivedAt: null });
  });

  it("votes toggle + threaded comment replies validate parents", async () => {
    const issue = (await createIssue(owner, { title: "Votable" })).json() as { id: string };
    const vote = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/vote`,
      headers: bearer(member.accessToken),
    });
    expect(vote.json()).toEqual({ voteCount: 1, votedByMe: true });
    const again = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/vote`,
      headers: bearer(member.accessToken),
    });
    expect(again.json()).toEqual({ voteCount: 1, votedByMe: true });
    const got = await getIssue(member, issue.id);
    expect(got.json()).toMatchObject({ voteCount: 1, votedByMe: true });
    const unvote = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${issue.id}/vote`,
      headers: bearer(member.accessToken),
    });
    expect(unvote.json()).toEqual({ voteCount: 0, votedByMe: false });

    const parent = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: bearer(owner.accessToken),
      payload: { body: "parent comment" },
    });
    const parentId = (parent.json() as { id: string }).id;
    const reply = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: bearer(member.accessToken),
      payload: { body: "reply", parentId },
    });
    expect(reply.statusCode).toBe(201);
    expect(reply.json()).toMatchObject({ parentId });

    const other = (await createIssue(owner, { title: "Other" })).json() as { id: string };
    const badReply = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${other.id}/comments`,
      headers: bearer(member.accessToken),
      payload: { body: "wrong parent", parentId },
    });
    expect(badReply.statusCode).toBe(400);
  });

  it("issue revisions snapshot on edit and restore copies forward", async () => {
    const issue = (await createIssue(owner, { title: "V1 title", description: "v1 body" })).json() as { id: string };
    await patchIssue(owner, issue.id, { title: "V2 title", description: "v2 body" });
    const revisions = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${issue.id}/revisions`,
      headers: bearer(member.accessToken),
    });
    const items = (revisions.json() as { items: Array<{ id: string; title: string }> }).items;
    expect(items[0]).toMatchObject({ title: "V2 title" });

    const restored = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/revisions/${items[0]!.id}/restore`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(restored.json()).toMatchObject({ title: "V2 title" });
    expect((await getIssue(member, issue.id)).json()).toMatchObject({ title: "V2 title" });
  });

  it("clone copies fields/labels; move transfers to target project and deletes source", async () => {
    const label = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/labels`,
      headers: bearer(owner.accessToken),
      payload: { name: "clone-me" },
    });
    const source = (
      await createIssue(owner, { title: "Source", priority: "high", estimate: 4, labelIds: [(label.json() as { id: string }).id] })
    ).json() as { id: string; number: number };

    const clone = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${source.id}/clone`,
      headers: bearer(member.accessToken),
      payload: {},
    });
    expect(clone.statusCode).toBe(201);
    expect(clone.json()).toMatchObject({ title: "Source", priority: "high", estimate: 4, number: source.number + 1 });

    const targetProject = (await makeProject(ctx.app, owner, { name: "Target" })).id;
    await addMember(ctx.app, owner, targetProject, member.email);
    const moved = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${source.id}/move`,
      headers: bearer(owner.accessToken),
      payload: { targetProjectId: targetProject },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ projectId: targetProject, title: "Source" });
    expect(moved.json()).toMatchObject({ labels: [expect.objectContaining({ name: "clone-me" })] });
    expect((await getIssue(owner, source.id)).statusCode).toBe(404);
  });

  it("components + versions CRUD, issue fields, version progress + release", async () => {
    const comp = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/components`,
      headers: bearer(owner.accessToken),
      payload: { name: "API" },
    });
    expect(comp.statusCode).toBe(201);
    const compId = (comp.json() as { id: string }).id;
    const ver = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/versions`,
      headers: bearer(owner.accessToken),
      payload: { name: "1.0" },
    });
    const verId = (ver.json() as { id: string }).id;

    const issue = (
      await createIssue(owner, { title: "In 1.0", componentId: compId, versionId: verId })
    ).json() as { id: string };
    expect(issue).toBeTruthy();
    expect((await createIssue(owner, { componentId: "00000000-0000-0000-0000-000000000000" })).statusCode).toBe(400);

    await patchIssue(owner, issue.id, { status: "done" });
    const progress = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/versions/${verId}/progress`,
      headers: bearer(member.accessToken),
    });
    expect(progress.json()).toMatchObject({ versionId: verId, total: 1, percentDone: 100 });

    const released = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/versions/${verId}/release`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(released.json()).toMatchObject({ releasedAt: expect.any(String) });

    const list = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?componentId=${compId}`,
      headers: bearer(member.accessToken),
    });
    expect((list.json() as { items: unknown[] }).items).toHaveLength(1);
  });

  it("share links: create, public resolve, revoke, expiry", async () => {
    const issue = (await createIssue(owner, { title: "Shareable" })).json() as { id: string };
    const shared = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/share`,
      headers: bearer(member.accessToken),
      payload: { expiresInDays: 7 },
    });
    expect(shared.statusCode).toBe(201);
    const { url, id: linkId } = shared.json() as { url: string; id: string };
    expect(url.startsWith("/api/v1/public/shared/")).toBe(true);

    const pub = await ctx.app.inject({ method: "GET", url });
    expect(pub.statusCode).toBe(200);
    expect(pub.json()).toMatchObject({ kind: "issue", issue: { id: issue.id, title: "Shareable" } });

    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/public/shared/nope" })).statusCode).toBe(404);

    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/share-links/${linkId}`,
      headers: bearer(member.accessToken),
    });
    expect(del.statusCode).toBe(204);
    expect((await ctx.app.inject({ method: "GET", url })).statusCode).toBe(404);
  });

  it("workspace invitations: existing user joins immediately, new email gets pending invite; activity feed merges sources", async () => {
    const ws = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: bearer(owner.accessToken),
      payload: { name: "InviteWS" },
    });
    const wsId = (ws.json() as { id: string }).id;

    const added = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsId}/invitations`,
      headers: bearer(owner.accessToken),
      payload: { email: member.email, role: "member" },
    });
    expect(added.json()).toMatchObject({ status: "member_added" });

    const invited = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsId}/invitations`,
      headers: bearer(owner.accessToken),
      payload: { email: "newbie@example.com", role: "admin" },
    });
    expect(invited.statusCode).toBe(201);
    expect(invited.json()).toMatchObject({ status: "invited" });

    const feed = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsId}/activity`,
      headers: bearer(member.accessToken),
    });
    expect(feed.statusCode).toBe(200);
    const types = (feed.json() as { items: Array<{ type: string; source: string }> }).items.map((i) => i.type);
    expect(types).toContain("workspace.created");
    expect(types).toContain("member.added");
    expect(types).toContain("invitation.created");
  });

  it("global search: JQL-lite filters + free text scoped to visible projects; autocomplete", async () => {
    await createIssue(owner, { title: "Login crash on submit", priority: "urgent", assigneeId: member.id });
    await createIssue(owner, { title: "Cooking recipes", status: "done" });

    const search = (q: string, user = member) =>
      ctx.app.inject({
        method: "GET",
        url: `/api/v1/search?q=${encodeURIComponent(q)}`,
        headers: bearer(user.accessToken),
      });

    const byText = await search("login crash");
    expect((byText.json() as { issues: Array<{ title: string }> }).issues.map((i) => i.title)).toContain("Login crash on submit");

    const byStatus = await search("status:done");
    expect((byStatus.json() as { issues: Array<{ title: string }> }).issues.map((i) => i.title)).toEqual(["Cooking recipes"]);

    const byAssignee = await search("assignee:me");
    expect((byAssignee.json() as { issues: Array<{ title: string }> }).issues.map((i) => i.title)).toEqual(["Login crash on submit"]);

    const auto = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/search/autocomplete?prefix=stat",
      headers: bearer(member.accessToken),
    });
    expect(auto.json()).toMatchObject({ fields: expect.arrayContaining(["status", "priority"]) });

    const outsiderSearch = await search("login", outsider);
    expect((outsiderSearch.json() as { issues: unknown[] }).issues).toEqual([]);
  });

  it("avatar upload validates images, serves bytes, updates profile", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const form = new FormData();
    form.append("file", new Blob([png], { type: "image/png" }), "me.png");
    const boundary = "----devpulse-test-boundary";
    // Build multipart body manually (inject multipart needs a real payload).
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="me.png"\r\nContent-Type: image/png\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const payload = Buffer.concat([head, png, tail]);
    void form;
    const up = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/avatar",
      headers: { ...bearer(member.accessToken), origin: "http://localhost:3000", "content-type": `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(up.statusCode).toBe(200);
    expect(up.json()).toMatchObject({ avatarUrl: `/api/v1/users/${member.id}/avatar` });

    const got = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/users/${member.id}/avatar`,
      headers: bearer(owner.accessToken),
    });
    expect(got.statusCode).toBe(200);
    expect(got.headers["content-type"]).toContain("image/png");
    expect(got.payload.length).toBe(png.length);

    const bad = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/avatar",
      headers: { ...bearer(member.accessToken), origin: "http://localhost:3000", "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([head, Buffer.from("not an image"), tail]),
    });
    expect(bad.statusCode).toBe(400);
  });
});
