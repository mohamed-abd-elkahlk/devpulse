import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addMember,
  bearer,
  makeProject,
  makeTestApp,
  registerUser,
  resetDb,
  type TestApp,
} from "../helpers.js";

let ctx: TestApp;

beforeAll(async () => {
  ctx = await makeTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  await ctx.publisherClient.flushDb();
  ctx.events.length = 0;
});

describe("framework body-parser errors are 400, never 500", () => {
  it("malformed JSON and empty JSON bodies return 400 VALIDATION_ERROR", async () => {
    const owner = await registerUser(ctx.app, "badjson@example.com");
    const project = await makeProject(ctx.app, owner);

    const malformed = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/issues`,
      headers: { ...bearer(owner.accessToken), "content-type": "application/json" },
      payload: "{oops",
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });

    const issue = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "vote target" },
    });
    const issueId = (issue.json() as { id: string }).id;
    const emptyBody = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issueId}/vote`,
      headers: { ...bearer(owner.accessToken), "content-type": "application/json" },
      payload: "",
    });
    expect(emptyBody.statusCode).toBe(400);
  });
});

describe("rate limit toggle (load-test escape hatch)", () => {
  it("enabled limits login bursts at 5/min; disabled (config) never 429s", async () => {
    // Enabled: fresh app with rate limiting on (helpers default it off).
    const limited = await makeTestApp({ rateLimitEnabled: true });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 7; i++) {
        const res = await limited.app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          payload: { email: "burst@example.com", password: "wrong-password-123" },
        });
        statuses.push(res.statusCode);
      }
      expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429]);
    } finally {
      await limited.close();
    }
    // Disabled (the shared suite app): same burst never 429s.
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const res = await ctx.app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "burst2@example.com", password: "wrong-password-123" },
      });
      statuses.push(res.statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 401, 401]);
  });
});

describe("request correlation (CONTRACTS §7)", () => {
  it("echoes x-request-id, stamps WS events and job payloads from the inbound header", async () => {
    const owner = await registerUser(ctx.app, "trace-owner@example.com");
    const member = await registerUser(ctx.app, "trace-member@example.com");
    const project = await makeProject(ctx.app, owner);
    await addMember(ctx.app, owner, project.id, member.email);

    const requestId = "trace-req-12345678";
    const created = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/issues`,
      headers: { ...bearer(owner.accessToken), "x-request-id": requestId, origin: "http://localhost:3000" },
      payload: { title: "Traced issue", assigneeId: member.id },
    });
    expect(created.statusCode).toBe(201);
    expect(created.headers["x-request-id"]).toBe(requestId);

    const event = await ctx.waitForEvent("issue.created");
    expect(event.requestId).toBe(requestId);

    // The notify_user job enqueued for the assignee carries the same id.
    const jobs = await ctx.prisma.$queryRaw<Array<{ payload: { request_id?: string } }>>`
      SELECT payload FROM jobs WHERE type = 'notify_user' ORDER BY created_at DESC LIMIT 1`;
    expect(jobs[0]?.payload.request_id).toBe(requestId);
  });

  it("generates a request id when the inbound header is missing or malformed", async () => {
    const owner = await registerUser(ctx.app, "trace-owner2@example.com");
    const created = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: { ...bearer(owner.accessToken), "x-request-id": "bad id with spaces" },
    });
    expect(created.statusCode).toBe(200);
    const echoed = created.headers["x-request-id"];
    expect(typeof echoed).toBe("string");
    expect(echoed).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27,}$/);
    expect(echoed).not.toContain("bad id");
  });

  it("ws-ticket carries the POST's request id as the reqId claim", async () => {
    const owner = await registerUser(ctx.app, "trace-owner3@example.com");
    const requestId = "trace-ticket-87654321";
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: { ...bearer(owner.accessToken), "x-request-id": requestId, origin: "http://localhost:3000" },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const { ticket } = res.json() as { ticket: string };
    const claims = JSON.parse(Buffer.from(ticket.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
    expect(claims.reqId).toBe(requestId);
    expect(claims.typ).toBe("ws-ticket");
  });
});
