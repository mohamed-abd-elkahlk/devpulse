import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "correct-horse-battery";

async function register(page: Page, name: string, email: string): Promise<void> {
  await page.goto("/register");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign up" }).click();
  // Generous timeout: `next dev` compiles the home route on first navigation.
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible({ timeout: 20_000 });
}

test("register → project → member → issue → comment journey across three users", async ({ browser }) => {
  const ownerCtx = await browser.newContext();
  const memberCtx = await browser.newContext();
  const outsiderCtx = await browser.newContext();
  try {
    const owner = await ownerCtx.newPage();
    const member = await memberCtx.newPage();
    const outsider = await outsiderCtx.newPage();

    // Owner registers and creates a project.
    await register(owner, "Journey Owner", "journey-owner@example.com");
    await expect(owner.getByText(/No projects yet/)).toBeVisible();
    await owner.getByRole("link", { name: "New project" }).click();
    await owner.getByLabel("Project name").fill("Journey Project");
    await owner.getByRole("button", { name: "Create project" }).click();
    await expect(owner.getByRole("heading", { name: "Journey Project" })).toBeVisible();
    const projectUrl = owner.url();
    expect(projectUrl).toContain("/projects/");

    // Member registers separately, then owner adds them by email.
    await register(member, "Journey Member", "journey-member@example.com");
    await owner.getByRole("link", { name: "Members" }).click();
    await owner.getByLabel("Member email").fill("journey-member@example.com");
    await owner.getByRole("button", { name: "Add / invite" }).click();
    await expect(owner.getByText("journey-member@example.com").first()).toBeVisible();

    // Owner files an issue assigned to the member.
    await owner.goto(projectUrl);
    await owner.getByLabel("Title").fill("Journey issue");
    await owner.getByRole("combobox", { name: "Assignee", exact: true }).click();
    await owner.getByRole("option", { name: /Journey Member/ }).click();
    await owner.getByRole("button", { name: "Create issue" }).click();
    await expect(owner.getByText("Journey issue")).toBeVisible();

    // Owner drags the card to In progress on the board (dnd-kit pointer drag).
    await owner.getByRole("tab", { name: "board" }).click();
    const card = owner.locator("[data-testid='issue-board'] li", { hasText: "Journey issue" }).first();
    await expect(card).toBeVisible();
    const inProgress = owner.getByRole("region", { name: "In progress" });
    await inProgress.scrollIntoViewIfNeeded();
    await card.hover();
    const box = await inProgress.boundingBox();
    if (!box) throw new Error("In progress column not visible");
    await owner.mouse.down();
    await owner.mouse.move(box.x + box.width / 2, box.y + 24, { steps: 16 });
    await owner.mouse.up();
    await expect(owner.getByText(/In progress \(1\)/)).toBeVisible();

    // Member opens it from their own session and comments.
    await member.goto(projectUrl);
    await expect(member.getByText("Journey issue")).toBeVisible();
    await member.getByRole("link", { name: /Journey issue/ }).click();
    await member.getByLabel("Add a comment").fill("hello from the member");
    await member.getByRole("button", { name: "Post comment" }).click();
    await expect(member.getByText("hello from the member")).toBeVisible();

    // Owner sees the comment without doing anything special.
    await owner.reload();
    await owner.getByRole("link", { name: /Journey issue/ }).click();
    await expect(owner.getByText("hello from the member")).toBeVisible();

    // Outsider: no projects listed, direct URL is a 404-style error state.
    await register(outsider, "Journey Outsider", "journey-outsider@example.com");
    await expect(outsider.getByText(/No projects yet/)).toBeVisible();
    await outsider.goto(projectUrl);
    await expect(outsider.getByText("Project not found")).toBeVisible();
    await expect(outsider.getByText("Journey issue")).toHaveCount(0);
  } finally {
    await ownerCtx.close().catch(() => undefined);
    await memberCtx.close().catch(() => undefined);
    await outsiderCtx.close().catch(() => undefined);
  }
});
