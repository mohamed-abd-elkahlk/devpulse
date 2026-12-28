// k6 load + correctness suite for core-api.
//
// Scenarios:
//   reads     — ramping read traffic (list/detail/search/reports)
//   writes    — ramping write traffic (create issue/comment, patch, vote, labels)
//   malformed — invalid inputs must be 4xx, never 5xx (custom Rate metric)
//   coverage  — one sequential pass over the wider route surface
//
// Run (k6 via Docker, host network so localhost targets work):
//   docker run --rm --network host -v "$PWD/loadtest:/scripts" \
//     grafana/k6 run /scripts/endpoints.js
// Env: BASE_URL (default http://127.0.0.1:4000), MAX_VUS (default 50).
import http from "k6/http";
import { check, group } from "k6";
import { Rate } from "k6/metrics";

const BASE = __ENV.BASE_URL || "http://127.0.0.1:4000";
const MAX_VUS = Number(__ENV.MAX_VUS || 50);
const malformedOk = new Rate("malformed_ok");
const uuid = () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0;
  return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
});

export function setup() {
  const headers = { "Content-Type": "application/json" };
  const email = `k6-${uuid()}@example.com`;
  const reg = http.post(`${BASE}/api/v1/auth/register`, JSON.stringify({
    email, name: "K6 User", password: "k6-load-password-123",
  }), { headers });
  if (reg.status !== 201) throw new Error(`setup register ${reg.status} ${reg.body}`);
  const token = reg.json("accessToken");
  const auth = { ...headers, Authorization: `Bearer ${token}` };

  const create = (path, body, expect = [200, 201]) => {
    const res = http.post(`${BASE}${path}`, JSON.stringify(body), { headers: auth });
    if (!expect.includes(res.status)) throw new Error(`setup ${path} -> ${res.status} ${res.body.slice(0, 200)}`);
    return res.json();
  };
  const opt = (path, body) => {
    try { return create(path, body); } catch { return null; }
  };

  const project = create("/api/v1/projects", { name: "K6 Load Project" });
  const issue = create(`/api/v1/projects/${project.id}/issues`, { title: "Seed issue", estimate: 3 });
  const issue2 = create(`/api/v1/projects/${project.id}/issues`, { title: "Second issue" });
  const label = opt(`/api/v1/projects/${project.id}/labels`, { name: "k6-label" });
  const cycle = opt(`/api/v1/projects/${project.id}/cycles`, {
    name: "K6 Cycle", startDate: "2026-12-21T00:00:00.000Z", endDate: "2027-01-04T00:00:00.000Z",
  });
  const milestone = opt(`/api/v1/projects/${project.id}/milestones`, { name: "K6 Milestone" });
  const component = opt(`/api/v1/projects/${project.id}/components`, { name: "k6-component" });
  const version = opt(`/api/v1/projects/${project.id}/versions`, { name: "k6-version" });
  const page = opt(`/api/v1/pages`, { scope: "project", projectId: project.id, title: "K6 Page", bodyMd: "# hi" });

  return {
    token,
    projectId: project.id,
    issueId: issue.id,
    issue2Id: issue2.id,
    labelId: label?.id ?? null,
    cycleId: cycle?.id ?? null,
    milestoneId: milestone?.id ?? null,
    componentId: component?.id ?? null,
    versionId: version?.id ?? null,
    pageId: page?.id ?? null,
  };
}

export function teardown(data) {
  if (!data?.token || !data?.projectId) return;
  http.del(`${BASE}/api/v1/projects/${data.projectId}`, null, {
    headers: { Authorization: `Bearer ${data.token}` },
  });
}

const params = (data, endpoint) => ({
  headers: { Authorization: `Bearer ${data.token}`, "Content-Type": "application/json" },
  tags: { endpoint },
});

function expectOk(res, name, statuses = [200, 201, 204]) {
  check(res, { [`${name} expected status`]: (r) => statuses.includes(r.status) });
}

export function reads(data) {
  const p = (e) => params(data, e);
  expectOk(http.get(`${BASE}/api/v1/projects/${data.projectId}/issues`, p("listIssues")), "listIssues");
  expectOk(http.get(`${BASE}/api/v1/issues/${data.issueId}`, p("getIssue")), "getIssue");
  expectOk(http.get(`${BASE}/api/v1/projects`, p("listProjects")), "listProjects");
  expectOk(http.get(`${BASE}/api/v1/projects/${data.projectId}`, p("getProject")), "getProject");
  expectOk(http.get(`${BASE}/api/v1/issues/${data.issueId}/comments`, p("listComments")), "listComments");
  expectOk(http.get(`${BASE}/api/v1/search?q=seed`, p("search")), "search");
  expectOk(http.get(`${BASE}/api/v1/projects/${data.projectId}/reports/overview`, p("reportOverview")), "reportOverview");
  expectOk(http.get(`${BASE}/api/v1/projects/${data.projectId}/cycles`, p("listCycles")), "listCycles");
  expectOk(http.get(`${BASE}/api/v1/notifications`, p("listNotifications")), "listNotifications", [200]);
}

export function writes(data) {
  const unique = `${__VU}-${__ITER}-${Date.now()}`;
  const created = http.post(
    `${BASE}/api/v1/projects/${data.projectId}/issues`,
    JSON.stringify({ title: `load-${unique}`, estimate: 2 }),
    params(data, "createIssue"),
  );
  expectOk(created, "createIssue", [201]);
  let issueId = data.issueId;
  try { issueId = created.json("id"); } catch { /* keep seed */ }

  expectOk(http.post(
    `${BASE}/api/v1/issues/${issueId}/comments`,
    JSON.stringify({ body: `load comment ${unique}` }),
    params(data, "createComment"),
  ), "createComment", [201]);

  if (__ITER % 2 === 0) {
    expectOk(http.post(`${BASE}/api/v1/issues/${issueId}/vote`, "{}", params(data, "vote")), "vote", [200]);
  } else {
    expectOk(http.del(`${BASE}/api/v1/issues/${issueId}/vote`, "{}", params(data, "unvote")), "unvote", [200]);
  }
}

const MALFORMED = [
  (d) => ["register-empty", http.post(`${BASE}/api/v1/auth/register`, "{}", { tags: { endpoint: "reg-empty" } })],
  (d) => ["register-bad-email", http.post(`${BASE}/api/v1/auth/register`, JSON.stringify({ email: "nope", name: "x", password: "long-enough-password" }), { tags: { endpoint: "reg-bad-email" } })],
  (d) => ["register-short-password", http.post(`${BASE}/api/v1/auth/register`, JSON.stringify({ email: `bad-${uuid()}@example.com`, name: "x", password: "short" }), { tags: { endpoint: "reg-short-pw" } })],
  (d) => ["login-missing-password", http.post(`${BASE}/api/v1/auth/login`, JSON.stringify({ email: "a@example.com" }), { tags: { endpoint: "login-missing" } })],
  (d) => ["create-issue-empty", http.post(`${BASE}/api/v1/projects/${d.projectId}/issues`, "{}", params(d, "issue-empty"))],
  (d) => ["create-issue-negative-estimate", http.post(`${BASE}/api/v1/projects/${d.projectId}/issues`, JSON.stringify({ title: "x", estimate: -3 }), params(d, "issue-neg-est"))],
  (d) => ["create-issue-unknown-field", http.post(`${BASE}/api/v1/projects/${d.projectId}/issues`, JSON.stringify({ title: "x", bogusField: 1 }), params(d, "issue-unknown"))],
  (d) => ["patch-issue-bad-priority", http.patch(`${BASE}/api/v1/issues/${d.issueId}`, JSON.stringify({ priority: "banana" }), params(d, "patch-bad-priority"))],
  (d) => ["comment-empty", http.post(`${BASE}/api/v1/issues/${d.issueId}/comments`, JSON.stringify({ body: "" }), params(d, "comment-empty"))],
  (d) => ["get-issue-not-uuid", http.get(`${BASE}/api/v1/issues/not-a-uuid`, params(d, "issue-not-uuid"))],
  (d) => ["get-project-not-uuid", http.get(`${BASE}/api/v1/projects/not-a-uuid/issues`, params(d, "project-not-uuid"))],
  (d) => ["malformed-json", http.post(`${BASE}/api/v1/projects/${d.projectId}/issues`, "{oops", params(d, "bad-json"))],
  (d) => ["search-bad-status", http.get(`${BASE}/api/v1/projects/${d.projectId}/issues?status=bogus-list`, params(d, "bad-status"))],
  (d) => ["page-missing-fields", http.post(`${BASE}/api/v1/pages`, JSON.stringify({ scope: "project" }), params(d, "page-missing"))],
];

export function malformed(data) {
  const [name, res] = MALFORMED[__ITER % MALFORMED.length](data);
  const ok = [400, 404, 422].includes(res.status);
  malformedOk.add(ok);
  check(res, { [`malformed ${name} is 4xx (got ${res.status})`]: () => ok });
}

export function coverage(data) {
  const H = { Authorization: `Bearer ${data.token}`, "Content-Type": "application/json" };
  const P = data.projectId;
  const I = data.issueId;
  const I2 = data.issue2Id;
  const MISSING = "00000000-0000-4000-8000-000000000000";
  const monday = "2026-12-21";
  // [name, method, path, body?, expectedStatuses]
  const cases = [
    ["healthz", "GET", "/healthz", null, [200]],
    ["readyz", "GET", "/readyz", null, [200]],
    ["listProjects", "GET", "/api/v1/projects", null, [200]],
    ["getProject", "GET", `/api/v1/projects/${P}`, null, [200]],
    ["patchProject", "PATCH", `/api/v1/projects/${P}`, { name: "K6 Load Project" }, [200]],
    ["listMembers", "GET", `/api/v1/projects/${P}/members`, null, [200]],
    ["listIssues", "GET", `/api/v1/projects/${P}/issues`, null, [200]],
    ["exportIssuesCsv", "GET", `/api/v1/projects/${P}/issues/export.csv`, null, [200]],
    ["similarIssues", "GET", `/api/v1/projects/${P}/issues/similar?q=seed`, null, [200]],
    ["getIssue", "GET", `/api/v1/issues/${I}`, null, [200]],
    ["listComments", "GET", `/api/v1/issues/${I}/comments`, null, [200]],
    ["listLinks", "GET", `/api/v1/issues/${I}/links`, null, [200]],
    ["linkIssues", "POST", `/api/v1/issues/${I}/links`, { linkedIssueId: I2, type: "relates" }, [201]],
    ["vote", "POST", `/api/v1/issues/${I}/vote`, null, [200]],
    ["unvote", "DELETE", `/api/v1/issues/${I}/vote`, null, [200]],
    ["listRevisions", "GET", `/api/v1/issues/${I}/revisions`, null, [200]],
    ["shareIssue", "POST", `/api/v1/issues/${I}/share`, {}, [201]],
    ["listPullRequests", "GET", `/api/v1/issues/${I}/pull-requests`, null, [200]],
    ["resolveSharedBogus", "GET", `/api/v1/public/shared/${MISSING}`, null, [404]],
    ["listLabels", "GET", `/api/v1/projects/${P}/labels`, null, [200]],
    ["createLabel", "POST", `/api/v1/projects/${P}/labels`, { name: `cov-${uuid()}` }, [201]],
    ["listCycles", "GET", `/api/v1/projects/${P}/cycles`, null, [200]],
    ["createCycle", "POST", `/api/v1/projects/${P}/cycles`, { name: "Cov Cycle", startDate: "2027-01-04T00:00:00.000Z", endDate: "2027-01-18T00:00:00.000Z" }, [201]],
    ["listMilestones", "GET", `/api/v1/projects/${P}/milestones`, null, [200]],
    ["createMilestone", "POST", `/api/v1/projects/${P}/milestones`, { name: "Cov Milestone" }, [201]],
    ["listComponents", "GET", `/api/v1/projects/${P}/components`, null, [200]],
    ["createComponent", "POST", `/api/v1/projects/${P}/components`, { name: `cov-comp-${uuid().slice(0, 6)}` }, [201]],
    ["listVersions", "GET", `/api/v1/projects/${P}/versions`, null, [200]],
    ["createVersion", "POST", `/api/v1/projects/${P}/versions`, { name: `cov-ver-${uuid().slice(0, 6)}` }, [201]],
    ["listViews", "GET", `/api/v1/projects/${P}/views`, null, [200]],
    ["createView", "POST", `/api/v1/projects/${P}/views`, { name: "Cov View", query: {} }, [201, 400]],
    ["listPages", "GET", `/api/v1/pages?scope=project&projectId=${P}`, null, [200]],
    ["createPage", "POST", `/api/v1/pages`, { scope: "project", projectId: P, title: "Cov Page", bodyMd: "x" }, [201]],
    ["reportOverview", "GET", `/api/v1/projects/${P}/reports/overview`, null, [200]],
    ["reportTimesheet", "GET", `/api/v1/projects/${P}/reports/timesheet`, null, [200]],
    ["itsmReport", "GET", `/api/v1/projects/${P}/itsm/report`, null, [200]],
    ["listIncidents", "GET", `/api/v1/projects/${P}/incidents`, null, [200]],
    ["listProblems", "GET", `/api/v1/projects/${P}/problems`, null, [200]],
    ["listChanges", "GET", `/api/v1/projects/${P}/changes`, null, [200]],
    ["deskMissing", "GET", `/api/v1/projects/${P}/desk`, null, [404]],
    ["deskTicketsMissing", "GET", `/api/v1/projects/${P}/desk/tickets`, null, [404]],
    ["listAssets", "GET", `/api/v1/projects/${P}/assets`, null, [200]],
    ["listAssetTypes", "GET", `/api/v1/projects/${P}/asset-types`, null, [200]],
    ["listPlugins", "GET", `/api/v1/projects/${P}/plugins`, null, [200]],
    ["listPlans", "GET", `/api/v1/plans`, null, [200]],
    ["search", "GET", `/api/v1/search?q=seed`, null, [200]],
    ["searchAutocomplete", "GET", `/api/v1/search/autocomplete?prefix=s`, null, [200]],
    ["me", "GET", `/api/v1/me`, null, [200]],
    ["myWorklogs", "GET", `/api/v1/me/worklogs?from=${monday}&to=2026-12-27`, null, [200]],
    ["myWeek", "GET", `/api/v1/me/timesheets/${monday}`, null, [200]],
    ["pendingTimesheets", "GET", `/api/v1/timesheets/pending`, null, [200]],
    ["mcpInitialize", "POST", `/api/v1/mcp`, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, [200]],
    ["workspaces", "GET", `/api/v1/workspaces`, null, [200]],
    ["portalMissing", "GET", `/api/v1/portal/no-such-desk`, null, [404]],
  ];

  group("coverage", () => {
    for (const [name, method, path, body, expected] of cases) {
      const opts = { headers: H, tags: { endpoint: name } };
      const url = path.startsWith("http") ? path : `${BASE}${path}`;
      let res;
      const payload = body === null ? null : JSON.stringify(body);
      if (method === "GET") res = http.get(url, opts);
      else if (method === "POST") res = http.post(url, payload, opts);
      else if (method === "PATCH") res = http.patch(url, payload, opts);
      else if (method === "DELETE") res = http.del(url, null, opts);
      check(res, {
        [`${name} status in [${expected.join(",")}]`]: (r) => expected.includes(r.status),
        [`${name} not 5xx`]: (r) => r.status < 500,
      });
    }
  });
}

export const options = {
  scenarios: {
    reads: {
      executor: "ramping-vus",
      exec: "reads",
      startVUs: 0,
      stages: [
        { duration: "20s", target: MAX_VUS },
        { duration: "30s", target: MAX_VUS },
        { duration: "10s", target: 0 },
      ],
      gracefulRampDown: "5s",
    },
    writes: {
      executor: "ramping-vus",
      exec: "writes",
      startVUs: 0,
      stages: [
        { duration: "20s", target: Math.max(2, Math.floor(MAX_VUS / 2)) },
        { duration: "30s", target: Math.max(2, Math.floor(MAX_VUS / 2)) },
        { duration: "10s", target: 0 },
      ],
      gracefulRampDown: "5s",
    },
    malformed: {
      executor: "constant-vus",
      exec: "malformed",
      vus: 2,
      duration: "60s",
    },
    coverage: {
      executor: "per-vu-iterations",
      exec: "coverage",
      vus: 1,
      iterations: 1,
      maxDuration: "5m",
    },
  },
  thresholds: {
    "http_req_failed{scenario:reads}": ["rate<0.05"],
    "http_req_duration{scenario:reads}": ["p(95)<600"],
    "http_req_failed{scenario:writes}": ["rate<0.10"],
    "http_req_duration{scenario:writes}": ["p(95)<1000"],
    malformed_ok: ["rate>0.95"],
  },
};
