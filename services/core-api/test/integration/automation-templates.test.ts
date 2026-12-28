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

describe("templates, recurring, automation rules (Step 7g)", () => {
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

  const createIssue = (user: RegisteredUser, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(user.accessToken),
      payload: { title: "Issue", ...body },
    });
  const patchIssue = (user: RegisteredUser, id: string, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/issues/${id}`,
      headers: bearer(user.accessToken),
      payload: body,
    });
  const getIssue = (user: RegisteredUser, id: string) =>
    ctx.app.inject({
      method: "GET",
      url: `/api/v1/issues/${id}`,
      headers: bearer(user.accessToken),
    });

  it("issue templates: instantiate creates issue with labels/type/custom values; duplicate 409; member cannot CRUD", async () => {
    const label = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/labels`,
      headers: bearer(owner.accessToken),
      payload: { name: "bug", color: "#dc2626" },
    });
    const labelId = (label.json() as { id: string }).id;
    const field = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/custom-fields`,
      headers: bearer(owner.accessToken),
      payload: { name: "Env", type: "text" },
    });
    const fieldId = (field.json() as { id: string }).id;

    const tpl = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issue-templates`,
      headers: bearer(owner.accessToken),
      payload: {
        name: "Bug report",
        title: "Bug: something broke",
        description: "Steps to reproduce...",
        priority: "high",
        estimate: 3,
        labelIds: [labelId],
        customValues: { [fieldId]: "prod" },
      },
    });
    expect(tpl.statusCode).toBe(201);
    const tplId = (tpl.json() as { id: string }).id;
    expect(
      (
        await ctx.app.inject({
          method: "POST",
          url: `/api/v1/projects/${projectId}/issue-templates`,
          headers: bearer(owner.accessToken),
          payload: { name: "Bug report", title: "Dup" },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await ctx.app.inject({
          method: "POST",
          url: `/api/v1/projects/${projectId}/issue-templates`,
          headers: bearer(member.accessToken),
          payload: { name: "Nope", title: "Nope" },
        })
      ).statusCode,
    ).toBe(403);

    const made = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issue-templates/${tplId}/instantiate`,
      headers: bearer(member.accessToken),
      payload: {},
    });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({
      title: "Bug: something broke",
      priority: "high",
      estimate: 3,
      labels: [{ id: labelId }],
      customValues: { [fieldId]: "prod" },
    });
  });

  it("copy-settings + create-from-template copy labels/types/fields, idempotent", async () => {
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/labels`,
      headers: bearer(owner.accessToken),
      payload: { name: "urgent-flag" },
    });
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/custom-fields`,
      headers: bearer(owner.accessToken),
      payload: { name: "Environment", type: "text" },
    });

    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: bearer(owner.accessToken),
      payload: { name: "Clone", templateFromProjectId: projectId },
    });
    expect(created.statusCode).toBe(201);
    const cloneId = (created.json() as { id: string }).id;
    const labels = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${cloneId}/labels`,
      headers: bearer(owner.accessToken),
    });
    expect((labels.json() as { items: Array<{ name: string }> }).items.map((l) => l.name)).toContain("urgent-flag");

    const again = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${cloneId}/copy-settings`,
      headers: bearer(owner.accessToken),
      payload: { sourceProjectId: projectId },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ labels: 0, customFields: 0 });
  });

  it("recurring rules: run-due creates exactly one issue per slot; disabled rules skip", async () => {
    const rule = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/recurring-rules`,
      headers: bearer(owner.accessToken),
      payload: {
        title: "Daily standup notes",
        recurrence: "daily",
        timeOfDay: "00:00",
        timezone: "UTC",
        priority: "low",
      },
    });
    expect(rule.statusCode).toBe(201);
    const ruleId = (rule.json() as { id: string }).id;
    // Creation schedules the NEXT future slot; backdate to simulate it coming due.
    await ctx.prisma.recurringIssueRule.update({
      where: { id: ruleId },
      data: { nextRunAt: new Date(Date.now() - 60_000) },
    });

    const run1 = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/recurring-rules/${ruleId}/run-due`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(run1.json()).toMatchObject({ ran: true });
    const issueId = (run1.json() as { issueId: string }).issueId;
    const issue = await getIssue(owner, issueId);
    expect(issue.json()).toMatchObject({ title: "Daily standup notes", priority: "low" });

    // Same slot again: nextRunAt advanced to tomorrow, so nothing runs.
    const run2 = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/recurring-rules/${ruleId}/run-due`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(run2.json()).toMatchObject({ ran: false });

    // Disabled rule never runs even when due.
    const disabled = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/recurring-rules`,
      headers: bearer(owner.accessToken),
      payload: { title: "Off", recurrence: "daily", timeOfDay: "00:00", enabled: false },
    });
    const disabledId = (disabled.json() as { id: string }).id;
    await ctx.prisma.recurringIssueRule.update({
      where: { id: disabledId },
      data: { nextRunAt: new Date(Date.now() - 60_000) },
    });
    const runDisabled = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/recurring-rules/${disabledId}/run-due`,
      headers: bearer(owner.accessToken),
      payload: {},
    });
    expect(runDisabled.json()).toMatchObject({ ran: false });

    expect(
      (
        await ctx.app.inject({
          method: "POST",
          url: `/api/v1/projects/${projectId}/recurring-rules`,
          headers: bearer(member.accessToken),
          payload: { title: "Nope", recurrence: "daily" },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("automation rules fire on create/status-change, record runs, validate targets", async () => {
    const createRule = (body: Record<string, unknown>) =>
      ctx.app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/automation-rules`,
        headers: bearer(owner.accessToken),
        payload: body,
      });

    // Invalid assign target (outsider) rejected at save time.
    expect(
      (await createRule({
        name: "Bad",
        trigger: "issue_created",
        actions: [{ type: "assign", userId: outsider.id }],
      })).statusCode,
    ).toBe(400);

    const assignRule = await createRule({
      name: "High priority → member",
      trigger: "issue_created",
      conditions: { priority: "high" },
      actions: [{ type: "assign", userId: member.id }],
    });
    expect(assignRule.statusCode).toBe(201);

    const urgentRule = await createRule({
      name: "In progress → urgent",
      trigger: "issue_status_changed",
      conditions: { status: "in_progress" },
      actions: [{ type: "set_priority", priority: "urgent" }],
    });
    expect(urgentRule.statusCode).toBe(201);

    const created = await createIssue(owner, { title: "Hot bug", priority: "high" });
    expect(created.json()).toMatchObject({ assigneeId: member.id });

    const patched = await patchIssue(owner, (created.json() as { id: string }).id, { status: "in_progress" });
    expect(patched.json()).toMatchObject({ priority: "urgent" });

    const runs = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/automation-runs`,
      headers: bearer(member.accessToken),
    });
    const items = (runs.json() as { items: Array<{ trigger: string; success: boolean; actionsApplied: string[] }> }).items;
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ trigger: "issue_created", success: true }),
        expect.objectContaining({ trigger: "issue_status_changed", success: true }),
      ]),
    );

    // Member cannot create rules (project.update required).
    const asMember = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/automation-rules`,
      headers: bearer(member.accessToken),
      payload: { name: "Nope", trigger: "issue_created", actions: [{ type: "set_priority", priority: "low" }] },
    });
    expect(asMember.statusCode).toBe(403);
  });
});
