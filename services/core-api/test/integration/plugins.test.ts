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

const MANIFEST = {
  name: "Syncer",
  version: "1.2.0",
  description: "Mirrors issues out",
  webhookUrl: "https://hooks.example.com/devpulse",
  events: ["issue.created", "comment.created"],
  permissions: ["issues:read", "issues:write", "comments:write"],
  panels: [{ key: "context", title: "External context", placement: "issue_sidebar", url: "https://hooks.example.com/panel" }],
};

describe("plugins (backlog #6)", () => {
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
    otherProjectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
  });

  afterEach(async () => {
    await ctx.close();
  });

  const install = (user: RegisteredUser, manifest: Record<string, unknown> = MANIFEST) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/plugins`,
      headers: bearer(user.accessToken),
      payload: manifest,
    });

  const makePlugin = async () => {
    const res = await install(owner);
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; secret: string; subscriptionId: string | null };
  };

  const makeToken = async (pluginId: string, scopes: string[]) => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/plugins/${pluginId}/tokens`,
      headers: bearer(owner.accessToken),
      payload: { name: "test-token", scopes },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; token: string };
  };

  it("manifest is strict: code fields, bad version, events without url all 400; member cannot install", async () => {
    expect((await install(owner, { ...MANIFEST, code: "evil()" })).statusCode).toBe(400);
    expect((await install(owner, { ...MANIFEST, entry: "index.js" })).statusCode).toBe(400);
    expect((await install(owner, { ...MANIFEST, version: "v1" })).statusCode).toBe(400);
    expect((await install(owner, { ...MANIFEST, webhookUrl: null })).statusCode).toBe(400);
    expect((await install(owner, { ...MANIFEST, permissions: ["admin:all"] })).statusCode).toBe(400);
    expect((await install(member)).statusCode).toBe(403);
    expect((await install(outsider)).statusCode).toBe(404);
  });

  it("install mirrors a webhook subscription; secret shown once and never in lists; deliveries enqueue", async () => {
    const plugin = await makePlugin();
    expect(plugin.secret).toBeTruthy();
    expect(plugin.subscriptionId).toBeTruthy();
    const sub = await ctx.prisma.webhookSubscription.findUnique({ where: { id: plugin.subscriptionId! } });
    expect(sub).toMatchObject({ url: MANIFEST.webhookUrl, secret: plugin.secret, enabled: true });
    expect(sub!.events).toEqual(MANIFEST.events);

    const list = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/plugins`,
      headers: bearer(member.accessToken),
    });
    expect(JSON.stringify(list.json())).not.toContain(plugin.secret);
    expect(list.json()).toMatchObject({ items: [expect.objectContaining({ name: "Syncer", panels: MANIFEST.panels })] });

    // Creating an issue enqueues a signed-pipeline delivery for the plugin mirror.
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "Plugin-visible issue" },
    });
    const deliveries = await ctx.prisma.webhookDelivery.findMany({ where: { subscriptionId: plugin.subscriptionId! } });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ eventType: "issue.created", status: "queued" });
  });

  it("tokens cannot exceed manifest permissions; read-only token reads but cannot write", async () => {
    const plugin = await makePlugin();
    const escalated = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/plugins/${plugin.id}/tokens`,
      headers: bearer(owner.accessToken),
      payload: { name: "too-much", scopes: ["projects:read"] },
    });
    expect(escalated.statusCode).toBe(400);

    const { token } = await makeToken(plugin.id, ["issues:read"]);
    const read = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(token),
    });
    expect(read.statusCode).toBe(200);
    const write = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(token),
      payload: { title: "should fail" },
    });
    expect(write.statusCode).toBe(403);
  });

  it("write+comment scoped token acts as issuer inside its project only", async () => {
    const plugin = await makePlugin();
    const { token } = await makeToken(plugin.id, ["issues:read", "issues:write", "comments:write"]);
    const created = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(token),
      payload: { title: "Created by plugin" },
    });
    expect(created.statusCode).toBe(201);
    const issueId = (created.json() as { id: string }).id;
    // Reporter is the issuing user (owner in this setup).
    expect((created.json() as { reporterId: string | null }).reporterId).toBe(owner.id);

    const comment = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issueId}/comments`,
      headers: bearer(token),
      payload: { body: "Plugin note" },
    });
    expect(comment.statusCode).toBe(201);

    // Other project (owner also member there, but plugin is pinned) → 403.
    const otherList = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${otherProjectId}/issues`,
      headers: bearer(token),
    });
    expect(otherList.statusCode).toBe(403);
    // Non-issue mutations (e.g. project settings) → 403 even with write scopes.
    const settings = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}`,
      headers: bearer(token),
      payload: { name: "Hijacked" },
    });
    expect(settings.statusCode).toBe(403);
  });

  it("revoked, expired, and disabled-plugin tokens are rejected; rotate-secret resyncs subscription", async () => {
    const plugin = await makePlugin();
    const { id: tokenId, token } = await makeToken(plugin.id, ["issues:read"]);
    const revoke = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/plugins/${plugin.id}/tokens/${tokenId}`,
      headers: bearer(owner.accessToken),
    });
    expect(revoke.statusCode).toBe(204);
    expect((await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(token),
    })).statusCode).toBe(401);

    const second = await makeToken(plugin.id, ["issues:read", "issues:write"]);
    await ctx.prisma.pluginToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(second.token),
    })).statusCode).toBe(401);

    const rotated = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/plugins/${plugin.id}/rotate-secret`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(rotated.statusCode).toBe(200);
    const newSecret = (rotated.json() as { secret: string }).secret;
    expect(newSecret).toBeTruthy();
    expect(newSecret).not.toBe(plugin.secret);
    const sub = await ctx.prisma.webhookSubscription.findUnique({ where: { id: plugin.subscriptionId! } });
    expect(sub!.secret).toBe(newSecret);

    // Disabling the plugin kills its tokens.
    await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/plugins/${plugin.id}`,
      headers: bearer(owner.accessToken),
      payload: { enabled: false },
    });
    const third = await makeToken(plugin.id, ["issues:read"]);
    expect((await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(third.token),
    })).statusCode).toBe(403);
  });

  it("deleting a plugin removes its mirror subscription and tokens", async () => {
    const plugin = await makePlugin();
    const { token } = await makeToken(plugin.id, ["issues:read"]);
    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/plugins/${plugin.id}`,
      headers: bearer(owner.accessToken),
    });
    expect(del.statusCode).toBe(204);
    expect(await ctx.prisma.webhookSubscription.findUnique({ where: { id: plugin.subscriptionId! } })).toBeNull();
    expect((await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(token),
    })).statusCode).toBe(401);
  });
});
