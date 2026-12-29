import { createPrismaClient } from "../src/storage/db.js";
import { hashPassword } from "../src/auth/passwords.js";

const prisma = createPrismaClient(process.env.DATABASE_URL ?? "postgres://devpulse:devpulse@localhost:5432/devpulse");
const DEMO_PASSWORD = "devpulse-demo-pass";

async function main(): Promise<void> {
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const demo = await prisma.user.upsert({
    where: { email: "demo@devpulse.local" },
    update: {},
    create: { email: "demo@devpulse.local", name: "Demo User", passwordHash },
  });
  const mate = await prisma.user.upsert({
    where: { email: "mate@devpulse.local" },
    update: {},
    create: { email: "mate@devpulse.local", name: "Teammate", passwordHash },
  });

  // Bootstrap the first platform_admin (admin BFF identities, slice 2b).
  // Opt-in via env; create-only (re-seeding never rotates the password).
  const adminUsername = process.env.PLATFORM_ADMIN_USERNAME?.trim().toLowerCase();
  const adminPassword = process.env.PLATFORM_ADMIN_PASSWORD;
  if (adminUsername && adminPassword) {
    await prisma.platformAdmin.upsert({
      where: { username: adminUsername },
      update: {},
      create: {
        username: adminUsername,
        displayName: "Platform Admin",
        passwordHash: await hashPassword(adminPassword),
        role: "platform_admin",
      },
    });
    console.log(`platform_admin seeded: ${adminUsername}`);
  }

  const project = await prisma.project.upsert({
    where: { githubRepoFullName: "devpulse/demo" },
    update: {},
    create: { name: "DevPulse Demo", githubRepoFullName: "devpulse/demo" },
  });
  await prisma.projectMember.upsert({
    where: { projectId_userId: { projectId: project.id, userId: demo.id } },
    update: {},
    create: { projectId: project.id, userId: demo.id, role: "owner" },
  });
  await prisma.projectMember.upsert({
    where: { projectId_userId: { projectId: project.id, userId: mate.id } },
    update: {},
    create: { projectId: project.id, userId: mate.id, role: "member" },
  });

  const existing = await prisma.issue.count({ where: { projectId: project.id } });
  if (existing === 0) {
    await prisma.$transaction(async (tx) => {
      await tx.project.update({
        where: { id: project.id },
        data: { issueCounter: 2 },
      });
      const first = await tx.issue.create({
        data: {
          projectId: project.id,
          number: 1,
          title: "Wire up live updates",
          description: "Two tabs should update without refresh.",
          status: "in_progress",
          assigneeId: mate.id,
          reporterId: demo.id,
        },
      });
      await tx.issue.create({
        data: {
          projectId: project.id,
          number: 2,
          title: "Mirror GitHub issues",
          description: "Create an issue on the linked repo to see it here.",
          status: "open",
          reporterId: demo.id,
        },
      });
      await tx.comment.create({
        data: { issueId: first.id, authorId: mate.id, body: "On it — hub design first." },
      });
    });
  }

  const firstIssue = await prisma.issue.findUniqueOrThrow({
    where: { projectId_number: { projectId: project.id, number: 1 } },
  });
  const secondIssue = await prisma.issue.findUniqueOrThrow({
    where: { projectId_number: { projectId: project.id, number: 2 } },
  });

  let mirroredIssue = await prisma.issue.findUnique({
    where: {
      projectId_externalSource_externalId: {
        projectId: project.id,
        externalSource: "github",
        externalId: "I_seed_demo",
      },
    },
  });
  if (!mirroredIssue) {
    const updatedProject = await prisma.project.update({
      where: { id: project.id },
      data: { issueCounter: { increment: 1 } },
      select: { issueCounter: true },
    });
    mirroredIssue = await prisma.issue.create({
      data: {
        projectId: project.id,
        number: updatedProject.issueCounter,
        title: "Login button overlaps mobile navigation",
        description: "Mirrored from GitHub for the demo seed.",
        status: "open",
        assigneeId: mate.id,
        reporterId: null,
        externalSource: "github",
        externalId: "I_seed_demo",
        externalNumber: 101,
        externalUrl: "https://github.com/devpulse/demo/issues/101",
      },
    });
  }

  const now = new Date();
  const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60_000);

  const jobsTable = await prisma.$queryRaw<Array<{ regclass: string | null }>>`
    SELECT to_regclass('public.jobs')::text AS regclass`;
  if (jobsTable[0]?.regclass) {
    await prisma.$executeRaw`
      INSERT INTO jobs (type, payload, status, attempts, max_attempts, run_at, last_error, dedupe_key, completed_at)
      VALUES ('notify_user', ${JSON.stringify({
        userId: mate.id,
        to: mate.email,
        projectId: project.id,
        issueId: firstIssue.id,
        issueNumber: firstIssue.number,
        issueTitle: firstIssue.title,
        kind: "assigned",
        actorId: demo.id,
      })}::jsonb, 'succeeded'::job_status, 1, 5, ${minutesAgo(12)}, NULL, 'seed:demo:notify-user-succeeded', ${minutesAgo(12)})
      ON CONFLICT (dedupe_key) DO NOTHING`;

    await prisma.$executeRaw`
      INSERT INTO jobs (type, payload, status, attempts, max_attempts, run_at, last_error, dedupe_key, completed_at)
      VALUES ('notify_user', ${JSON.stringify({
        userId: mate.id,
        to: mate.email,
        projectId: project.id,
        issueId: secondIssue.id,
        issueNumber: secondIssue.number,
        issueTitle: secondIssue.title,
        kind: "commented",
        actorId: demo.id,
      })}::jsonb, 'queued'::job_status, 0, 5, ${tomorrow}, NULL, 'seed:demo:notify-user-queued', NULL)
      ON CONFLICT (dedupe_key) DO NOTHING`;

    await prisma.$executeRaw`
      INSERT INTO jobs (type, payload, status, attempts, max_attempts, run_at, last_error, dedupe_key, completed_at)
      VALUES ('notify_user', ${JSON.stringify({
        userId: demo.id,
        to: demo.email,
        projectId: project.id,
        issueId: firstIssue.id,
        issueNumber: firstIssue.number,
        issueTitle: firstIssue.title,
        kind: "commented",
        actorId: mate.id,
      })}::jsonb, 'dead'::job_status, 5, 5, ${minutesAgo(35)}, 'SMTP connection timed out (demo seed)', 'seed:demo:notify-user-dead', ${minutesAgo(35)})
      ON CONFLICT (dedupe_key) DO NOTHING`;

    await prisma.$executeRaw`
      INSERT INTO jobs (type, payload, status, attempts, max_attempts, run_at, last_error, dedupe_key, completed_at)
      VALUES ('notify_team', ${JSON.stringify({
        projectId: project.id,
        issueId: mirroredIssue.id,
        externalId: "I_seed_demo",
        message: `GitHub issue #${mirroredIssue.externalNumber} opened: ${mirroredIssue.title}`,
        recipients: [
          { userId: demo.id, email: demo.email },
          { userId: mate.id, email: mate.email },
        ],
      })}::jsonb, 'succeeded'::job_status, 1, 5, ${minutesAgo(20)}, NULL, 'seed:demo:notify-team-succeeded', ${minutesAgo(20)})
      ON CONFLICT (dedupe_key) DO NOTHING`;
  }

  const eventsTable = await prisma.$queryRaw<Array<{ regclass: string | null }>>`
    SELECT to_regclass('public.github_events')::text AS regclass`;
  if (eventsTable[0]?.regclass) {
    const processedPayload = {
      action: "opened",
      issue: {
        node_id: "I_seed_demo",
        number: 101,
        title: mirroredIssue.title,
        body: mirroredIssue.description,
        state: "open",
        html_url: mirroredIssue.externalUrl,
      },
      repository: { full_name: "devpulse/demo" },
      sender: { login: "octocat" },
    };
    const unlinkedPayload = {
      ...processedPayload,
      issue: { ...processedPayload.issue, node_id: "I_seed_unlinked", number: 102 },
      repository: { full_name: "other/demo" },
    };
    const botPayload = {
      ...processedPayload,
      issue: { ...processedPayload.issue, node_id: "I_seed_bot", number: 103 },
      sender: { login: "devpulse-bot" },
    };

    await prisma.$executeRaw`
      INSERT INTO github_events (delivery_id, event_type, payload, raw_body, status, reason, error, received_at)
      VALUES ('seed-github-processed-1', 'issues', ${JSON.stringify(processedPayload)}::jsonb, ${JSON.stringify(processedPayload)}, 'processed', NULL, NULL, ${minutesAgo(20)})
      ON CONFLICT (delivery_id) DO NOTHING`;
    await prisma.$executeRaw`
      INSERT INTO github_events (delivery_id, event_type, payload, raw_body, status, reason, error, received_at)
      VALUES ('seed-github-unlinked-1', 'issues', ${JSON.stringify(unlinkedPayload)}::jsonb, ${JSON.stringify(unlinkedPayload)}, 'failed', 'unlinked', 'unlinked', ${minutesAgo(10)})
      ON CONFLICT (delivery_id) DO NOTHING`;
    await prisma.$executeRaw`
      INSERT INTO github_events (delivery_id, event_type, payload, raw_body, status, reason, error, received_at)
      VALUES ('seed-github-bot-1', 'issues', ${JSON.stringify(botPayload)}::jsonb, ${JSON.stringify(botPayload)}, 'processed', 'ignored:bot', NULL, ${minutesAgo(5)})
      ON CONFLICT (delivery_id) DO NOTHING`;
  }

  console.log(
    JSON.stringify({
      seeded: true,
      projectId: project.id,
      demoUser: { email: demo.email, password: DEMO_PASSWORD },
      teammate: { email: mate.email, password: DEMO_PASSWORD },
      admin: { username: "admin", password: "devpulse-admin-pass (see .env.example)" },
      demoData: [
        "valid succeeded/queued/dead demo jobs",
        "mirrored GitHub issue + notify_team job",
        "processed, unlinked and bot-filtered webhook events (when tables exist)",
      ],
    }),
  );
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err: unknown) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
