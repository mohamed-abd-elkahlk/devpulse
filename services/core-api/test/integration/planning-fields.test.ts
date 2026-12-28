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

describe("planning fields: labels, priority, due dates", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let viewer: RegisteredUser;
  let projectId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    viewer = await registerUser(ctx.app, "viewer@example.com", "Viewer");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
    const v = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
      payload: { email: viewer.email, role: "viewer" },
    });
    expect(v.statusCode).toBe(201);
  });

  afterEach(async () => {
    await ctx.close();
  });

  const as = (u: RegisteredUser) => bearer(u.accessToken);
  const mkLabel = (actor: RegisteredUser, name: string, color?: string) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/labels`,
      headers: as(actor),
      payload: { name, ...(color ? { color } : {}) },
    });

  it("labels: member creates + lists; duplicate name 409; viewer can list not create; member cannot delete", async () => {
    const created = await mkLabel(member, "bug", "#dc2626");
    expect(created.statusCode).toBe(201);
    const label = created.json() as { id: string; name: string; color: string };
    expect(label).toMatchObject({ name: "bug", color: "#dc2626" });

    expect((await mkLabel(member, "bug")).statusCode).toBe(409);
    expect((await mkLabel(viewer, "view-only")).statusCode).toBe(403);

    const list = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/labels`,
      headers: as(viewer),
    });
    expect(list.statusCode).toBe(200);
    expect(((list.json() as { items: unknown[] }).items)).toHaveLength(1);

    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/labels/${label.id}`,
      headers: as(member),
    });
    expect(del.statusCode).toBe(403);
    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/labels/${label.id}`,
      headers: as(owner),
      payload: { color: "#2563eb" },
    });
    expect(patch.statusCode).toBe(200);
    expect((patch.json() as { color: string }).color).toBe("#2563eb");
    const delOwner = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/labels/${label.id}`,
      headers: as(owner),
    });
    expect(delOwner.statusCode).toBe(204);
  });

  it("issues carry labels + priority + dueDate; patch replaces labels and clears due date", async () => {
    const bug = (await (await mkLabel(owner, "bug")).json()) as { id: string };
    const feat = (await (await mkLabel(owner, "feature")).json()) as { id: string };

    const created = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: as(member),
      payload: {
        title: "Planned",
        description: "",
        priority: "high",
        dueDate: "2026-12-31T00:00:00.000Z",
        labelIds: [bug.id],
      },
    });
    expect(created.statusCode).toBe(201);
    const issue = created.json() as {
      id: string;
      priority: string;
      dueDate: string | null;
      labels: Array<{ id: string; name: string }>;
    };
    expect(issue.priority).toBe("high");
    expect(issue.dueDate).toBe("2026-12-31T00:00:00.000Z");
    expect(issue.labels).toEqual([{ id: bug.id, name: "bug", color: "#2563eb" }]);

    const patched = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: as(member),
      payload: { priority: "urgent", dueDate: null, labelIds: [bug.id, feat.id] },
    });
    expect(patched.statusCode).toBe(200);
    const after = patched.json() as typeof issue;
    expect(after.priority).toBe("urgent");
    expect(after.dueDate).toBeNull();
    expect(after.labels.map((l) => l.name).sort()).toEqual(["bug", "feature"]);

    const cleared = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: as(member),
      payload: { labelIds: [] },
    });
    expect((cleared.json() as { labels: unknown[] }).labels).toEqual([]);
  });

  it("validates priority enum, dueDate format, and label ownership", async () => {
    const bug = (await (await mkLabel(owner, "bug")).json()) as { id: string };
    const otherProject = (await makeProject(ctx.app, owner, { name: "Other" })).id;
    const foreign = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${otherProject}/labels`,
      headers: as(owner),
      payload: { name: "foreign" },
    });
    const foreignId = (foreign.json() as { id: string }).id;

    const post = (payload: Record<string, unknown>) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/issues`,
        headers: as(member),
        payload: { title: "X", description: "", ...payload },
      });
    expect((await post({ priority: "whenever" })).statusCode).toBe(400);
    expect((await post({ dueDate: "next friday" })).statusCode).toBe(400);
    expect((await post({ labelIds: [foreignId] })).statusCode).toBe(400);
    expect((await post({ labelIds: ["00000000-0000-0000-0000-000000000000"] })).statusCode).toBe(400);
    expect(bug.id).toBeTruthy();
  });

  it("list filters by priority, label, and dueBefore", async () => {
    const bug = (await (await mkLabel(owner, "bug")).json()) as { id: string };
    const mk = (payload: Record<string, unknown>) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/issues`,
        headers: as(member),
        payload: { description: "", ...payload },
      });
    await mk({ title: "A", priority: "high", dueDate: "2026-12-20T00:00:00.000Z", labelIds: [bug.id] });
    await mk({ title: "B", priority: "low", dueDate: "2027-06-01T00:00:00.000Z" });
    await mk({ title: "C" });

    const titles = async (qs: string) => {
      const res = await ctx.app.inject({
        method: "GET",
        url: `/api/v1/projects/${projectId}/issues?${qs}`,
        headers: as(member),
      });
      expect(res.statusCode).toBe(200);
      return ((res.json() as { items: Array<{ title: string }> }).items).map((i) => i.title).sort();
    };
    expect(await titles("priority=high")).toEqual(["A"]);
    expect(await titles(`labelId=${bug.id}`)).toEqual(["A"]);
    expect(await titles("dueBefore=2026-12-31T00:00:00.000Z")).toEqual(["A"]);
    const badFilter = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues?priority=banana`,
      headers: as(member),
    });
    expect(badFilter.statusCode).toBe(400);
  });
});
