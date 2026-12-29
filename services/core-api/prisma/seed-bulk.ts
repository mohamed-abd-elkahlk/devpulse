/**
 * Bulk seed for load/perf testing: generates ~100k (configurable) rows of
 * Faker data — mostly issues + comments — with batched raw-SQL inserts.
 *
 * This is separate from prisma/seed.ts (the small demo seed smoke tests
 * depend on). Dev databases only: refuses NODE_ENV=production and
 * production-looking database names (override with ALLOW_BULK_SEED=1).
 *
 * Usage:
 *   pnpm --filter @devpulse/core-api run seed:bulk
 *   pnpm --filter @devpulse/core-api run seed:bulk -- --users=20000 --projects=2000 --issues-per-project=400 --reset
 *
 * Flags (defaults give ~100k rows):
 *   --users=2000 --projects=200 --members-per-project=10
 *   --labels-per-project=10 --issues-per-project=400
 *   --comment-ratio=0.2   (fraction of issues getting 1-3 comments)
 *   --seed=42             (Faker seed, reproducible data)
 *   --reset               TRUNCATE the seeded tables first (dev only!)
 *
 * All bulk users share the password "devpulse-bulk-pass" (one argon2 hash
 * computed once — hashing per user would dominate the runtime).
 */
import { randomUUID } from "node:crypto";
import { faker } from "@faker-js/faker";
import { createPrismaClient } from "../src/storage/db.js";
import { hashPassword } from "../src/auth/passwords.js";

const prisma = createPrismaClient(process.env.DATABASE_URL ?? "postgres://devpulse:devpulse@localhost:5432/devpulse");
const INSERT_BATCH = 5000;
const BULK_PASSWORD = "devpulse-bulk-pass";

interface Opts {
  users: number;
  projects: number;
  membersPerProject: number;
  labelsPerProject: number;
  issuesPerProject: number;
  commentRatio: number;
  seed: number;
  reset: boolean;
  help: boolean;
}

function parseArgs(): Opts {
  const opts: Opts = {
    users: 2000,
    projects: 200,
    membersPerProject: 10,
    labelsPerProject: 10,
    issuesPerProject: 400,
    commentRatio: 0.2,
    seed: 42,
    reset: false,
    help: false,
  };
  const keys: Record<string, keyof Opts> = {
    users: "users",
    projects: "projects",
    "members-per-project": "membersPerProject",
    "labels-per-project": "labelsPerProject",
    "issues-per-project": "issuesPerProject",
    "comment-ratio": "commentRatio",
    seed: "seed",
  };
  for (const arg of process.argv.slice(2)) {
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--reset") opts.reset = true;
    else if (arg.startsWith("--")) {
      const [k, v] = arg.slice(2).split("=");
      const key = keys[k ?? ""];
      if (!key || v === undefined) throw new Error(`unknown flag: ${arg} (see --help)`);
      const num = Number(v);
      if (!Number.isFinite(num)) throw new Error(`flag ${arg} needs a numeric value`);
      (opts[key] as number) = num;
    } else {
      throw new Error(`unexpected argument: ${arg} (see --help)`);
    }
  }
  return opts;
}

function printHelp(): void {
  console.log(
    [
      "seed-bulk — Faker bulk seed (~100k rows by default)",
      "  --users=2000 --projects=200 --members-per-project=10",
      "  --labels-per-project=10 --issues-per-project=400",
      "  --comment-ratio=0.2 --seed=42 --reset",
      "Dev databases only; set ALLOW_BULK_SEED=1 to override the name guard.",
    ].join("\n"),
  );
}

function guardDatabase(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("refusing to bulk-seed with NODE_ENV=production");
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const dbName = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  const looksProd = /(^|[_-])prod/.test(dbName);
  const looksDev = /(dev|test|seed|local)/.test(dbName);
  if (process.env.ALLOW_BULK_SEED !== "1" && (looksProd || !looksDev)) {
    throw new Error(
      `refusing to bulk-seed database "${dbName}"; use a dev/test database or set ALLOW_BULK_SEED=1`,
    );
  }
}

interface Col {
  name: string;
  pg: string;
}

/** Batched INSERT via unnest(): rows are generated 5k at a time and never
 *  held in memory beyond one batch, so counts can scale to millions. */
async function insertBatched(table: string, cols: Col[], rows: unknown[][]): Promise<number> {
  if (rows.length === 0) return 0;
  const arrays = cols.map((_, c) => rows.map((r) => r[c]));
  const sql =
    `INSERT INTO "${table}" (${cols.map((c) => `"${c.name}"`).join(", ")}) ` +
    `SELECT ${cols.map((c, i) => `unnest($${i + 1}::${c.pg})`).join(", ")}`;
  await prisma.$executeRawUnsafe(sql, ...arrays);
  return rows.length;
}

const TIMEZONES = ["UTC", "Europe/Paris", "Europe/London", "America/New_York", "Asia/Tokyo", "Australia/Sydney"];
const LABEL_WORDS = ["bug", "feature", "documentation", "enhancement", "support", "ui", "api", "performance", "security", "testing"];
const LABEL_COLORS = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#4b5563"];
const ESTIMATES = [1, 2, 3, 5, 8, 13];

const dayMs = 24 * 60 * 60 * 1000;
const clampNow = (d: Date): Date => (d.getTime() > Date.now() ? new Date() : d);
const updatedAfter = (created: Date, maxDays: number): Date =>
  clampNow(new Date(created.getTime() + faker.number.int({ min: 0, max: maxDays }) * dayMs));

async function main(): Promise<void> {
  const opts = parseArgs();
  if (opts.help) {
    printHelp();
    return;
  }
  for (const k of ["users", "projects", "membersPerProject", "labelsPerProject", "issuesPerProject"] as const) {
    if (!Number.isInteger(opts[k]) || opts[k] < 1) throw new Error(`--${k} must be a positive integer`);
  }
  if (opts.commentRatio < 0 || opts.commentRatio > 1) throw new Error("--comment-ratio must be between 0 and 1");
  if (opts.membersPerProject > opts.users) {
    throw new Error("--members-per-project cannot exceed --users (would duplicate project members)");
  }
  guardDatabase();
  faker.seed(opts.seed);

  const started = Date.now();
  const totals = { users: 0, projects: 0, members: 0, labels: 0, issues: 0, comments: 0 };
  const log = (what: string, extra = ""): void =>
    console.log(`[seed-bulk] ${what}${extra ? ` ${extra}` : ""} (+${((Date.now() - started) / 1000).toFixed(1)}s)`);

  if (opts.reset) {
    await prisma.$executeRawUnsafe(
      "TRUNCATE TABLE comments, issues, labels, project_members, projects, users RESTART IDENTITY CASCADE",
    );
    log("reset: truncated users/projects/issues/comments/labels/members");
  }

  const passwordHash = await hashPassword(BULK_PASSWORD);

  // ---- users -------------------------------------------------------------
  const userIds: string[] = [];
  let firstEmail = "";
  {
    let batch: unknown[][] = [];
    const cols: Col[] = [
      { name: "id", pg: "uuid[]" }, { name: "email", pg: "text[]" }, { name: "name", pg: "text[]" },
      { name: "title", pg: "text[]" }, { name: "timezone", pg: "text[]" },
      { name: "status", pg: '"UserStatus"[]' }, { name: "notification_prefs", pg: "jsonb[]" },
      { name: "passwordHash", pg: "text[]" }, { name: "last_seen_at", pg: "timestamptz[]" },
      { name: "created_at", pg: "timestamptz[]" }, { name: "updated_at", pg: "timestamptz[]" },
    ];
    const flush = async (): Promise<void> => {
      totals.users += await insertBatched("users", cols, batch);
      batch = [];
    };
    for (let i = 0; i < opts.users; i++) {
      const id = randomUUID();
      userIds.push(id);
      const name = faker.person.fullName();
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "") || "user";
      const email = `${slug}.${i}@bulk.local`;
      if (i === 0) firstEmail = email;
      const created = faker.date.past({ years: 1 });
      batch.push([
        id, email, name,
        faker.number.int({ min: 1, max: 10 }) <= 7 ? faker.person.jobTitle() : null,
        faker.helpers.arrayElement(TIMEZONES),
        faker.helpers.weightedArrayElement([
          { weight: 45, value: "available" }, { weight: 20, value: "busy" },
          { weight: 20, value: "away" }, { weight: 15, value: "focus" },
        ]),
        "{}", passwordHash,
        faker.number.int({ min: 1, max: 10 }) <= 6 ? faker.date.recent({ days: 30 }) : null,
        created, updatedAfter(created, 30),
      ]);
      if (batch.length >= INSERT_BATCH) await flush();
    }
    await flush();
    log(`users: ${totals.users}`);
  }

  // ---- projects ----------------------------------------------------------
  const projectIds: string[] = [];
  {
    let batch: unknown[][] = [];
    const cols: Col[] = [
      { name: "id", pg: "uuid[]" }, { name: "name", pg: "text[]" },
      { name: "key_prefix", pg: "text[]" }, { name: "terminology", pg: "text[]" },
      { name: "visibility", pg: '"ProjectVisibility"[]' },
      { name: "workspace_default_role", pg: '"Role"[]' },
      { name: "issue_counter", pg: "int[]" },
      { name: "created_at", pg: "timestamptz[]" }, { name: "updated_at", pg: "timestamptz[]" },
    ];
    const flush = async (): Promise<void> => {
      totals.projects += await insertBatched("projects", cols, batch);
      batch = [];
    };
    for (let i = 0; i < opts.projects; i++) {
      const id = randomUUID();
      projectIds.push(id);
      const created = faker.date.past({ years: 1 });
      batch.push([
        id, faker.company.name(),
        faker.string.alpha({ length: { min: 2, max: 4 }, casing: "upper" }),
        "issue",
        faker.helpers.weightedArrayElement([
          { weight: 70, value: "private" }, { weight: 30, value: "workspace" },
        ]),
        "member",
        opts.issuesPerProject, // numbers 1..N are generated below, so the counter starts at N
        created, updatedAfter(created, 30),
      ]);
      if (batch.length >= INSERT_BATCH) await flush();
    }
    await flush();
    log(`projects: ${totals.projects}`);
  }

  // Member user-index for project p, slot j — distinct within a project
  // because membersPerProject <= users (checked above).
  const memberUserIdx = (p: number, j: number): number =>
    (p * opts.membersPerProject + j) % opts.users;

  // ---- project members -----------------------------------------------------
  {
    let batch: unknown[][] = [];
    const cols: Col[] = [
      { name: "project_id", pg: "uuid[]" }, { name: "user_id", pg: "uuid[]" },
      { name: "role", pg: '"Role"[]' }, { name: "created_at", pg: "timestamptz[]" },
    ];
    const flush = async (): Promise<void> => {
      totals.members += await insertBatched("project_members", cols, batch);
      batch = [];
    };
    for (let p = 0; p < opts.projects; p++) {
      for (let j = 0; j < opts.membersPerProject; j++) {
        const role =
          j === 0
            ? "owner"
            : faker.helpers.weightedArrayElement([
                { weight: 85, value: "member" }, { weight: 10, value: "maintainer" },
                { weight: 3, value: "commenter" }, { weight: 2, value: "viewer" },
              ]);
        batch.push([projectIds[p], userIds[memberUserIdx(p, j)], role, faker.date.past({ years: 1 })]);
        if (batch.length >= INSERT_BATCH) await flush();
      }
    }
    await flush();
    log(`project members: ${totals.members}`);
  }

  // ---- labels --------------------------------------------------------------
  {
    let batch: unknown[][] = [];
    const cols: Col[] = [
      { name: "id", pg: "uuid[]" }, { name: "project_id", pg: "uuid[]" },
      { name: "name", pg: "text[]" }, { name: "color", pg: "text[]" },
      { name: "created_at", pg: "timestamptz[]" },
    ];
    const flush = async (): Promise<void> => {
      totals.labels += await insertBatched("labels", cols, batch);
      batch = [];
    };
    for (let p = 0; p < opts.projects; p++) {
      for (let j = 0; j < opts.labelsPerProject; j++) {
        const word = LABEL_WORDS[j % LABEL_WORDS.length] ?? "misc";
        const name = j < LABEL_WORDS.length ? word : `${word}-${j}`;
        batch.push([
          randomUUID(), projectIds[p], name,
          faker.helpers.arrayElement(LABEL_COLORS), faker.date.past({ years: 1 }),
        ]);
        if (batch.length >= INSERT_BATCH) await flush();
      }
    }
    await flush();
    log(`labels: ${totals.labels}`);
  }

  // ---- issues --------------------------------------------------------------
  interface IssueRef { id: string; projectIdx: number; createdAt: Date }
  const issues: IssueRef[] = [];
  {
    let batch: unknown[][] = [];
    const cols: Col[] = [
      { name: "id", pg: "uuid[]" }, { name: "project_id", pg: "uuid[]" },
      { name: "number", pg: "int[]" }, { name: "title", pg: "text[]" },
      { name: "description", pg: "text[]" }, { name: "status", pg: '"IssueStatus"[]' },
      { name: "priority", pg: '"IssuePriority"[]' }, { name: "due_date", pg: "timestamptz[]" },
      { name: "estimate", pg: "int[]" }, { name: "custom_values", pg: "jsonb[]" },
      { name: "affected_version_ids", pg: "jsonb[]" },
      { name: "assignee_id", pg: "uuid[]" }, { name: "reporter_id", pg: "uuid[]" },
      { name: "created_at", pg: "timestamptz[]" }, { name: "updated_at", pg: "timestamptz[]" },
    ];
    const flush = async (): Promise<void> => {
      totals.issues += await insertBatched("issues", cols, batch);
      batch = [];
      log(`issues so far: ${totals.issues}`);
    };
    for (let p = 0; p < opts.projects; p++) {
      for (let n = 1; n <= opts.issuesPerProject; n++) {
        const id = randomUUID();
        const created = faker.date.past({ years: 1 });
        issues.push({ id, projectIdx: p, createdAt: created });
        const member = (): string =>
          userIds[memberUserIdx(p, faker.number.int({ min: 0, max: opts.membersPerProject - 1 }))] ?? "";
        batch.push([
          id, projectIds[p], n,
          faker.lorem.sentence({ min: 4, max: 9 }),
          faker.number.int({ min: 1, max: 10 }) <= 8 ? faker.lorem.paragraphs({ min: 1, max: 3 }) : "",
          faker.helpers.weightedArrayElement([
            { weight: 60, value: "open" }, { weight: 25, value: "in_progress" }, { weight: 15, value: "done" },
          ]),
          faker.helpers.weightedArrayElement([
            { weight: 30, value: "none" }, { weight: 30, value: "low" }, { weight: 25, value: "medium" },
            { weight: 10, value: "high" }, { weight: 5, value: "urgent" },
          ]),
          faker.number.int({ min: 1, max: 10 }) <= 3
            ? faker.date.between({ from: new Date(), to: new Date(Date.now() + 60 * dayMs) })
            : null,
          faker.number.int({ min: 1, max: 10 }) <= 5 ? faker.helpers.arrayElement(ESTIMATES) : null,
          "{}", "[]",
          faker.number.int({ min: 1, max: 10 }) <= 7 ? member() : null,
          faker.number.int({ min: 1, max: 10 }) <= 5
            ? (userIds[memberUserIdx(p, 0)] ?? null)
            : member(),
          created, updatedAfter(created, 45),
        ]);
        if (batch.length >= INSERT_BATCH) await flush();
      }
    }
    await flush();
    log(`issues: ${totals.issues}`);
  }

  // ---- comments ------------------------------------------------------------
  {
    let batch: unknown[][] = [];
    const cols: Col[] = [
      { name: "id", pg: "uuid[]" }, { name: "issue_id", pg: "uuid[]" },
      { name: "author_id", pg: "uuid[]" }, { name: "body", pg: "text[]" },
      { name: "internal", pg: "boolean[]" },
      { name: "created_at", pg: "timestamptz[]" }, { name: "updated_at", pg: "timestamptz[]" },
    ];
    const flush = async (): Promise<void> => {
      totals.comments += await insertBatched("comments", cols, batch);
      batch = [];
    };
    for (const issue of issues) {
      if (faker.number.float({ min: 0, max: 1 }) >= opts.commentRatio) continue;
      const count = faker.number.int({ min: 1, max: 3 });
      for (let k = 0; k < count; k++) {
        const author =
          userIds[memberUserIdx(issue.projectIdx, faker.number.int({ min: 0, max: opts.membersPerProject - 1 }))] ?? "";
        const created = faker.date.between({ from: issue.createdAt, to: new Date() });
        batch.push([
          randomUUID(), issue.id, author,
          faker.lorem.paragraphs({ min: 1, max: 2 }),
          false, created, created,
        ]);
        if (batch.length >= INSERT_BATCH) await flush();
      }
    }
    await flush();
    log(`comments: ${totals.comments}`);
  }

  const total = Object.values(totals).reduce((a, b) => a + b, 0);
  console.log(
    `[seed-bulk] done: ${total} rows in ${((Date.now() - started) / 1000).toFixed(1)}s — ` +
      `${JSON.stringify(totals)}`,
  );
  console.log(`[seed-bulk] bulk users can log in with password "${BULK_PASSWORD}" (e.g. ${firstEmail})`);
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (err: unknown) => {
    console.error("[seed-bulk] failed:", err);
    await prisma.$disconnect();
    process.exit(1);
  });
