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

describe("estimates, reviewers, sub-issues, links (Step 7b)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let outsider: RegisteredUser;
  let projectId: string;
  let otherProjectId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    outsider = await registerUser(ctx.app, "outsider@example.com", "Outsider");
    projectId = (await makeProject(ctx.app, owner)).id;
    otherProjectId = (await makeProject(ctx.app, owner, { name: "Other" })).id;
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

  it("estimate: set on create, patch bounds validated, serialized on issue + list", async () => {
    const created = await createIssue(owner, { title: "Sized", estimate: 5 });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ estimate: 5, parentId: null, reviewers: [] });
    const id = (created.json() as { id: string }).id;

    expect((await patchIssue(owner, id, { estimate: -1 })).statusCode).toBe(400);
    expect((await patchIssue(owner, id, { estimate: 1.5 })).statusCode).toBe(400);
    const cleared = await patchIssue(owner, id, { estimate: null });
    expect(cleared.json()).toMatchObject({ estimate: null });
  });

  it("reviewers: create + replace, members only, serialized as userIds", async () => {
    const created = await createIssue(owner, { title: "Reviewed", reviewerIds: [member.id] });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ reviewers: [member.id] });
    const id = (created.json() as { id: string }).id;

    const replaced = await patchIssue(owner, id, { reviewerIds: [owner.id, member.id] });
    expect(replaced.json()).toMatchObject({ reviewers: [owner.id, member.id] });
    const cleared = await patchIssue(owner, id, { reviewerIds: [] });
    expect(cleared.json()).toMatchObject({ reviewers: [] });

    expect((await createIssue(owner, { reviewerIds: [outsider.id] })).statusCode).toBe(400);
    expect((await patchIssue(owner, id, { reviewerIds: [outsider.id] })).statusCode).toBe(400);
  });

  it("sub-issues: parent set, same-project only, self/cycle/depth guards", async () => {
    const parent = (await createIssue(owner, { title: "Parent" })).json() as { id: string };
    const child = await createIssue(owner, { title: "Child", parentId: parent.id });
    expect(child.statusCode).toBe(201);
    expect(child.json()).toMatchObject({ parentId: parent.id });
    const childId = (child.json() as { id: string }).id;

    // Grandchild (depth 3) is allowed; great-grandchild (depth 4) is not.
    const grandchild = await createIssue(owner, { title: "Grandchild", parentId: childId });
    expect(grandchild.statusCode).toBe(201);
    const gcId = (grandchild.json() as { id: string }).id;
    expect((await createIssue(owner, { title: "Too deep", parentId: gcId })).statusCode).toBe(400);

    // Self-parent and cycle (parent under its own descendant) rejected.
    expect((await patchIssue(owner, parent.id, { parentId: parent.id })).statusCode).toBe(400);
    expect((await patchIssue(owner, parent.id, { parentId: gcId })).statusCode).toBe(400);

    // Cross-project parent rejected.
    const foreign = (await createIssue(owner, { title: "Foreign" }, otherProjectId)).json() as { id: string };
    expect((await createIssue(owner, { title: "X", parentId: foreign.id })).statusCode).toBe(400);

    // Reparenting to null clears.
    const cleared = await patchIssue(owner, childId, { parentId: null });
    expect(cleared.json()).toMatchObject({ parentId: null });
  });

  it("links: create/list both directions, duplicate 409, self + cross-project 400", async () => {
    const a = (await createIssue(owner, { title: "A" })).json() as { id: string };
    const b = (await createIssue(owner, { title: "B" })).json() as { id: string };
    const foreign = (await createIssue(owner, { title: "F" }, otherProjectId)).json() as { id: string };

    const link = (from: string, body: Record<string, unknown>, user = owner) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/issues/${from}/links`,
        headers: bearer(user.accessToken),
        payload: body,
      });

    const created = await link(a.id, { linkedIssueId: b.id, type: "blocks" });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      direction: "out",
      type: "blocks",
      issueId: b.id,
      linkedIssue: { id: b.id, number: expect.any(Number), title: "B" },
    });
    const linkId = (created.json() as { id: string }).id;

    expect((await link(a.id, { linkedIssueId: b.id, type: "blocks" })).statusCode).toBe(409);
    expect((await link(a.id, { linkedIssueId: a.id, type: "relates" })).statusCode).toBe(400);
    expect((await link(a.id, { linkedIssueId: foreign.id, type: "relates" })).statusCode).toBe(400);
    expect((await link(a.id, { linkedIssueId: b.id, type: "hugs" })).statusCode).toBe(400);

    // Inverse view on B reads blocked_by.
    const bLinks = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${b.id}/links`,
      headers: bearer(owner.accessToken),
    });
    expect(bLinks.json()).toMatchObject({
      items: [expect.objectContaining({ id: linkId, direction: "in", type: "blocked_by", issueId: a.id })],
    });

    // Delete from the B side removes the row; second delete 404.
    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${b.id}/links/${linkId}`,
      headers: bearer(owner.accessToken),
    });
    expect(del.statusCode).toBe(204);
    const delAgain = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/issues/${b.id}/links/${linkId}`,
      headers: bearer(owner.accessToken),
    });
    expect(delAgain.statusCode).toBe(404);
  });

  it("blocks cycle is rejected with 409; relates cycles are allowed", async () => {
    const a = (await createIssue(owner, { title: "A" })).json() as { id: string };
    const b = (await createIssue(owner, { title: "B" })).json() as { id: string };
    const c = (await createIssue(owner, { title: "C" })).json() as { id: string };
    const link = (from: string, to: string, type: string) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/issues/${from}/links`,
        headers: bearer(owner.accessToken),
        payload: { linkedIssueId: to, type },
      });
    expect((await link(a.id, b.id, "blocks")).statusCode).toBe(201);
    expect((await link(b.id, c.id, "blocks")).statusCode).toBe(201);
    expect((await link(c.id, a.id, "blocks")).statusCode).toBe(409);
    expect((await link(c.id, a.id, "relates")).statusCode).toBe(201);
  });

  it("link permissions: viewer cannot create (403), non-member gets 404", async () => {
    const a = (await createIssue(owner, { title: "A" })).json() as { id: string };
    const b = (await createIssue(owner, { title: "B" })).json() as { id: string };
    // Downgrade member to viewer, then try to link.
    await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/members/${member.id}`,
      headers: bearer(owner.accessToken),
      payload: { role: "viewer" },
    });
    const asViewer = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${a.id}/links`,
      headers: bearer(member.accessToken),
      payload: { linkedIssueId: b.id, type: "relates" },
    });
    expect(asViewer.statusCode).toBe(403);

    const asOutsider = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${a.id}/links`,
      headers: bearer(outsider.accessToken),
    });
    expect(asOutsider.statusCode).toBe(404);
    expect((await getIssue(outsider, a.id)).statusCode).toBe(404);
  });
});
