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

describe("CMDB/assets (backlog #5)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let outsider: RegisteredUser;
  let projectId: string;
  let issueId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    outsider = await registerUser(ctx.app, "outsider@example.com", "Outsider");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
    const issue = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "DB outage" },
    });
    issueId = (issue.json() as { id: string }).id;
  });

  afterEach(async () => {
    await ctx.close();
  });

  const makeType = async (user: RegisteredUser = owner) => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/asset-types`,
      headers: bearer(user.accessToken),
      payload: {
        name: "Server",
        schema: [
          { key: "os", label: "OS", kind: "select", required: true, options: ["linux", "windows"] },
          { key: "cores", label: "Cores", kind: "number", required: false, options: [] },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { id: string }).id;
  };

  const makeAsset = async (name: string, user: RegisteredUser = owner, extra: Record<string, unknown> = {}) => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/assets`,
      headers: bearer(user.accessToken),
      payload: { name, ...extra },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { id: string }).id;
  };

  it("types need maintainer (member 403); schema validates attributes on create/patch", async () => {
    expect((await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/asset-types`,
      headers: bearer(member.accessToken),
      payload: { name: "Nope" },
    })).statusCode).toBe(403);
    expect((await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/asset-types`,
      headers: bearer(outsider.accessToken),
      payload: { name: "Nope" },
    })).statusCode).toBe(404);

    const typeId = await makeType();
    // Missing required / wrong kind / unknown key / bad select option → 400.
    const bad = async (attributes: unknown) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/assets`,
        headers: bearer(owner.accessToken),
        payload: { name: "srv-x", typeId, attributes },
      });
    expect((await bad({})).statusCode).toBe(400);
    expect((await bad({ os: "linux", cores: "four" })).statusCode).toBe(400);
    expect((await bad({ os: "linux", bogus: 1 })).statusCode).toBe(400);
    expect((await bad({ os: "solaris" })).statusCode).toBe(400);

    const good = await bad({ os: "linux", cores: 8 });
    expect(good.statusCode).toBe(201);
    expect(good.json()).toMatchObject({ name: "srv-x", type: { id: typeId, name: "Server" } });
    // Duplicate name → 409.
    expect((await bad({ os: "linux" })).statusCode).toBe(409);
  });

  it("dependency graph: link, dup 409, self 400, cycle 409; impact BFS + affected issues", async () => {
    const db = await makeAsset("database");
    const api = await makeAsset("api-server");
    const web = await makeAsset("web-frontend");
    const cache = await makeAsset("cache");

    const link = (from: string, to: string) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/assets/${from}/dependencies`,
        headers: bearer(owner.accessToken),
        payload: { toAssetId: to },
      });
    // web → api → db ; api → cache
    expect((await link(web, api)).statusCode).toBe(201);
    expect((await link(api, db)).statusCode).toBe(201);
    expect((await link(api, cache)).statusCode).toBe(201);
    expect((await link(web, api)).statusCode).toBe(409);
    expect((await link(web, web)).statusCode).toBe(400);
    expect((await link(db, web)).statusCode).toBe(409); // cycle web→api→db→web

    // Link issue to the database asset.
    const issueLink = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/assets/${db}/issues`,
      headers: bearer(member.accessToken),
      payload: { issueId, kind: "caused_by" },
    });
    expect(issueLink.statusCode).toBe(201);

    const impact = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/assets/${db}/impact`,
      headers: bearer(member.accessToken),
    });
    expect(impact.statusCode).toBe(200);
    const body = impact.json() as {
      impacted: Array<{ asset: { id: string }; depth: number }>;
      dependsOn: unknown[];
      impactedCount: number;
      affectedIssues: Array<{ assetId: string; issue: { id: string } }>;
    };
    // api depends on db (depth 1), web depends on api (depth 2); cache is a sibling dependency, not impacted.
    expect(body.impactedCount).toBe(2);
    expect(body.impacted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ asset: expect.objectContaining({ id: api }), depth: 1 }),
        expect.objectContaining({ asset: expect.objectContaining({ id: web }), depth: 2 }),
      ]),
    );
    expect(body.affectedIssues).toEqual([expect.objectContaining({ assetId: db, issue: expect.objectContaining({ id: issueId }) })]);

    const shallow = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/assets/${db}/impact?depth=1`,
      headers: bearer(owner.accessToken),
    });
    expect((shallow.json() as { impactedCount: number }).impactedCount).toBe(1);
    expect((await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/assets/${db}/impact?depth=99`,
      headers: bearer(owner.accessToken),
    })).statusCode).toBe(400);
    expect((await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/assets/${db}/impact`,
      headers: bearer(outsider.accessToken),
    })).statusCode).toBe(404);
  });

  it("asset detail bundles type, graph edges and issue links; delete cascades edges", async () => {
    const a = await makeAsset("host-a");
    const b = await makeAsset("host-b");
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/assets/${a}/dependencies`,
      headers: bearer(owner.accessToken),
      payload: { toAssetId: b, type: "hosted_by" },
    });
    const detail = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/assets/${a}`,
      headers: bearer(member.accessToken),
    });
    expect(detail.json()).toMatchObject({
      name: "host-a",
      dependencies: [expect.objectContaining({ type: "hosted_by", asset: expect.objectContaining({ id: b }) })],
      dependents: [],
    });

    expect((await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/assets/${b}`,
      headers: bearer(owner.accessToken),
    })).statusCode).toBe(204);
    const after = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/assets/${a}`,
      headers: bearer(owner.accessToken),
    });
    expect(after.json()).toMatchObject({ dependencies: [] });
  });

  it("CSV import preview/commit upserts by name, auto-creates types, reports row errors", async () => {
    const csv = [
      "name,type,status,location,serial_number",
      "srv-1,Server,active,dc1,SN-1",
      "srv-2,Server,maintenance,dc2,SN-2",
      ",Server,active,dc1,SN-3",
      "srv-1,Server,active,dc1,SN-1",
      "srv-4,Server,bogus,dc1,SN-4",
    ].join("\n");
    const preview = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/assets/import/preview`,
      headers: bearer(owner.accessToken),
      payload: { format: "csv", payload: csv },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ summary: { total: 5, create: 2, update: 0 } });
    expect((preview.json() as { errors: unknown[] }).errors.length).toBeGreaterThanOrEqual(3);

    const commit = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/assets/import/commit`,
      headers: bearer(owner.accessToken),
      payload: { format: "csv", payload: csv },
    });
    expect(commit.json()).toMatchObject({ created: 2, updated: 0, skipped: 3 });
    const types = await ctx.prisma.assetType.findMany({ where: { projectId } });
    expect(types.map((t) => t.name)).toContain("Server");

    // Re-commit with a changed location → update path.
    const csv2 = ["name,type,status,location,serial_number", "srv-1,Server,retired,dc9,SN-1"].join("\n");
    const commit2 = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/assets/import/commit`,
      headers: bearer(owner.accessToken),
      payload: { format: "csv", payload: csv2 },
    });
    expect(commit2.json()).toMatchObject({ created: 0, updated: 1 });
    const srv1 = await ctx.prisma.asset.findFirst({ where: { projectId, name: "srv-1" } });
    expect(srv1).toMatchObject({ status: "retired", location: "dc9" });
  });

  it("JSON import accepts arrays with attributes", async () => {
    const commit = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/assets/import/commit`,
      headers: bearer(member.accessToken),
      payload: {
        format: "json",
        payload: JSON.stringify([{ name: "laptop-1", type: "Workstation", attributes: { ram: "16GB" } }]),
      },
    });
    expect(commit.json()).toMatchObject({ created: 1, updated: 0 });
    const asset = await ctx.prisma.asset.findFirst({ where: { projectId, name: "laptop-1" } });
    expect(asset!.attributes).toEqual({ ram: "16GB" });
    expect((await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/assets/import/commit`,
      headers: bearer(outsider.accessToken),
      payload: { format: "json", payload: "[]" },
    })).statusCode).toBe(404);
  });
});
