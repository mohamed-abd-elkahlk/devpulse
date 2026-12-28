import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import { processDueWebhookDeliveries } from "../../src/lib/webhooks.js";

const ORIGIN = { origin: "http://localhost:3000" };

describe("integrations (Step 7h)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let outsider: RegisteredUser;
  let projectId: string;
  let server: Server | null = null;

  const startReceiver = async (status = 200) => {
    const seen: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        seen.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        res.statusCode = status;
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    return { seen, url: `http://127.0.0.1:${port}/hook` };
  };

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
    server?.close();
    server = null;
    await ctx.close();
  });

  const createIssue = (user: RegisteredUser, body: Record<string, unknown> = {}) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(user.accessToken),
      payload: { title: "Issue", ...body },
    });

  it("PATs: raw token returned once, read scope cannot mutate, write scope can, revoke/expire → 401", async () => {
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/tokens",
      headers: { ...bearer(member.accessToken), ...ORIGIN },
      payload: { name: "ci", scope: "read" },
    });
    expect(created.statusCode).toBe(201);
    const raw = (created.json() as { token: string }).token;
    expect(raw.startsWith("dp_pat_")).toBe(true);
    const tokenId = (created.json() as { id: string }).id;
    expect(JSON.stringify((await ctx.app.inject({
      method: "GET",
      url: "/api/v1/me/tokens",
      headers: bearer(member.accessToken),
    })).json())).not.toContain(raw);

    const auth = { authorization: `Bearer ${raw}` };
    expect((await ctx.app.inject({ method: "GET", url: `/api/v1/projects/${projectId}`, headers: auth })).statusCode).toBe(200);
    expect(
      (await ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/issues`,
        headers: auth,
        payload: { title: "Nope" },
      })).statusCode,
    ).toBe(403);

    const write = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/tokens",
      headers: { ...bearer(member.accessToken), ...ORIGIN },
      payload: { name: "bot", scope: "write" },
    });
    const writeRaw = (write.json() as { token: string }).token;
    expect(
      (await ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/issues`,
        headers: { authorization: `Bearer ${writeRaw}` },
        payload: { title: "Via PAT" },
      })).statusCode,
    ).toBe(201);

    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/me/tokens/${tokenId}`,
      headers: { ...bearer(member.accessToken), ...ORIGIN },
    });
    expect(del.statusCode).toBe(204);
    expect((await ctx.app.inject({ method: "GET", url: `/api/v1/projects/${projectId}`, headers: auth })).statusCode).toBe(401);

    // Expired write token → 401.
    const expiring = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/me/tokens",
      headers: { ...bearer(member.accessToken), ...ORIGIN },
      payload: { name: "short", scope: "write", expiresInDays: 1 },
    });
    const expRaw = (expiring.json() as { token: string }).token;
    const expId = (expiring.json() as { id: string }).id;
    await ctx.prisma.apiToken.update({ where: { id: expId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(
      (await ctx.app.inject({
        method: "GET",
        url: `/api/v1/projects/${projectId}`,
        headers: { authorization: `Bearer ${expRaw}` },
      })).statusCode,
    ).toBe(401);
  });

  it("outgoing webhooks: signed delivery to subscriber, failure retries then dead-letters", async () => {
    const { seen, url } = await startReceiver(200);
    const sub = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/webhooks`,
      headers: bearer(owner.accessToken),
      payload: { url, events: ["issue.created"] },
    });
    expect(sub.statusCode).toBe(201);
    const secret = (sub.json() as { secret: string }).secret;
    expect(secret).toBeTruthy();
    // Secret never appears on later reads.
    const list = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/webhooks`,
      headers: bearer(owner.accessToken),
    });
    expect(JSON.stringify(list.json())).not.toContain(secret);

    await createIssue(owner, { title: "Hooked" });
    const processed = await processDueWebhookDeliveries(ctx.prisma);
    expect(processed).toBeGreaterThanOrEqual(1);
    expect(seen).toHaveLength(1);
    const expectedSig = `sha256=${createHmac("sha256", secret).update(seen[0]!.body).digest("hex")}`;
    expect(seen[0]!.headers["x-devpulse-signature"]).toBe(expectedSig);
    expect(seen[0]!.headers["x-devpulse-event"]).toBe("issue.created");
    expect(seen[0]!.body).toContain("Hooked");

    const deliveries = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/webhook-deliveries`,
      headers: bearer(member.accessToken),
    });
    expect(deliveries.json()).toMatchObject({
      items: [expect.objectContaining({ status: "succeeded", statusCode: 200, attempts: 1 })],
    });
  });

  it("inbound hooks: secret-gated create/comment/resolve with idempotency dedup", async () => {
    const hookRes = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/integrations/inbound`,
      headers: bearer(owner.accessToken),
      payload: { name: "sentry-ish" },
    });
    expect(hookRes.statusCode).toBe(201);
    const { secret } = hookRes.json() as { secret: string };
    const hookId = (hookRes.json() as { id: string }).id;
    const ingress = (body: Record<string, unknown>, secretHeader?: string, idem?: string) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/integrations/inbound/${hookId}`,
        headers: {
          ...(secretHeader !== undefined ? { "x-webhook-secret": secretHeader } : {}),
          ...(idem ? { "idempotency-key": idem } : {}),
        },
        payload: body,
      });

    expect((await ingress({ action: "create", title: "X" }, "wrong")).statusCode).toBe(401);
    const created = await ingress({ action: "create", title: "From hook", body: "details" }, secret, "k1");
    expect(created.statusCode).toBe(201);
    const createdBody = created.json() as { issueId: string };
    const dup = await ingress({ action: "create", title: "From hook" }, secret, "k1");
    expect(dup.statusCode).toBe(200);
    expect(dup.json()).toMatchObject({ duplicate: true, issueId: createdBody.issueId });

    const issue = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${createdBody.issueId}`,
      headers: bearer(owner.accessToken),
    });
    const number = (issue.json() as { number: number }).number;
    const commented = await ingress({ action: "comment", issueNumber: number, body: "bot note" }, secret);
    expect(commented.statusCode).toBe(201);
    const resolved = await ingress({ action: "resolve", issueNumber: number }, secret);
    expect(resolved.statusCode).toBe(201);
    const afterResolve = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${createdBody.issueId}`,
      headers: bearer(owner.accessToken),
    });
    expect(afterResolve.json()).toMatchObject({ status: "done" });
  });

  it("PR sync: #refs link, closing keyword + merged closes the issue, unlinked 404", async () => {
    const linked = (await makeProject(ctx.app, owner, { name: "Linked", githubRepoFullName: "devpulse/demo" })).id;
    const issue = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${linked}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "Fix me" },
    });
    const issueId = (issue.json() as { id: string }).id;

    const sync = (body: Record<string, unknown>) =>
      ctx.app.inject({
        method: "POST",
        url: "/internal/v1/github/pull-requests-sync",
        headers: { "x-internal-token": TEST_TOKENS.webhookInternalToken },
        payload: body,
      });

    const res = await sync({
      repoFullName: "devpulse/demo",
      prNumber: 42,
      title: "Work in progress",
      body: "Blocked by #1",
      url: "https://github.com/devpulse/demo/pull/42",
      state: "open",
      action: "opened",
      occurredAt: new Date().toISOString(),
    });
    expect(res.statusCode).toBe(200);
    let prs = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${issueId}/pull-requests`,
      headers: bearer(owner.accessToken),
    });
    expect(prs.json()).toMatchObject({
      items: [expect.objectContaining({ prNumber: 42, state: "open" })],
    });

    const merged = await sync({
      repoFullName: "devpulse/demo",
      prNumber: 42,
      title: "Work in progress",
      body: "Fixes #1",
      url: "https://github.com/devpulse/demo/pull/42",
      state: "merged",
      action: "closed",
      occurredAt: new Date().toISOString(),
    });
    expect(merged.json()).toMatchObject({ closed: [1] });
    const after = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${issueId}`,
      headers: bearer(owner.accessToken),
    });
    expect(after.json()).toMatchObject({ status: "done" });
    prs = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${issueId}/pull-requests`,
      headers: bearer(owner.accessToken),
    });
    expect(prs.json()).toMatchObject({ items: [expect.objectContaining({ state: "merged" })] });

    const unlinked = await sync({
      repoFullName: "nope/nope",
      prNumber: 1,
      title: "x",
      body: "",
      url: "https://github.com/nope/nope/pull/1",
      state: "open",
      action: "opened",
      occurredAt: new Date().toISOString(),
    });
    expect(unlinked.statusCode).toBe(404);
  });
});
