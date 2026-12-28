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

describe("service desk (backlog #2)", () => {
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
  });

  const setupDesk = async () => {
    const desk = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/desk`,
      headers: bearer(owner.accessToken),
      payload: { name: "Support", slug: "support" },
    });
    expect(desk.statusCode).toBe(201);
    const type = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/desk/request-types`,
      headers: bearer(owner.accessToken),
      payload: {
        name: "Bug report",
        slaMinutes: 60,
        formFields: [{ key: "device", label: "Device", kind: "text", required: true, options: [] }],
      },
    });
    expect(type.statusCode).toBe(201);
    return { desk: desk.json() as { id: string }, type: type.json() as { id: string } };
  };

  it("desk CRUD: one per project (409 on second), member cannot create (403)", async () => {
    await setupDesk();
    const second = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/desk`,
      headers: bearer(owner.accessToken),
      payload: { name: "Second", slug: "second" },
    });
    expect(second.statusCode).toBe(409);
    const byMember = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/desk`,
      headers: bearer(member.accessToken),
      payload: { name: "Nope", slug: "nope" },
    });
    expect(byMember.statusCode).toBe(403);
    const got = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/desk`,
      headers: bearer(member.accessToken),
    });
    expect(got.json()).toMatchObject({ slug: "support", name: "Support" });
  });

  it("portal submit creates ticket with SLA + token; token gates the thread", async () => {
    const { type } = await setupDesk();
    const before = Date.now();
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/portal/support/requests",
      headers: { "content-type": "application/json" },
      payload: {
        requestTypeId: type.id,
        title: "App crashes on save",
        description: "It happens every time",
        customerName: "Carol Customer",
        customerEmail: "carol@example.com",
        fields: { device: "Pixel 8" },
      },
    });
    expect(created.statusCode).toBe(201);
    const { number, portalUrl } = created.json() as { number: number; portalUrl: string };
    const token = new URLSearchParams(portalUrl.split("?")[1]).get("token")!;

    const issue = await ctx.prisma.issue.findFirst({ where: { projectId, number } });
    expect(issue).toMatchObject({ customerEmail: "carol@example.com", requestTypeId: type.id });
    expect(issue!.slaDueAt!.getTime()).toBeGreaterThanOrEqual(before + 59 * 60_000);
    expect(issue!.slaDueAt!.getTime()).toBeLessThanOrEqual(Date.now() + 61 * 60_000);

    // Missing required custom field → 400.
    const missing = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/portal/support/requests",
      headers: { "content-type": "application/json" },
      payload: { title: "No device", customerName: "X", customerEmail: "x@example.com", fields: {} },
    });
    expect(missing.statusCode).toBe(400);

    // Wrong token → 401; right token via header → thread with the customer's opening message.
    const wrong = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/portal/support/tickets/${number}`,
      headers: { "x-portal-token": "wrong" },
    });
    expect(wrong.statusCode).toBe(401);
    const thread = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/portal/support/tickets/${number}`,
      headers: { "x-portal-token": token },
    });
    expect(thread.statusCode).toBe(200);
    expect(thread.json()).toMatchObject({
      ticket: { number, customerName: "Carol Customer" },
      messages: [expect.objectContaining({ kind: "customer", body: "It happens every time" })],
    });
  });

  it("agent public reply reaches portal + sets firstResponseAt; internal note stays hidden", async () => {
    const { type } = await setupDesk();
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/portal/support/requests",
      headers: { "content-type": "application/json" },
      payload: {
        requestTypeId: type.id,
        title: "Help needed",
        customerName: "Dan",
        customerEmail: "dan@example.com",
        fields: { device: "Laptop" },
      },
    });
    const { number, portalUrl } = created.json() as { number: number; portalUrl: string };
    const token = new URLSearchParams(portalUrl.split("?")[1]).get("token")!;
    const issue = await ctx.prisma.issue.findFirst({ where: { projectId, number } });

    // Internal note first: does NOT count as first response, invisible on portal.
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue!.id}/comments`,
      headers: bearer(member.accessToken),
      payload: { body: "internal triage note", internal: true },
    });
    let thread = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/portal/support/tickets/${number}`,
      headers: { "x-portal-token": token },
    });
    expect(JSON.stringify(thread.json())).not.toContain("internal triage note");
    const afterInternal = await ctx.prisma.issue.findUnique({ where: { id: issue!.id } });
    expect(afterInternal!.firstResponseAt).toBeNull();

    // Public agent reply: visible on portal, stamps firstResponseAt.
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue!.id}/comments`,
      headers: bearer(member.accessToken),
      payload: { body: "We are looking into it" },
    });
    thread = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/portal/support/tickets/${number}`,
      headers: { "x-portal-token": token },
    });
    expect(thread.json()).toMatchObject({
      messages: expect.arrayContaining([expect.objectContaining({ kind: "agent", body: "We are looking into it" })]),
    });
    const afterReply = await ctx.prisma.issue.findUnique({ where: { id: issue!.id } });
    expect(afterReply!.firstResponseAt).not.toBeNull();

    // Customer reply via portal mirrors into the issue thread for agents.
    const beforeCommentCount = await ctx.prisma.comment.count({ where: { issueId: issue!.id } });
    const reply = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/portal/support/tickets/${number}/comments`,
      headers: { "x-portal-token": token, "content-type": "application/json" },
      payload: { body: "Any update?" },
    });
    expect(reply.statusCode).toBe(201);
    expect(await ctx.prisma.comment.count({ where: { issueId: issue!.id } })).toBe(beforeCommentCount + 1);
  });

  it("queue lists tickets with computed breach and stamps slaBreachedAt once", async () => {
    const { type } = await setupDesk();
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/portal/support/requests",
      headers: { "content-type": "application/json" },
      payload: {
        requestTypeId: type.id,
        title: "Urgent help",
        customerName: "Eve",
        customerEmail: "eve@example.com",
        fields: { device: "Phone" },
      },
    });
    const { number } = created.json() as { number: number };
    const issue = await ctx.prisma.issue.findFirst({ where: { projectId, number } });
    // Backdate the SLA deadline so it is breached and unresponded.
    await ctx.prisma.issue.update({
      where: { id: issue!.id },
      data: { slaDueAt: new Date(Date.now() - 1000) },
    });

    const queue = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/desk/tickets`,
      headers: bearer(member.accessToken),
    });
    expect(queue.json()).toMatchObject({
      items: [expect.objectContaining({ number, slaBreached: true, responded: false })],
    });
    const stamped = await ctx.prisma.issue.findUnique({ where: { id: issue!.id } });
    expect(stamped!.slaBreachedAt).not.toBeNull();

    const outsiderQueue = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/desk/tickets`,
      headers: bearer(outsider.accessToken),
    });
    expect(outsiderQueue.statusCode).toBe(404);
  });

  it("portal info is public and hides disabled desks", async () => {
    await setupDesk();
    const info = await ctx.app.inject({ method: "GET", url: "/api/v1/portal/support" });
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ slug: "support", requestTypes: [expect.objectContaining({ name: "Bug report" })] });

    await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/desk`,
      headers: bearer(owner.accessToken),
      payload: { enabled: false },
    });
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/portal/support" })).statusCode).toBe(404);
  });
});
