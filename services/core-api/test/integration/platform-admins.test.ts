import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  makeTestApp,
  resetDb,
  TEST_TOKENS,
  type TestApp,
} from "../helpers.js";

const ROOT = "/internal/v1/platform-admins";
const PW = "platform-admin-pass-1";

describe("platform-admin identities (slice 2b)", () => {
  let ctx: TestApp;
  const token = TEST_TOKENS.adminInternalToken;

  beforeEach(async () => {
    ctx = await makeTestApp({ envOverrides: { ADMIN_INTERNAL_TOKEN: token } });
    await resetDb(ctx.prisma);
  });

  afterEach(async () => {
    await ctx.close();
  });

  const call = (
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: Record<string, unknown>,
    tok: string = token,
  ) =>
    ctx.app.inject({
      method,
      url: path,
      headers: { "x-internal-token": tok },
      payload: body,
    });

  const createAdmin = async (
    username: string,
    role: string,
    actor: { adminId: string | null; username: string } = { adminId: null, username: "bootstrap" },
    password = PW,
  ) => {
    const res = await call("POST", ROOT, { actor, username, password, role });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; username: string; role: string };
  };

  it("verify: success returns id/role and stamps lastLoginAt; wrong password and unknown user both 401", async () => {
    const admin = await createAdmin("alice", "operator");
    const ok = await call("POST", `${ROOT}/auth/verify`, { username: "alice", password: PW });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ admin: { id: admin.id, username: "alice", role: "operator" } });
    const list = await call("GET", ROOT);
    expect((list.json() as { items: Array<{ lastLoginAt: string | null }> }).items[0]?.lastLoginAt).not.toBeNull();

    expect(
      (await call("POST", `${ROOT}/auth/verify`, { username: "alice", password: "wrong-password-1" })).statusCode,
    ).toBe(401);
    expect(
      (await call("POST", `${ROOT}/auth/verify`, { username: "mallory", password: PW })).statusCode,
    ).toBe(401);
  });

  it("list/create never leak password hashes; duplicate username 409; short password 400", async () => {
    await createAdmin("bob", "viewer");
    const list = await call("GET", ROOT);
    const body = JSON.stringify(list.json());
    expect(body).not.toContain("passwordHash");
    expect(body).not.toContain("$argon2id$");

    const dup = await call("POST", ROOT, {
      actor: { username: "bootstrap" },
      username: "bob",
      password: PW,
      role: "viewer",
    });
    expect(dup.statusCode).toBe(409);

    const short = await call("POST", ROOT, {
      actor: { username: "bootstrap" },
      username: "carol",
      password: "short",
      role: "viewer",
    });
    expect(short.statusCode).toBe(400);

    const badName = await call("POST", ROOT, {
      actor: { username: "bootstrap" },
      username: "Carol!",
      password: PW,
    });
    expect(badName.statusCode).toBe(400);
  });

  it("requires the admin internal token on every route", async () => {
    await createAdmin("dave", "viewer");
    expect((await call("GET", ROOT, undefined, "nope")).statusCode).toBe(401);
    expect(
      (await call("POST", `${ROOT}/auth/verify`, { username: "dave", password: PW }, "nope")).statusCode,
    ).toBe(401);
    expect(
      (await call("POST", `${ROOT}/audit`, { actorUsername: "x", action: "job.retry" }, "nope")).statusCode,
    ).toBe(401);
  });

  it("disabling blocks verify (uniform 401); re-enable restores it", async () => {
    const admin = await createAdmin("erin", "operator");
    const actor = { adminId: admin.id, username: "erin" };
    // Self-disable is refused; disable via a second admin instead.
    const self = await call("PATCH", `${ROOT}/${admin.id}`, { actor, disabled: true });
    expect(self.statusCode).toBe(409);

    const other = await createAdmin("frank", "platform_admin");
    const off = await call("PATCH", `${ROOT}/${admin.id}`, {
      actor: { adminId: other.id, username: "frank" },
      disabled: true,
    });
    expect(off.statusCode).toBe(200);
    expect(
      (await call("POST", `${ROOT}/auth/verify`, { username: "erin", password: PW })).statusCode,
    ).toBe(401);

    const on = await call("PATCH", `${ROOT}/${admin.id}`, {
      actor: { adminId: other.id, username: "frank" },
      disabled: false,
    });
    expect(on.json()).toMatchObject({ disabledAt: null });
    expect(
      (await call("POST", `${ROOT}/auth/verify`, { username: "erin", password: PW })).statusCode,
    ).toBe(200);
  });

  it("last platform_admin cannot be demoted or disabled (409, transactional)", async () => {
    const root = await createAdmin("root", "platform_admin");
    const actor = { adminId: null, username: "bootstrap" };
    expect(
      (await call("PATCH", `${ROOT}/${root.id}`, { actor, role: "operator" })).statusCode,
    ).toBe(409);
    expect(
      (await call("PATCH", `${ROOT}/${root.id}`, { actor, disabled: true })).statusCode,
    ).toBe(409);

    // With a second platform_admin the demotion goes through.
    await createAdmin("root2", "platform_admin");
    const ok = await call("PATCH", `${ROOT}/${root.id}`, { actor, role: "operator" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ role: "operator" });
  });

  it("audit: management changes and BFF mutations are recorded and listed newest-first", async () => {
    const admin = await createAdmin("gina", "operator");
    const mutation = await call("POST", `${ROOT}/audit`, {
      actorAdminId: admin.id,
      actorUsername: "gina",
      action: "job.retry",
      targetType: "job",
      targetId: "job-42",
      metadata: { outcome: "ok" },
    });
    expect(mutation.statusCode).toBe(201);

    const list = await call("GET", `${ROOT}/audit`);
    expect(list.statusCode).toBe(200);
    const items = (list.json() as {
      items: Array<{ action: string; actorUsername: string; targetId: string | null }>;
    }).items;
    expect(items[0]).toMatchObject({ action: "job.retry", actorUsername: "gina", targetId: "job-42" });
    expect(items.map((i) => i.action)).toContain("platform_admin.created");

    const bad = await call("POST", `${ROOT}/audit`, {
      actorUsername: "gina",
      action: "Job Retry!",
    });
    expect(bad.statusCode).toBe(400);
  });
});
