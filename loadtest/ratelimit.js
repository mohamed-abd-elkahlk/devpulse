// k6 rate-limit probes: burst each rate-limited public endpoint until the
// limiter fires, and assert the allowed count matches the configured limit.
//
// Limits (CONTRACTS §0/§5, code):
//   POST /api/v1/auth/register        5/min/IP
//   POST /api/v1/auth/login           5/min/IP:email
//   POST /api/v1/auth/otp/request     5/min/IP:email
//   POST /api/v1/auth/otp/verify      10/min/IP:email
//   POST /api/v1/auth/refresh         30/min/IP:cookie-fingerprint
//   POST /api/v1/integrations/inbound/:hookId  60/min/hook (after secret check)
//   POST /webhooks/github|forgejo     600/min/IP (webhook-api)
//
// Run (host network so localhost targets work):
//   docker run --rm --network host -v "$PWD/loadtest:/scripts" \
//     grafana/k6 run /scripts/ratelimit.js
// Env: BASE_URL (core-api, default http://127.0.0.1:4000),
//      WH_URL (webhook-api, default http://127.0.0.1:4300).
// NOTE: probes consume real quota for their IP/key — run against a dev/test
// stack, not shared production. Window is 60s; wait a minute between runs.
import http from "k6/http";
import { check } from "k6";

const BASE = __ENV.BASE_URL || "http://127.0.0.1:4000";
const WH = __ENV.WH_URL || "http://127.0.0.1:4300";
const ORIGIN = { Origin: "http://localhost:3000" };

export function setup() {
  const email = `rl-main-${Date.now()}@example.com`;
  const reg = http.post(`${BASE}/api/v1/auth/register`, JSON.stringify({
    email, name: "RL Main", password: "rl-probe-password-123",
  }), { headers: { "Content-Type": "application/json" } });
  if (reg.status !== 201) throw new Error(`setup register ${reg.status} ${reg.body.slice(0, 200)}`);
  const token = reg.json("accessToken");
  const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  const proj = http.post(`${BASE}/api/v1/projects`, JSON.stringify({ name: "RL Probe Project" }), { headers: auth });
  const project = proj.json();

  const hookRes = http.post(`${BASE}/api/v1/projects/${project.id}/integrations/inbound`, JSON.stringify({ name: "rl-hook" }), { headers: auth });
  const hook = hookRes.json();
  if (!hook.id || !hook.secret) throw new Error(`setup hook ${hookRes.status} ${hookRes.body.slice(0, 200)}`);

  return { email, token, projectId: project.id, hookId: hook.id, hookSecret: hook.secret };
}

export function teardown(data) {
  if (!data?.token || !data?.projectId) return;
  http.del(`${BASE}/api/v1/projects/${data.projectId}`, null, {
    headers: { Authorization: `Bearer ${data.token}` },
  });
}

/** Burst `attempt()` until a 429 (or cap); returns allowed (non-429) count. */
function burst(attempt, cap) {
  let allowed = 0;
  for (let i = 0; i < cap; i++) {
    const res = attempt(i);
    if (res.status === 429) return allowed;
    allowed++;
  }
  return allowed;
}

export function registerProbe() {
  // setup() already consumed 1 register slot from this IP in this window.
  const allowed = burst((i) => http.post(`${BASE}/api/v1/auth/register`, JSON.stringify({
    email: `rl-reg-${Date.now()}-${i}@example.com`, name: "RL", password: "rl-probe-password-123",
  }), { headers: { "Content-Type": "application/json" }, tags: { endpoint: "rl-register" } }), 12);
  console.log(`register: allowed=${allowed} before 429 (limit 5/min/IP, setup used 1)`);
  check(null, { "register: 429 within cap": () => allowed >= 1 && allowed <= 5 });
}

export function loginProbe(data) {
  const allowed = burst(() => http.post(`${BASE}/api/v1/auth/login`, JSON.stringify({
    email: data.email, password: "wrong-password-123",
  }), { headers: { "Content-Type": "application/json" }, tags: { endpoint: "rl-login" } }), 12);
  console.log(`login: allowed=${allowed} before 429 (limit 5/min/IP:email)`);
  check(null, { "login: exactly 5 allowed then 429": () => allowed === 5 });
}

export function otpRequestProbe() {
  const email = `rl-otp-${Date.now()}@example.com`;
  const allowed = burst(() => http.post(`${BASE}/api/v1/auth/otp/request`, JSON.stringify({ email }),
    { headers: { "Content-Type": "application/json" }, tags: { endpoint: "rl-otp-request" } }), 12);
  console.log(`otp/request: allowed=${allowed} before 429 (limit 5/min/IP:email)`);
  check(null, { "otp/request: exactly 5 allowed then 429": () => allowed === 5 });
}

export function otpVerifyProbe() {
  const email = `rl-otpv-${Date.now()}@example.com`;
  const allowed = burst(() => http.post(`${BASE}/api/v1/auth/otp/verify`, JSON.stringify({ email, code: "123456" }),
    { headers: { "Content-Type": "application/json" }, tags: { endpoint: "rl-otp-verify" } }), 20);
  console.log(`otp/verify: allowed=${allowed} before 429 (limit 10/min/IP:email)`);
  check(null, { "otp/verify: exactly 10 allowed then 429": () => allowed === 10 });
}

export function refreshProbe() {
  const cookie = "dp_refresh=bogus-refresh-token-for-limit-probe";
  const allowed = burst(() => http.post(`${BASE}/api/v1/auth/refresh`, null, {
    headers: { Cookie: cookie, ...ORIGIN },
    tags: { endpoint: "rl-refresh" },
  }), 45);
  console.log(`refresh: allowed=${allowed} before 429 (limit 30/min/IP:fingerprint)`);
  check(null, { "refresh: exactly 30 allowed then 429": () => allowed === 30 });
}

export function hookProbe(data) {
  const allowed = burst((i) => http.post(`${BASE}/api/v1/integrations/inbound/${data.hookId}`, JSON.stringify({
    action: "create", title: `rl-hook-issue-${i}`,
  }), {
    headers: { "Content-Type": "application/json", "x-webhook-secret": data.hookSecret },
    tags: { endpoint: "rl-inbound-hook" },
  }), 80);
  console.log(`inbound hook: allowed=${allowed} before 429 (limit 60/min/hook)`);
  check(null, { "inbound hook: exactly 60 allowed then 429": () => allowed === 60 });
}

export function webhookProbe() {
  const sig = `sha256=${"0".repeat(64)}`;
  const allowed = burst((i) => http.post(`${WH}/webhooks/github`, "{}", {
    headers: {
      "Content-Type": "application/json",
      "x-hub-signature-256": sig,
      "x-github-event": "issues",
      "x-github-delivery": `rl-probe-${Date.now()}-${i}`,
    },
    tags: { endpoint: "rl-webhook" },
  }), 700);
  console.log(`webhook-api: allowed=${allowed} before 429 (limit 600/min/IP)`);
  check(null, { "webhook-api: exactly 600 allowed then 429": () => allowed === 600 });
}

export const options = {
  scenarios: {
    register: { executor: "per-vu-iterations", exec: "registerProbe", vus: 1, iterations: 1, maxDuration: "3m" },
    login: { executor: "per-vu-iterations", exec: "loginProbe", vus: 1, iterations: 1, maxDuration: "3m" },
    otpRequest: { executor: "per-vu-iterations", exec: "otpRequestProbe", vus: 1, iterations: 1, maxDuration: "3m" },
    otpVerify: { executor: "per-vu-iterations", exec: "otpVerifyProbe", vus: 1, iterations: 1, maxDuration: "3m" },
    refresh: { executor: "per-vu-iterations", exec: "refreshProbe", vus: 1, iterations: 1, maxDuration: "3m" },
    hook: { executor: "per-vu-iterations", exec: "hookProbe", vus: 1, iterations: 1, maxDuration: "3m" },
    webhook: { executor: "per-vu-iterations", exec: "webhookProbe", vus: 1, iterations: 1, maxDuration: "5m" },
  },
};
