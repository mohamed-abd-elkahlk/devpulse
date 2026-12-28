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

describe("issue types + custom fields (Step 7d)", () => {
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

  const listTypes = (user: RegisteredUser, project = projectId) =>
    ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${project}/issue-types`,
      headers: bearer(user.accessToken),
    });
  const createField = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/custom-fields`,
      headers: bearer(user.accessToken),
      payload: body,
    });
  const createIssue = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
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

  const bugTypeId = async (): Promise<string> => {
    const items = (
      (await listTypes(owner)).json() as { items: Array<{ id: string; name: string }> }
    ).items;
    return items.find((t) => t.name === "Bug")!.id;
  };

  it("preset types are seeded on project creation (bug/story/task)", async () => {
    const res = await listTypes(owner);
    expect(res.statusCode).toBe(200);
    const names = (res.json() as { items: Array<{ name: string }> }).items.map((t) => t.name);
    expect(names).toEqual(["Bug", "Story", "Task"]);
  });

  it("field CRUD: options rules, type scoping, permissions, duplicates", async () => {
    const bugId = await bugTypeId();
    // select without options → 400; options on text → 400.
    expect((await createField(owner, { name: "Severity", type: "select" })).statusCode).toBe(400);
    expect(
      (await createField(owner, { name: "Note", type: "text", options: ["x"] })).statusCode,
    ).toBe(400);
    const ok = await createField(owner, {
      name: "Severity",
      type: "select",
      options: ["S1", "S2"],
      issueTypeId: bugId,
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ name: "Severity", type: "select", issueTypeId: bugId });
    // Duplicate name → 409; member cannot create fields → 403.
    expect(
      (await createField(owner, { name: "Severity", type: "text" })).statusCode,
    ).toBe(409);
    expect((await createField(member, { name: "X", type: "text" })).statusCode).toBe(403);
    // Cross-project issueTypeId → 400.
    const foreign = (await listTypes(owner, otherProjectId)).json() as { items: Array<{ id: string }> };
    expect(
      (await createField(owner, { name: "Y", type: "text", issueTypeId: foreign.items[0]!.id })).statusCode,
    ).toBe(400);
  });

  it("values validate per field kind; unknown keys and wrong types → 400", async () => {
    const text = (await createField(owner, { name: "Notes", type: "text" })).json() as { id: string };
    const num = (await createField(owner, { name: "Score", type: "number" })).json() as { id: string };
    const check = (await createField(owner, { name: "Flag", type: "checkbox" })).json() as { id: string };
    const url = (await createField(owner, { name: "Link", type: "url" })).json() as { id: string };
    const tags = (
      await createField(owner, { name: "Tags2", type: "multi_select", options: ["a", "b"] })
    ).json() as { id: string };

    const good = await createIssue(owner, {
      customValues: {
        [text.id]: "hello",
        [num.id]: 3.5,
        [check.id]: true,
        [url.id]: "https://example.com/x",
        [tags.id]: ["b", "a", "b"],
      },
    });
    expect(good.statusCode).toBe(201);
    expect(good.json()).toMatchObject({
      customValues: {
        [text.id]: "hello",
        [num.id]: 3.5,
        [check.id]: true,
        [url.id]: "https://example.com/x",
        [tags.id]: ["b", "a"],
      },
    });

    const bad = async (values: Record<string, unknown>) =>
      (await createIssue(owner, { customValues: values })).statusCode;
    expect(await bad({ [text.id]: 42 })).toBe(400);
    expect(await bad({ [num.id]: "three" })).toBe(400);
    expect(await bad({ [check.id]: "yes" })).toBe(400);
    expect(await bad({ [url.id]: "ftp://example.com" })).toBe(400);
    expect(await bad({ [url.id]: "not a url" })).toBe(400);
    expect(await bad({ [tags.id]: ["c"] })).toBe(400);
    expect(await bad({ "00000000-0000-0000-0000-000000000000": "x" })).toBe(400);
  });

  it("user fields require membership; date fields normalize to ISO", async () => {
    const who = (await createField(owner, { name: "Owner2", type: "user" })).json() as { id: string };
    const when = (await createField(owner, { name: "Target date", type: "date" })).json() as { id: string };
    expect((await createIssue(owner, { customValues: { [who.id]: outsider.id } })).statusCode).toBe(400);
    const good = await createIssue(owner, {
      customValues: { [who.id]: member.id, [when.id]: "2027-01-15" },
    });
    expect(good.statusCode).toBe(201);
    expect((good.json() as { customValues: Record<string, unknown> }).customValues[when.id]).toBe(
      "2027-01-15T00:00:00.000Z",
    );
  });

  it("required fields: enforced on create and type change; type-scoped fields only apply to their type", async () => {
    const bugId = await bugTypeId();
    const sev = (
      await createField(owner, {
        name: "Severity",
        type: "select",
        options: ["S1"],
        required: true,
        issueTypeId: bugId,
      })
    ).json() as { id: string };

    // Bug without severity → 400; untyped issue without it → ok.
    expect((await createIssue(owner, { issueTypeId: bugId })).statusCode).toBe(400);
    expect((await createIssue(owner, {})).statusCode).toBe(201);
    // Setting a bug-scoped field on an untyped issue → 400.
    expect((await createIssue(owner, { customValues: { [sev.id]: "S1" } })).statusCode).toBe(400);

    const plain = (await createIssue(owner, { title: "Plain" })).json() as { id: string };
    // Switching to Bug without the required value → 400; with it in same patch → ok.
    expect((await patchIssue(owner, plain.id, { issueTypeId: bugId })).statusCode).toBe(400);
    const switched = await patchIssue(owner, plain.id, {
      issueTypeId: bugId,
      customValues: { [sev.id]: "S1" },
    });
    expect(switched.statusCode).toBe(200);
    expect(switched.json()).toMatchObject({ issueTypeId: bugId, customValues: { [sev.id]: "S1" } });
  });

  it("deleting a field scrubs its values; deleting a type untypes issues", async () => {
    const note = (await createField(owner, { name: "Scratch", type: "text" })).json() as { id: string };
    const issue = (await createIssue(owner, { customValues: { [note.id]: "x" } })).json() as { id: string };
    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/custom-fields/${note.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(del.statusCode).toBe(204);
    const after = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${issue.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(after.json()).toMatchObject({ customValues: {} });

    const bugId = await bugTypeId();
    const typed = (await createIssue(owner, { issueTypeId: bugId })).json() as { id: string };
    const delType = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/issue-types/${bugId}`,
      headers: bearer(owner.accessToken),
    });
    expect(delType.statusCode).toBe(204);
    const afterType = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${typed.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(afterType.json()).toMatchObject({ issueTypeId: null });
  });

  it("non-members cannot read types/fields (404)", async () => {
    expect((await listTypes(outsider)).statusCode).toBe(404);
    const fields = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/custom-fields`,
      headers: bearer(outsider.accessToken),
    });
    expect(fields.statusCode).toBe(404);
  });
});
