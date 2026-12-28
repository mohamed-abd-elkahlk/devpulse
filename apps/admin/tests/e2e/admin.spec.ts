import { createHmac, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

function testDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  return "postgres://devpulse:change-me-dev-only@localhost:5432/devpulse_test";
}

test("login → dashboard/health → dead job retry → webhook event log + reprocess", async ({ page }) => {
  const pool = new Pool({ connectionString: testDatabaseUrl() });
  try {
    // A dead job with a recognisable error, seeded directly (worker makes it retryable).
    const seeded = await pool.query(
      `INSERT INTO jobs (type, payload, status, attempts, max_attempts, last_error, completed_at)
       VALUES ('notify_user', $1::jsonb, 'dead', 5, 5, 'smtp boom e2e', now())
       RETURNING id`,
      [
        JSON.stringify({
          userId: randomUUID(),
          to: "mate@example.com",
          projectId: randomUUID(),
          issueId: randomUUID(),
          issueNumber: 3,
          issueTitle: "E2E job",
          kind: "assigned",
          actorId: null,
        }),
      ],
    );
    const deadJobId = seeded.rows[0].id as string;

    // Signed webhook delivery for an unlinked repo → failed/unlinked event row.
    const body = JSON.stringify({
      action: "opened",
      issue: {
        node_id: "I_e2e_admin",
        number: 7,
        title: "Unlinked issue",
        body: "",
        state: "open",
        html_url: "https://github.com/nope/nope/issues/7",
      },
      repository: { full_name: "nope/nope" },
      sender: { login: "octocat" },
    });
    const signature = `sha256=${createHmac("sha256", "e2e-whsec-1234567890").update(body).digest("hex")}`;
    const delivery = await fetch("http://localhost:4300/webhooks/github", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signature,
        "x-github-event": "issues",
        "x-github-delivery": randomUUID(),
      },
      body,
    });
    expect(delivery.status).toBe(200);

    // Unauthenticated visit redirects to login.
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "DevPulse Admin" })).toBeVisible();

    // Wrong password is rejected in place.
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("wrong-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Invalid credentials")).toBeVisible();

    // Correct login → dashboard with live health cards.
    await page.getByLabel("Password").fill("admin-e2e-pass");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "System overview" })).toBeVisible();
    await expect(page.getByText("core-api")).toBeVisible();
    await expect(page.getByText("job-queue")).toBeVisible();
    await expect(page.getByText("webhook-api")).toBeVisible();
    expect(await page.content()).not.toContain("e2e-admin-token-123456");

    // Jobs: dead row visible, Retry button requeues it (worker then consumes it).
    await page.getByRole("link", { name: "Jobs" }).click();
    await expect(page.getByText("smtp boom e2e")).toBeVisible();
    await page.getByRole("button", { name: "Retry" }).first().click();
    await expect
      .poll(
        async () => {
          const res = await pool.query("SELECT status FROM jobs WHERE id = $1", [deadJobId]);
          return res.rows[0].status as string;
        },
        { timeout: 20_000 },
      )
      .not.toBe("dead");

    // Events: unlinked delivery listed; Reprocess keeps it failed/unlinked (202 path).
    await page.getByRole("link", { name: "Webhook events" }).click();
    await expect(page.getByText("failed")).toBeVisible();
    await expect(page.getByText("unlinked")).toBeVisible();
    await page.getByRole("button", { name: "Reprocess" }).first().click();
    await expect(page.getByText("unlinked")).toBeVisible();
  } finally {
    await pool.end();
  }
});
