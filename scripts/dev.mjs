#!/usr/bin/env node
/**
 * One-command dev stack: infra (postgres/redis/mailpit) + all six services
 * in dev mode (tsx watch / next dev / cargo run), logs prefixed per service.
 * Ctrl-C (SIGINT/SIGTERM) stops every child process group cleanly.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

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
const env = { ...process.env, ...fileEnv };

if (!existsSync(join(ROOT, ".env"))) {
  console.error("No .env found — run: cp .env.example .env");
  process.exit(1);
}

console.log("== infra (postgres, redis, mailpit)");
const infra = spawnSync("docker", ["compose", "up", "-d", "postgres", "redis", "mailpit"], {
  cwd: ROOT,
  stdio: "inherit",
});
if (infra.status !== 0) process.exit(infra.status ?? 1);

// Central log files: every service's output is tee'd to logs/<service>.log
// (rotated at 10MB to <service>-<epoch>.log). Alloy (compose profile
// "observability") tails these files and ships them to Loki → Grafana.
const LOGS_DIR = join(ROOT, "logs");
mkdirSync(LOGS_DIR, { recursive: true });
const LOG_ROTATE_BYTES = 10 * 1024 * 1024;
const logSizes = new Map();
function appendLogFile(name, text) {
  const active = join(LOGS_DIR, `${name}.log`);
  if (!logSizes.has(name)) {
    try { logSizes.set(name, statSync(active).size); } catch { logSizes.set(name, 0); }
  }
  try { appendFileSync(active, text); } catch { return; }
  const size = (logSizes.get(name) ?? 0) + Buffer.byteLength(text);
  logSizes.set(name, size);
  if (size > LOG_ROTATE_BYTES) {
    try { renameSync(active, join(LOGS_DIR, `${name}-${Date.now()}.log`)); } catch { /* tailer may hold it briefly */ }
    logSizes.set(name, 0);
  }
}

const children = [];
function start(name, cmd, args, cwd = ROOT) {
  const child = spawn(cmd, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true, // own process group: shutdown kills wrapper + grandchildren
  });
  const prefix = (chunk) => {
    const text = chunk.toString();
    appendLogFile(name, text);
    for (const line of text.split("\n")) {
      if (line) console.log(`[${name}] ${line}`);
    }
  };
  child.stdout.on("data", prefix);
  child.stderr.on("data", prefix);
  child.on("exit", (code, signal) => {
    if (!stopping) console.error(`[${name}] exited unexpectedly (code=${code} signal=${signal})`);
  });
  children.push({ name, child });
  console.log(`[${name}] starting (pid ${child.pid})`);
  return child;
}

async function waitFor(label, fn, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await fn()) {
        console.log(`[${label}] ready`);
        return;
      }
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  console.error(`Timed out waiting for ${label}`);
  await shutdown(1);
}

let stopping = false;
async function shutdown(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  console.log("\n== stopping all services");
  for (const { name, child } of children) {
    if (child.exitCode !== null) continue;
    try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill("SIGTERM"); }
    console.log(`[${name}] SIGTERM sent`);
  }
  await Promise.race([
    Promise.all(children.map(({ child }) => new Promise((r) => child.once("exit", r)))),
    new Promise((r) => setTimeout(r, 10_000)),
  ]);
  for (const { name, child } of children) {
    if (child.exitCode === null) {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
      console.log(`[${name}] SIGKILL after timeout`);
    }
  }
  process.exit(exitCode);
}
process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

for (const port of [3000, 3001, 4000, 4100, 4200, 4300, 4400]) {
  try {
    await fetch(`http://localhost:${port}/healthz`, { signal: AbortSignal.timeout(400) });
    console.error(`Port ${port} already responding — stop the existing dev servers first (or Ctrl-C this script if it is them).`);
    process.exit(1);
  } catch { /* free */ }
}

start("core-api", "pnpm", ["--filter", "@devpulse/core-api", "run", "dev"]);
start("webhook-api", "pnpm", ["--filter", "@devpulse/webhook-api", "run", "dev"]);
start("job-queue", "cargo", ["run", "--manifest-path", "services/job-queue/Cargo.toml"]);
start("ws-service", "cargo", ["run", "--manifest-path", "services/ws-service/Cargo.toml"]);
start("web", "pnpm", ["--filter", "@devpulse/web", "run", "dev"]);
start("admin", "pnpm", ["--filter", "@devpulse/admin", "run", "dev"]);

await waitFor("core-api", async () => (await fetch("http://localhost:4000/healthz")).ok);
await waitFor("webhook-api", async () => (await fetch("http://localhost:4300/healthz")).ok);
await waitFor("job-queue", async () => (await fetch("http://localhost:4100/healthz")).ok);
await waitFor("ws-service", async () => (await fetch("http://localhost:4200/healthz")).ok);
await waitFor("web", async () => (await fetch("http://localhost:3000/login")).ok);
await waitFor("admin", async () => (await fetch("http://localhost:3001/login")).ok);

console.log(`
== DevPulse dev stack ready
   web      http://localhost:3000   demo@devpulse.local / devpulse-demo-pass
   admin    http://localhost:3001   admin / devpulse-admin-pass
   core-api http://localhost:4000/healthz
   logs     logs/ (central files) + Grafana http://localhost:3031 (docker compose --profile observability up -d)
   mailpit  http://localhost:8025   (sent mail)
   Ctrl-C stops everything`);
