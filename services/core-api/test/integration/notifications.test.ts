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

interface Notif {
  id: string;
  type: string;
  issueId: string | null;
  issueNumber: number | null;
  actorId: string | null;
  readAt: string | null;
  message: string;
}

describe("watchers, mentions, notification inbox", () => {
  let ctx: TestApp;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let watcher: RegisteredUser;
  let commenter: RegisteredUser;
  let projectId: string;

  beforeEach(async () => {
    ctx = await makeTestApp();
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    member = await registerUser(ctx.app, "member@example.com", "Member");
    watcher = await registerUser(ctx.app, "watcher@example.com", "Watcher");
    commenter = await registerUser(ctx.app, "commenter@example.com", "Commenter");
    projectId = (await makeProject(ctx.app, owner)).id;
    await addMember(ctx.app, owner, projectId, member.email);
    await addMember(ctx.app, owner, projectId, watcher.email);
    const addCommenter = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
      payload: { email: commenter.email, role: "commenter" },
    });
    expect(addCommenter.statusCode).toBe(201);
  });

  afterEach(async () => {
    await ctx.close();
  });

  const as = (u: RegisteredUser) => bearer(u.accessToken);
  const mkIssue = async (actor: RegisteredUser, assigneeId?: string) => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: as(actor),
      payload: { title: "Tracked bug", description: "", ...(assigneeId ? { assigneeId } : {}) },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; number: number };
  };
  const inbox = async (u: RegisteredUser, qs = "") => {
    const res = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/notifications${qs}`,
      headers: as(u),
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { items: Notif[]; nextCursor: string | null };
  };

  it("watch/unwatch is idempotent, member-only, and auto-watches reporter + assignee", async () => {
    const issue = await mkIssue(member, watcher.id);
    const watchers = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${issue.id}/watchers`,
      headers: as(owner),
    });
    const ids = ((watchers.json() as { items: Array<{ userId: string }> }).items).map((w) => w.userId);
    expect(ids).toContain(member.id); // reporter auto-watch
    expect(ids).toContain(watcher.id); // assignee auto-watch
    expect(ids).not.toContain(owner.id);

    for (let i = 0; i < 2; i++) {
      const w = await ctx.app.inject({ method: "POST", url: `/api/v1/issues/${issue.id}/watch`, headers: as(owner) });
      expect(w.statusCode).toBe(204);
    }
    const after = await ctx.app.inject({ method: "GET", url: `/api/v1/issues/${issue.id}/watchers`, headers: as(owner) });
    expect(((after.json() as { items: unknown[] }).items)).toHaveLength(3);

    const un = await ctx.app.inject({ method: "DELETE", url: `/api/v1/issues/${issue.id}/watch`, headers: as(owner) });
    expect(un.statusCode).toBe(204);

    const outsider = await registerUser(ctx.app, "out@example.com", "Out");
    const denied = await ctx.app.inject({ method: "GET", url: `/api/v1/issues/${issue.id}/watchers`, headers: as(outsider) });
    expect(denied.statusCode).toBe(404);
  });

  it("assignment creates an inbox notification for the assignee (not self)", async () => {
    const issue = await mkIssue(owner, member.id);
    const mine = await inbox(member);
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({ type: "assigned", issueId: issue.id, issueNumber: issue.number, actorId: owner.id, readAt: null });
    expect((await inbox(owner)).items).toHaveLength(0);

    const count = await ctx.app.inject({ method: "GET", url: "/api/v1/notifications/unread-count", headers: as(member) });
    expect(count.json()).toMatchObject({ count: 1 });
  });

  it("status change notifies assignee + watchers; comment notifies audience with mention precedence", async () => {
    const issue = await mkIssue(member, watcher.id); // reporter=member, assignee=watcher
    await ctx.app.inject({ method: "POST", url: `/api/v1/issues/${issue.id}/watch`, headers: as(commenter) });

    await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: as(member),
      payload: { status: "done" },
    });
    const watcherInbox = await inbox(watcher);
    expect(watcherInbox.items.some((n) => n.type === "status_changed")).toBe(true);

    const comment = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/issues/${issue.id}/comments`,
      headers: as(member),
      payload: { body: `hey @${watcher.email} and @${commenter.email} please look` },
    });
    expect(comment.statusCode).toBe(201);
    expect((comment.json() as { mentions: string[] }).mentions.sort()).toEqual(
      [watcher.id, commenter.id].sort(),
    );

    const w = await inbox(watcher);
    expect(w.items.filter((n) => n.type === "mentioned")).toHaveLength(1); // mentioned beats commented, single row
    const c = await inbox(commenter);
    // status_changed (as watcher, from above) + mentioned (from the comment)
    expect(c.items).toHaveLength(2);
    expect(c.items.filter((n) => n.type === "mentioned")).toHaveLength(1);
    const reporter = await inbox(member);
    expect(reporter.items).toHaveLength(0); // actor never notified about own comment
  });

  it("mark read is owner-only, read-all works, unreadOnly filter works", async () => {
    const issue = await mkIssue(owner, member.id);
    await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${issue.id}`,
      headers: as(owner),
      payload: { status: "in_progress" },
    });
    const before = await inbox(member);
    expect(before.items).toHaveLength(2); // assigned + status_changed
    const [first] = before.items as Notif[];

    const foreign = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/notifications/${first?.id}/read`,
      headers: as(owner),
    });
    expect(foreign.statusCode).toBe(404);

    const read = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/notifications/${first?.id}/read`,
      headers: as(member),
    });
    expect(read.statusCode).toBe(200);
    expect((read.json() as Notif).readAt).not.toBeNull();

    const unread = await inbox(member, "?unreadOnly=true");
    expect(unread.items).toHaveLength(1);
    const all = await ctx.app.inject({ method: "POST", url: "/api/v1/notifications/read-all", headers: as(member) });
    expect(all.statusCode).toBe(200);
    expect((await inbox(member, "?unreadOnly=true")).items).toHaveLength(0);
    expect((await inbox(member)).items).toHaveLength(2);
  });
});
