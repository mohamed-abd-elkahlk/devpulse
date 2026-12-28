import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "correct-horse-battery";

async function register(page: Page, name: string, email: string): Promise<void> {
  await page.goto("/register");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible({ timeout: 20_000 });
}

test("live updates: a second tab sees issues and comments without reloading", async ({ browser }) => {
  // PW_RECORD=1 produces the README demo videos (owner + member contexts).
  const record = process.env.PW_RECORD
    ? { recordVideo: { dir: "../../docs/demo-raw", size: { width: 1280, height: 720 } } }
    : {};
  const ownerCtx = await browser.newContext(record);
  const memberCtx = await browser.newContext(record);
  try {
    const owner = await ownerCtx.newPage();
    const member = await memberCtx.newPage();

    await register(owner, "Live Owner", "live-owner@example.com");
    await owner.getByRole("link", { name: "New project" }).click();
    await owner.getByLabel("Project name").fill("Live Project");
    await owner.getByRole("button", { name: "Create project" }).click();
    await expect(owner.getByRole("heading", { name: "Live Project" })).toBeVisible();
    const projectUrl = owner.url();

    await register(member, "Live Member", "live-member@example.com");
    await owner.getByRole("link", { name: "Members" }).click();
    await owner.getByLabel("Member email").fill("live-member@example.com");
    await owner.getByRole("button", { name: "Add / invite" }).click();
    await expect(owner.getByText("live-member@example.com").first()).toBeVisible();

    // Both tabs sit on the project page (both subscribed to the room).
    await owner.goto(projectUrl);
    await member.goto(projectUrl);
    await expect(member.getByText(/No issues match/)).toBeVisible();
    await owner.waitForTimeout(1_500); // let both sockets subscribe

    // Owner creates an issue → member's tab updates WITHOUT any navigation.
    await owner.getByLabel("Title").fill("Live issue");
    await owner.getByRole("button", { name: "Create issue" }).click();
    await expect(member.getByText("Live issue")).toBeVisible();

    // Member opens it and comments → owner's already-open tab updates live.
    await member.getByRole("link", { name: /Live issue/ }).click();
    await owner.getByRole("link", { name: /Live issue/ }).click();
    await member.getByLabel("Add a comment").fill("live comment from member");
    await member.getByRole("button", { name: "Post comment" }).click();
    await expect(owner.getByText("live comment from member")).toBeVisible();
  } finally {
    await ownerCtx.close().catch(() => undefined);
    await memberCtx.close().catch(() => undefined);
  }
});
