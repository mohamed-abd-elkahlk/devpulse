import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

const GH_SECRET = "test-gh-secret-for-signing";
let ctx: TestApp;
let owner: RegisteredUser;
let fakeWebhook: Server;
let webhookUrl: string;
let captured: { signature?: string; delivery?: string; body: Buffer } | null = null;

beforeAll(async () => {
  fakeWebhook = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      captured = {
        signature: req.headers["x-hub-signature-256"] as string | undefined,
        delivery: req.headers["x-github-delivery"] as string | undefined,
        body: Buffer.concat(chunks),
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "processed" }));
    });
  });
  await new Promise<void>((resolve) => fakeWebhook.listen(0, "127.0.0.1", resolve));
  const address = fakeWebhook.address();
  if (!address || typeof address === "string") throw new Error("fake webhook has no address");
  webhookUrl = `http://127.0.0.1:${address.port}`;

  ctx = await makeTestApp({
    envOverrides: { WEBHOOK_API_URL: webhookUrl, GITHUB_WEBHOOK_SECRET: GH_SECRET },
  });
});
afterAll(async () => {
  await ctx.close();
  await new Promise<void>((resolve) => fakeWebhook.close(() => resolve()));
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  await ctx.publisherClient.flushDb();
  ctx.events.length = 0;
  captured = null;
  owner = await registerUser(ctx.app, "test-event-owner@example.com");
});

describe("github test-event (Settings button)", () => {
  it("signs a synthetic delivery through the real ingress shape", async () => {
    const project = await makeProject(ctx.app, owner, {
      githubRepoFullName: "devpulse/demo-test",
    });
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/github/test-event`,
      headers: bearer(owner.accessToken),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "processed" });

    expect(captured).not.toBeNull();
    const expected = `sha256=${createHmac("sha256", GH_SECRET).update(captured!.body).digest("hex")}`;
    expect(captured!.signature).toBe(expected);
    expect(captured!.delivery).toMatch(/^settings-test-/);
    const payload = JSON.parse(captured!.body.toString()) as {
      repository: { full_name: string };
      issue: { title: string };
    };
    expect(payload.repository.full_name).toBe("devpulse/demo-test");
    expect(payload.issue.title).toContain("Test delivery");
  });

  it("409s when no repository is linked", async () => {
    const project = await makeProject(ctx.app, owner);
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/github/test-event`,
      headers: bearer(owner.accessToken),
    });
    expect(res.statusCode).toBe(409);
    expect(captured).toBeNull();
  });

  it("is owner-only (member 403)", async () => {
    const mate = await registerUser(ctx.app, "test-event-mate@example.com");
    const project = await makeProject(ctx.app, owner, {
      githubRepoFullName: "devpulse/demo-test-2",
    });
    await addMember(ctx.app, owner, project.id, mate.email);
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/github/test-event`,
      headers: bearer(mate.accessToken),
    });
    expect(res.statusCode).toBe(403);
    expect(captured).toBeNull();
  });

  it("500s with a clear message when the secret is not configured", async () => {
    const bare = await makeTestApp({
      envOverrides: { WEBHOOK_API_URL: webhookUrl, GITHUB_WEBHOOK_SECRET: "" },
    });
    try {
      const bareOwner = await registerUser(bare.app, "bare-owner@example.com");
      const project = await makeProject(bare.app, bareOwner, {
        githubRepoFullName: "devpulse/demo-test-3",
      });
      const res = await bare.app.inject({
        method: "POST",
        url: `/api/v1/projects/${project.id}/github/test-event`,
        headers: bearer(bareOwner.accessToken),
      });
      expect(res.statusCode).toBe(500);
      expect(res.json().error.message).toContain("not configured");
    } finally {
      await bare.close();
    }
  });
});
