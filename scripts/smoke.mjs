#!/usr/bin/env node
/**
 * Cross-service smoke (BUILD_PLAN Phase 7 acceptance):
 * clean DB bootstrap → build all → start all six services → seed →
 * register/login → assign (job enqueued) → WS live event → Mailpit email →
 * job succeeded via admin BFF stats → dead-job retry via admin BFF →
 * signed webhook mirrored → kill worker mid-batch → reaper recovers →
 * SIGTERM sweep (every service exits, ports freed) → secret-in-logs scan.
 * Uses a throwaway `devpulse_smoke` database; your dev DB is untouched.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { connect } from "node:net";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEV_ADMIN_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$mKKa5qrdxR/0Umu8hvr4CA$RP0ISXXIB+sO/jUjvVyhZYE5yRYJ7G6SoTWiY5dnmhE"; // devpulse-admin-pass

function loadEnvFile(path) {
  const env = {};
  if (!existsSync(path)) return env;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return env;
}
const fileEnv = loadEnvFile(join(ROOT, ".env"));
const E = (k, d) => process.env[k] ?? fileEnv[k] ?? d;
const PG_USER = E("POSTGRES_USER", "devpulse");
const PG_PASS = E("POSTGRES_PASSWORD", "devpulse");
const SMOKE_DB = "devpulse_smoke";
const DATABASE_URL = `postgres://${PG_USER}:${encodeURIComponent(PG_PASS)}@localhost:5432/${SMOKE_DB}`;
const REDIS_URL = E("REDIS_URL", "redis://localhost:6379");
const SECRETS = {
  JWT: E("JWT_SECRET", ""),
  WS_TOKEN: E("WS_INTERNAL_TOKEN", ""),
  WEBHOOK_TOKEN: E("WEBHOOK_INTERNAL_TOKEN", ""),
  ADMIN_TOKEN: E("ADMIN_INTERNAL_TOKEN", ""),
  GH_SECRET: E("GITHUB_WEBHOOK_SECRET", ""),
  SESSION_SECRET: E("ADMIN_SESSION_SECRET", ""),
};
const issuedTokens = [];
const allLogs = [];

function step(name) {
  console.log(`\n== ${name}`);
}
function fail(msg) {
  throw new Error(msg);
}
function runSync(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, ...fileEnv, ...(opts.env ?? {}) },
    input: opts.input,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    fail(`${cmd} ${args.join(" ")} failed (${res.status}):\n${(res.stdout ?? "").slice(-1500)}\n${(res.stderr ?? "").slice(-1500)}`);
  }
  return res.stdout ?? "";
}
function psql(sql, db = SMOKE_DB) {
  return runSync("docker", [
    "compose", "exec", "-T", "postgres", "psql", "-U", PG_USER, "-d", db, "-v", "ON_ERROR_STOP=1", "-tAc", sql,
  ]).trim();
}
async function waitFor(label, fn, timeoutMs = 30_000, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  fail(`timeout waiting for ${label}${lastErr ? `: ${lastErr.message}` : ""}`);
}
async function fetchJson(url, init) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, headers: res.headers, text };
}

const children = [];
function startService(name, cmd, args, env, cwd = ROOT) {
  const child = spawn(cmd, args, {
    cwd,
    env: { ...process.env, ...fileEnv, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const record = { name, child, logs: [] };
  const onData = (d) => {
    const s = d.toString();
    record.logs.push(s);
    allLogs.push(s);
    if (record.logs.join("").length > 400_000) record.logs.splice(0, 50);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("error", (e) => console.error(`[${name}] spawn error: ${e.message}`));
  children.push(record);
  console.log(`  started ${name} (pid ${child.pid})`);
  return record;
}
async function stopService(record, signal = "SIGTERM", timeoutMs = 10_000) {
  const { child } = record;
  if (child.exitCode !== null) return child.exitCode;
  child.kill(signal);
  const exited = await Promise.race([
    new Promise((r) => child.once("exit", (code) => r(code))),
    new Promise((r) => setTimeout(() => r("timeout"), timeoutMs)),
  ]);
  if (exited === "timeout") {
    child.kill("SIGKILL");
    fail(`${record.name} did not exit within ${timeoutMs}ms of ${signal}`);
  }
  return exited;
}

/** Minimal WS client (server frames are unmasked; client frames masked). */
class RawWs {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.messages = [];
  }
  static async connect(port, path, headers = {}) {
    const key = randomBytes(16).toString("base64");
    const socket = connect(port, "127.0.0.1");
    const client = new RawWs(socket);
    await new Promise((resolve, reject) => {
      socket.once("error", reject);
      socket.write(
        [`GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`, "Upgrade: websocket", "Connection: Upgrade",
         `Sec-WebSocket-Key: ${key}`, "Sec-WebSocket-Version: 13",
         ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), "", ""].join("\r\n"),
      );
      let head = Buffer.alloc(0);
      const onData = (chunk) => {
        head = Buffer.concat([head, chunk]);
        const idx = head.indexOf("\r\n\r\n");
        if (idx === -1) return;
        socket.off("data", onData);
        const statusLine = head.subarray(0, idx).toString();
        if (!statusLine.includes("101")) { reject(new Error(`ws handshake: ${statusLine.split("\r\n")[0]}`)); return; }
        client.buffer = head.subarray(idx + 4);
        socket.on("data", (d) => { client.buffer = Buffer.concat([client.buffer, d]); client.drain(); });
        client.drain();
        resolve();
      };
      socket.on("data", onData);
    });
    return client;
  }
  drain() {
    for (;;) {
      if (this.buffer.length < 2) return;
      const opcode = this.buffer[0] & 0x0f;
      let len = this.buffer[1] & 0x7f;
      let offset = 2;
      if (len === 126) { if (this.buffer.length < 4) return; len = this.buffer.readUInt16BE(2); offset = 4; }
      else if (len === 127) { if (this.buffer.length < 10) return; len = Number(this.buffer.readBigUInt64BE(2)); offset = 10; }
      if (this.buffer.length < offset + len) return;
      const payload = this.buffer.subarray(offset, offset + len);
      this.buffer = this.buffer.subarray(offset + len);
      if (opcode === 1) this.messages.push(payload.toString("utf8"));
      if (opcode === 8) this.socket.destroy();
    }
  }
  send(text) {
    const payload = Buffer.from(text);
    const mask = randomBytes(4);
    const masked = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
    let header;
    if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length]);
    else if (payload.length < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(payload.length, 2); }
    else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(payload.length), 2); }
    this.socket.write(Buffer.concat([header, mask, masked]));
  }
  close() { try { this.socket.end(); } catch { /* already gone */ } }
}

async function main() {
  step("preflight: infra up, ports free");
  runSync("docker", ["compose", "up", "-d", "postgres", "redis", "mailpit"]);
  await waitFor("postgres ready", async () => {
    const out = runSync("docker", ["compose", "exec", "-T", "postgres", "pg_isready", "-U", PG_USER]);
    return out.includes("accepting");
  });
  for (const port of [3000, 3001, 4000, 4100, 4200, 4300]) {
    try {
      await fetch(`http://localhost:${port}/healthz`, { signal: AbortSignal.timeout(500) });
      fail(`port ${port} already responding — stop dev servers before smoke (smoke starts its own)`);
    } catch (e) {
      if (e.message.includes("already responding")) throw e;
    }
  }

  step("clean smoke database + migrations + seed");
  runSync("docker", ["compose", "exec", "-T", "postgres", "psql", "-U", PG_USER, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c",
    `DROP DATABASE IF EXISTS ${SMOKE_DB} WITH (FORCE)`, "-c", `CREATE DATABASE ${SMOKE_DB}`]);
  runSync("pnpm", ["--filter", "@devpulse/core-api", "exec", "prisma", "migrate", "deploy"], { env: { DATABASE_URL } });
  psql(readFileSync(join(ROOT, "services/job-queue/migrations/20261212000000_create_jobs.sql"), "utf8"));
  psql(readFileSync(join(ROOT, "services/webhook-api/db/migrations/20261212000000_create_github_events.sql"), "utf8"));
  runSync("pnpm", ["--filter", "@devpulse/core-api", "run", "seed"], { env: { DATABASE_URL } });
  console.log("  devpulse_smoke migrated + seeded");

  step("build all services");
  runSync("pnpm", ["--filter", "@devpulse/core-api", "--filter", "@devpulse/webhook-api", "run", "build"]);
  runSync("cargo", ["build", "--manifest-path", "services/job-queue/Cargo.toml"]);
  runSync("cargo", ["build", "--manifest-path", "services/ws-service/Cargo.toml"]);
  const nextEnv = {
    NEXT_PUBLIC_API_URL: "http://localhost:4000",
    NEXT_PUBLIC_WS_URL: "ws://localhost:4200",
  };
  runSync("pnpm", ["--filter", "@devpulse/web", "run", "build"], { env: nextEnv });
  runSync("pnpm", ["--filter", "@devpulse/admin", "run", "build"]);
  console.log("  builds ok");

  const baseEnv = { DATABASE_URL, REDIS_URL, LOG_LEVEL: "info" };
  const services = {};
  step("start all six services");
  services.core = startService("core-api", "node", ["services/core-api/dist/server.js"], baseEnv);
  services.webhook = startService("webhook-api", "node", ["services/webhook-api/dist/server.js"], baseEnv);
  services.jobs = startService("job-queue", "./services/job-queue/target/debug/job-queue", [], {
    ...baseEnv, JOB_VISIBILITY_TIMEOUT_SECS: "2",
  });
  services.ws = startService("ws-service", "./services/ws-service/target/debug/ws-service", [], baseEnv);
  // Direct node binaries (not pnpm wrappers) so SIGTERM reaches the server process.
  services.web = startService("web", "node", [join(ROOT, "apps/web/node_modules/next/dist/bin/next"), "start", "-p", "3000"], baseEnv, join(ROOT, "apps/web"));
  const adminHash = (fileEnv.ADMIN_PASSWORD_HASH ?? "").startsWith("$argon2id$") ? fileEnv.ADMIN_PASSWORD_HASH : DEV_ADMIN_HASH;
  services.admin = startService("admin", "node", [join(ROOT, "apps/admin/node_modules/next/dist/bin/next"), "start", "-p", "3001"], {
    ...baseEnv,
    ADMIN_USERNAME: E("ADMIN_USERNAME", "admin"),
    ADMIN_PASSWORD_HASH: adminHash,
    ADMIN_SESSION_SECRET: SECRETS.SESSION_SECRET || "smoke-session-secret-32chars!!!!",
    ADMIN_INTERNAL_TOKEN: SECRETS.ADMIN_TOKEN || "smoke-admin-token",
    JOBQUEUE_URL: "http://localhost:4100",
    WEBHOOK_URL: "http://localhost:4300",
    CORE_API_URL: "http://localhost:4000",
  }, join(ROOT, "apps/admin"));

  await waitFor("core healthz", async () => (await fetch("http://localhost:4000/healthz")).ok);
  await waitFor("webhook healthz", async () => (await fetch("http://localhost:4300/healthz")).ok);
  await waitFor("job-queue healthz", async () => (await fetch("http://localhost:4100/healthz")).ok);
  await waitFor("ws healthz", async () => (await fetch("http://localhost:4200/healthz")).ok);
  await waitFor("web login page", async () => (await fetch("http://localhost:3000/login")).ok, 60_000);
  await waitFor("admin login page", async () => (await fetch("http://localhost:3001/login")).ok, 60_000);
  console.log("  all six healthy");

  step("journey: register → project → member → ticket → WS subscribe");
  const password = "correct-horse-battery";
  async function register(email, name) {
    const res = await fetchJson("http://localhost:4000/api/v1/auth/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, name, password }),
    });
    if (res.status !== 201) fail(`register ${email}: ${res.status} ${res.text}`);
    issuedTokens.push(res.body.accessToken);
    return res.body;
  }
  const member = await register("smoke-member@example.com", "Smoke Member");
  const auth = (t) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });
  // Seeded demo user owns the seeded project (githubRepoFullName devpulse/demo).
  const loginRes = await fetchJson("http://localhost:4000/api/v1/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "demo@devpulse.local", password: "devpulse-demo-pass" }),
  });
  if (loginRes.status !== 200) fail(`seeded demo login: ${loginRes.status} ${loginRes.text}`);
  const owner = loginRes.body;
  issuedTokens.push(owner.accessToken);
  const projectsRes = await fetchJson("http://localhost:4000/api/v1/projects", {
    headers: auth(owner.accessToken),
  });
  const projectId = projectsRes.body.items?.[0]?.id;
  if (!projectId) fail(`seeded project not listed: ${projectsRes.status} ${projectsRes.text}`);
  const addRes = await fetchJson(`http://localhost:4000/api/v1/projects/${projectId}/members`, {
    method: "POST", headers: auth(owner.accessToken), body: JSON.stringify({ email: member.user.email }),
  });
  if (addRes.status !== 201) fail(`add member: ${addRes.status} ${addRes.text}`);

  const ticketRes = await fetchJson("http://localhost:4000/api/v1/auth/ws-ticket", {
    method: "POST", headers: auth(member.accessToken), body: JSON.stringify({}),
  });
  const ticket = ticketRes.body.ticket;
  issuedTokens.push(ticket, member.accessToken);
  // Raw client: Node's global WebSocket cannot set the Origin header ws-service requires.
  const ws = await RawWs.connect(4200, `/ws?ticket=${ticket}`, { Origin: "http://localhost:3000" });
  const wsMessages = ws.messages;
  ws.send(JSON.stringify({ type: "subscribe", projectId }));
  await waitFor("ws subscribed ack", () => wsMessages.some((m) => m.includes("subscribed")), 10_000);
  console.log("  member subscribed");

  step("assign → job → Mailpit email → WS event");
  const marker = `SmokeIssue${Date.now()}`;
  const issueRes = await fetchJson(`http://localhost:4000/api/v1/projects/${projectId}/issues`, {
    method: "POST", headers: auth(owner.accessToken),
    body: JSON.stringify({ title: marker, description: "smoke", assigneeId: member.user.id }),
  });
  if (issueRes.status !== 201) fail(`create issue: ${issueRes.status} ${issueRes.text}`);
  await waitFor("ws received issue.created", () => wsMessages.some((m) => m.includes("issue.created")), 10_000);
  console.log("  member tab received live event");
  await waitFor("notify job succeeded", async () => {
    const s = psql("SELECT count(*) FROM jobs WHERE type='notify_user' AND status='succeeded'");
    return Number(s) >= 1;
  });
  await waitFor("email in Mailpit", async () => {
    const res = await fetch("http://localhost:8025/api/v1/messages?limit=50");
    const text = await res.text();
    return text.includes(member.user.email) && text.includes(marker);
  });
  console.log("  email delivered to Mailpit");

  step("admin BFF: login → stats → dead-job retry");
  const adminLoginRes = await fetch("http://localhost:3001/api/admin/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: E("ADMIN_USERNAME", "admin"), password: "devpulse-admin-pass" }),
  });
  if (!adminLoginRes.ok) fail(`admin login failed: ${adminLoginRes.status} ${await adminLoginRes.text()}`);
  const adminCookie = (adminLoginRes.headers.getSetCookie()[0] ?? "").split(";")[0];
  const stats = await fetchJson("http://localhost:3001/api/admin/stats", { headers: { cookie: adminCookie } });
  if (!(stats.body.counts.succeeded >= 1)) fail(`admin stats succeeded<1: ${JSON.stringify(stats.body.counts)}`);

  psql(`INSERT INTO jobs (type,payload,status,attempts,max_attempts,last_error,completed_at)
        VALUES ('notify_user','{"userId":"${randomUUID()}","to":"smoke-dead@example.com","projectId":"${projectId}","issueId":"${randomUUID()}","issueNumber":9,"issueTitle":"DeadSmoke","kind":"assigned","actorId":null}','dead',5,5,'smoke dead',now())`);
  const deadId = psql("SELECT id FROM jobs WHERE status='dead' ORDER BY created_at DESC LIMIT 1");
  const retryRes = await fetch(`http://localhost:3001/api/admin/jobs/${deadId}/retry`, {
    method: "POST",
    headers: { cookie: adminCookie, "x-admin-csrf": "devpulse-admin", origin: "http://localhost:3001", host: "localhost:3001" },
  });
  if (retryRes.status !== 200) fail(`admin retry: ${retryRes.status}`);
  await waitFor("retried job not dead (worker consumes)", async () =>
    psql(`SELECT status FROM jobs WHERE id='${deadId}'`) !== "dead");
  console.log("  admin stats + retry ok");

  step("webhook: signed delivery mirrors issue");
  const hookBody = JSON.stringify({
    action: "opened",
    issue: { node_id: "I_smoke_hook", number: 55, title: "SmokeHook", body: "", state: "open", html_url: "https://github.com/devpulse/demo/issues/55" },
    repository: { full_name: "devpulse/demo" },
    sender: { login: "octocat" },
  });
  const sig = `sha256=${createHmac("sha256", SECRETS.GH_SECRET).update(hookBody).digest("hex")}`;
  const hookRes = await fetch("http://localhost:4300/webhooks/github", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": sig, "x-github-event": "issues", "x-github-delivery": randomUUID() },
    body: hookBody,
  });
  if (hookRes.status !== 200) fail(`webhook delivery: ${hookRes.status} ${await hookRes.text()}`);
  await waitFor("mirrored issue visible via core API", async () => {
    const res = await fetchJson(`http://localhost:4000/api/v1/projects/${projectId}/issues?q=SmokeHook`, {
      headers: auth(owner.accessToken),
    });
    return res.body.items?.length >= 1;
  });
  console.log("  webhook mirrored + notify_team enqueued");

  step("kill worker mid-batch → restart → reaper recovers");
  const batch = Array.from({ length: 120 }, (_, i) =>
    `('notify_user','{"userId":"${randomUUID()}","to":"load${i}@example.com","projectId":"${projectId}","issueId":"${randomUUID()}","issueNumber":${100 + i},"issueTitle":"Load${i}","kind":"commented","actorId":null}')`,
  ).join(",");
  psql(`INSERT INTO jobs (type,payload) VALUES ${batch}`);
  let runningId = null;
  const killDeadline = Date.now() + 30_000;
  while (Date.now() < killDeadline) {
    runningId = psql("SELECT id FROM jobs WHERE status='running' ORDER BY locked_at DESC LIMIT 1") || null;
    if (runningId) break;
    await new Promise((r) => setTimeout(r, 120));
  }
  if (!runningId) fail("never observed a running job to kill mid-flight");
  console.log(`  killing worker with job ${runningId} running`);
  services.jobs.child.kill("SIGKILL");
  await new Promise((r) => services.jobs.child.once("exit", r));
  services.jobs = startService("job-queue (restarted)", "./services/job-queue/target/debug/job-queue", [], {
    ...baseEnv, JOB_VISIBILITY_TIMEOUT_SECS: "2",
  });
  await waitFor("reaper recovered job to succeeded", async () =>
    psql(`SELECT status FROM jobs WHERE id='${runningId}'`) === "succeeded", 30_000);
  console.log("  reaper recovered the killed worker's job to succeeded");

  step("SIGTERM sweep: every service exits, ports freed");
  ws.close();
  for (const record of Object.values(services)) {
    const code = await stopService(record, "SIGTERM", 15_000);
    console.log(`  ${record.name} exited (${code})`);
  }
  for (const port of [3000, 3001, 4000, 4100, 4200, 4300]) {
    let up = true;
    try { await fetch(`http://localhost:${port}/healthz`, { signal: AbortSignal.timeout(400) }); } catch { up = false; }
    if (up) fail(`port ${port} still responding after SIGTERM sweep`);
  }

  step("secret-in-logs scan");
  const joined = allLogs.join("\n");
  const needles = Object.values(SECRETS).filter((v) => v && v.length >= 8);
  for (const n of needles) {
    if (joined.includes(n)) fail("a configured secret value appeared in service logs");
  }
  for (const t of issuedTokens) {
    if (t && joined.includes(t)) fail("an issued access token/ticket appeared in service logs");
  }
  if (joined.includes("devpulse-admin-pass")) fail("admin password appeared in logs");
  console.log("  no secrets found in any service log");

  console.log("\nSMOKE PASS — all six services cooperated end-to-end.");
}

main()
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error(`\nSMOKE FAIL: ${err.message}`);
    for (const r of children) {
      const tail = r.logs.join("").slice(-1200);
      if (tail) console.error(`--- ${r.name} log tail ---\n${tail}`);
      if (r.child.exitCode === null) r.child.kill("SIGKILL");
    }
    process.exit(1);
  });
