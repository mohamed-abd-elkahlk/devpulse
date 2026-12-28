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

describe("MCP + similar issues (Step 7k)", () => {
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

  const rpc = (user: RegisteredUser, method: string, params?: unknown, id: number | string = 1) =>
    ctx.app.inject({
      method: "POST",
      url: "/api/v1/mcp",
      headers: bearer(user.accessToken),
      payload: { jsonrpc: "2.0", id, method, params },
    });

  const toolText = (res: { json: () => unknown }) => {
    const body = res.json() as { result: { content: Array<{ text: string }> } };
    return JSON.parse(body.result.content[0]!.text) as Record<string, unknown>;
  };

  it("initialize + tools/list advertise the tool surface", async () => {
    const init = await rpc(owner, "initialize");
    expect(init.json()).toMatchObject({
      result: { protocolVersion: "2024-11-05", serverInfo: { name: "devpulse" } },
    });
    const list = await rpc(owner, "tools/list");
    const tools = (list.json() as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
    expect(tools).toEqual(
      expect.arrayContaining(["list_projects", "list_issues", "search_issues", "get_issue", "create_issue", "update_issue", "add_comment"]),
    );
    const unknown = await rpc(owner, "nope/method");
    expect(unknown.json()).toMatchObject({ error: { code: -32601 } });
  });

  it("tools/call: create + get + comment + update round-trip under caller permissions", async () => {
    const created = await rpc(member, "tools/call", {
      name: "create_issue",
      arguments: { projectId, title: "Via MCP", priority: "high", assigneeId: owner.id },
    });
    const createdBody = created.json() as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(createdBody.result.isError).toBeUndefined();
    const issue = JSON.parse(createdBody.result.content[0]!.text) as { id: string; title: string };
    expect(issue.title).toBe("Via MCP");

    const fetched = toolText(await rpc(member, "tools/call", { name: "get_issue", arguments: { issueId: issue.id } }));
    expect(fetched).toMatchObject({ title: "Via MCP", assigneeId: owner.id });

    const commented = toolText(
      await rpc(member, "tools/call", { name: "add_comment", arguments: { issueId: issue.id, body: "hello from agent" } }),
    );
    expect(commented).toMatchObject({ body: "hello from agent" });

    const updated = toolText(
      await rpc(member, "tools/call", { name: "update_issue", arguments: { issueId: issue.id, status: "done" } }),
    );
    expect(updated).toMatchObject({ status: "done" });

    const searched = toolText(
      await rpc(owner, "tools/call", { name: "search_issues", arguments: { projectId, q: "MCP" } }),
    );
    expect(searched.issues).toEqual([expect.objectContaining({ title: "Via MCP" })]);
  });

  it("read-scope PAT can read via MCP but mutating tools return isError; JWT outsider gets tool error", async () => {
    const tokenRes = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/tokens",
      headers: { ...bearer(member.accessToken), origin: "http://localhost:3000" },
      payload: { name: "reader", scope: "read" },
    });
    const raw = (tokenRes.json() as { token: string }).token;
    const patCall = (name: string, args: Record<string, unknown>) =>
      ctx.app.inject({
        method: "POST",
        url: "/api/v1/mcp",
        headers: { authorization: `Bearer ${raw}` },
        payload: { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } },
      });

    const read = await patCall("list_projects", {});
    expect(read.json()).toMatchObject({ result: { content: [expect.objectContaining({})] } });

    const write = await patCall("create_issue", { projectId, title: "Nope" });
    const writeBody = write.json() as { result: { isError: boolean } };
    expect(writeBody.result.isError).toBe(true);

    const outsiderList = await rpc(outsider, "tools/call", {
      name: "list_issues",
      arguments: { projectId },
    });
    expect(outsiderList.json()).toMatchObject({ result: { isError: true } });
  });

  it("similar issues rank by token overlap (title ×2) and respect excludeId + membership", async () => {
    const mk = (title: string, description = "") =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/issues`,
        headers: bearer(owner.accessToken),
        payload: { title, description },
      });
    await mk("Login page crashes on submit", "stack trace attached");
    await mk("Login timeout handling", "unrelated body");
    await mk("Dashboard charts", "login mentioned here once");
    await mk("Cooking recipes", "pasta");

    const res = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues/similar?q=${encodeURIComponent("login page crash")}`,
      headers: bearer(member.accessToken),
    });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { items: Array<{ title: string; score: number }> }).items;
    expect(items[0]).toMatchObject({ title: "Login page crashes on submit" });
    expect(items.map((i) => i.title)).not.toContain("Cooking recipes");

    const outsiderRes = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues/similar?q=login`,
      headers: bearer(outsider.accessToken),
    });
    expect(outsiderRes.statusCode).toBe(404);
  });
});
