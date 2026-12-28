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
import { processDueDigests } from "../../src/lib/digest.js";

describe("notification preferences + digests (Step 7l)", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let projectId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
  });

  afterEach(async () => {
    await ctx.close();
  });

  const setPrefs = (user: RegisteredUser, notificationPrefs: Record<string, unknown>) =>
    ctx.app.inject({
      method: "PATCH",
      url: "/api/v1/me/profile",
      headers: bearer(user.accessToken),
      payload: { notificationPrefs },
    });

  const createAssigned = () =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(owner.accessToken),
      payload: { title: "Assigned to member", assigneeId: member.id },
    });

  const jobsOfType = async (type: string) =>
    (await ctx.prisma.$queryRawUnsafe(
      `SELECT payload FROM jobs WHERE type = '${type}' ORDER BY created_at DESC`,
    )) as Array<{ payload: { to?: string } }>;

  it("assigned=false suppresses both inbox row and email job", async () => {
    const patched = await setPrefs(member, { assigned: false });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ notificationPrefs: { assigned: false } });

    await createAssigned();
    const inbox = await ctx.prisma.notification.findMany({ where: { userId: member.id } });
    expect(inbox).toHaveLength(0);
    const emails = (await jobsOfType("notify_user")).filter((j) => j.payload.to === "member@example.com");
    expect(emails).toHaveLength(0);
  });

  it("quiet hours suppress email but keep the inbox row", async () => {
    // Window covering the current UTC hour (member tz forced to UTC via prefs flow below).
    await ctx.app.inject({
      method: "PATCH",
      url: "/api/v1/me/profile",
      headers: bearer(member.accessToken),
      payload: { timezone: "UTC" },
    });
    const now = new Date();
    const fmt = (d: Date) =>
      `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
    const start = fmt(new Date(now.getTime() - 60 * 60 * 1000));
    const end = fmt(new Date(now.getTime() + 60 * 60 * 1000));
    await setPrefs(member, { quietStart: start, quietEnd: end });

    await createAssigned();
    const inbox = await ctx.prisma.notification.findMany({ where: { userId: member.id } });
    expect(inbox).toHaveLength(1); // inbox kept
    const emails = (await jobsOfType("notify_user")).filter((j) => j.payload.to === "member@example.com");
    expect(emails).toHaveLength(0); // email suppressed by quiet hours
  });

  it("prefs merge instead of replacing; invalid quiet time → 400", async () => {
    await setPrefs(member, { assigned: false });
    const merged = await setPrefs(member, { digest: "daily" });
    expect(merged.json()).toMatchObject({
      notificationPrefs: { assigned: false, digest: "daily" },
    });
    expect((await setPrefs(member, { quietStart: "25:00" })).statusCode).toBe(400);
    expect((await setPrefs(member, { bogus: true })).statusCode).toBe(400);
  });

  it("daily digest emails unread once per local day slot", async () => {
    await ctx.app.inject({
      method: "PATCH",
      url: "/api/v1/me/profile",
      headers: bearer(member.accessToken),
      payload: { timezone: "UTC" },
    });
    await setPrefs(member, { digest: "daily" });
    await createAssigned(); // creates an unread assigned notification

    // Simulate next-morning 09:00 UTC sweep.
    const morning = new Date();
    morning.setUTCHours(9, 0, 0, 0);
    if (morning.getTime() <= Date.now()) morning.setUTCDate(morning.getUTCDate() + 1);
    const sent1 = await processDueDigests(ctx.prisma, morning);
    expect(sent1).toBe(1);
    const digests = (await jobsOfType("send_email")).filter((j) =>
      String(j.payload.to).includes("member@example.com"),
    );
    expect(digests.length).toBeGreaterThanOrEqual(1);

    // Same slot again → no duplicate digest.
    const sent2 = await processDueDigests(ctx.prisma, morning);
    expect(sent2).toBe(0);
  });

  it("users with digest off get no digest mail", async () => {
    await createAssigned();
    const morning = new Date();
    morning.setUTCHours(9, 0, 0, 0);
    if (morning.getTime() <= Date.now()) morning.setUTCDate(morning.getUTCDate() + 1);
    const sent = await processDueDigests(ctx.prisma, morning);
    expect(sent).toBe(0);
  });
});
