"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CalendarClock, ClipboardList, RefreshCw } from "lucide-react";
import Link from "next/link";
import { use, useState, type FormEvent } from "react";
import { RequireAuth } from "../../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../../components/states.js";
import { Button } from "../../../../components/ui/button.js";
import { Input } from "../../../../components/ui/input.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../../components/ui/table.js";
import { api } from "../../../../lib/api.js";
import { formatDateTime } from "../../../../lib/format.js";
import { Checkbox } from "../../../../components/ui/checkbox.js";
import { Label } from "../../../../components/ui/label.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../../components/ui/select.js";

const selectClass =
  "flex h-9 rounded-md border border-stone-300 bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-400 dark:border-stone-700 dark:bg-stone-900";

export default function ItsmPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const [incidentIssueId, setIncidentIssueId] = useState("");
  const [impact, setImpact] = useState("2");
  const [urgency, setUrgency] = useState("2");
  const [category, setCategory] = useState("");
  const [majorIncident, setMajorIncident] = useState(false);
  const [problemTitle, setProblemTitle] = useState("");
  const [linkProblemId, setLinkProblemId] = useState("");
  const [linkIssueId, setLinkIssueId] = useState("");
  const [changeIssueId, setChangeIssueId] = useState("");
  const [changeType, setChangeType] = useState("normal");
  const [changeRisk, setChangeRisk] = useState("medium");
  const [schedule, setSchedule] = useState<Record<string, { start: string; end: string }>>({});
  const [pirOutcome, setPirOutcome] = useState<Record<string, string>>({});

  const issuesQuery = useQuery({ queryKey: ["issues", id, "itsm"], queryFn: () => api.listIssues(id, {}) });
  const incidentsQuery = useQuery({ queryKey: ["incidents", id], queryFn: () => api.listIncidents(id) });
  const problemsQuery = useQuery({ queryKey: ["problems", id], queryFn: () => api.listProblems(id) });
  const changesQuery = useQuery({ queryKey: ["changes", id], queryFn: () => api.listChanges(id) });
  const reportQuery = useQuery({ queryKey: ["itsm-report", id], queryFn: () => api.getItsmReport(id) });

  const issues = issuesQuery.data?.items ?? [];
  const incidents = incidentsQuery.data?.items ?? [];
  const problems = problemsQuery.data?.items ?? [];
  const changes = changesQuery.data?.items ?? [];
  const report = reportQuery.data;

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["incidents", id] }),
      queryClient.invalidateQueries({ queryKey: ["problems", id] }),
      queryClient.invalidateQueries({ queryKey: ["changes", id] }),
      queryClient.invalidateQueries({ queryKey: ["itsm-report", id] }),
      queryClient.invalidateQueries({ queryKey: ["issues", id, "itsm"] }),
    ]);

  const onError = (err: unknown) => setError(errorMessage(err));
  const createIncident = useMutation({
    mutationFn: () =>
      api.createIncident(id, {
        issueId: incidentIssueId,
        impact: Number(impact),
        urgency: Number(urgency),
        category: category.trim() || undefined,
        majorIncident,
      }),
    onSuccess: invalidate,
    onError,
  });
  const resolveIncident = useMutation({
    mutationFn: (incidentId: string) => api.resolveIncident(id, incidentId),
    onSuccess: invalidate,
    onError,
  });
  const createProblem = useMutation({
    mutationFn: () => api.createProblem(id, { title: problemTitle.trim() }),
    onSuccess: async () => {
      setProblemTitle("");
      await invalidate();
    },
    onError,
  });
  const patchProblem = useMutation({
    mutationFn: (input: { problemId: string; status: string }) =>
      api.patchProblem(id, input.problemId, { status: input.status }),
    onSuccess: invalidate,
    onError,
  });
  const linkIncident = useMutation({
    mutationFn: () => api.linkProblemIncident(id, linkProblemId, linkIssueId),
    onSuccess: invalidate,
    onError,
  });
  const createChange = useMutation({
    mutationFn: () => api.createChange(id, { issueId: changeIssueId, changeType, risk: changeRisk }),
    onSuccess: invalidate,
    onError,
  });
  const cab = useMutation({
    mutationFn: (input: { changeId: string; decision: "approved" | "rejected" }) =>
      api.cabDecision(id, input.changeId, input.decision),
    onSuccess: invalidate,
    onError,
  });
  const scheduleChange = useMutation({
    mutationFn: (changeId: string) =>
      api.scheduleChange(id, changeId, new Date(schedule[changeId]?.start ?? "").toISOString(), new Date(schedule[changeId]?.end ?? "").toISOString()),
    onSuccess: invalidate,
    onError,
  });
  const implement = useMutation({
    mutationFn: (changeId: string) => api.implementChange(id, changeId),
    onSuccess: invalidate,
    onError,
  });
  const pir = useMutation({
    mutationFn: (changeId: string) => api.pirChange(id, changeId, pirOutcome[changeId] ?? "success"),
    onSuccess: invalidate,
    onError,
  });

  const busy =
    createIncident.isPending || resolveIncident.isPending || createProblem.isPending ||
    linkIncident.isPending || createChange.isPending || cab.isPending || scheduleChange.isPending ||
    implement.isPending || pir.isPending;

  const issueLabel = (issueId: string) => {
    const found = issues.find((i) => i.id === issueId);
    return found ? `${found.key ?? `#${found.number}`} ${found.title}` : issueId;
  };

  const submitIncident = (e: FormEvent) => {
    e.preventDefault();
    if (incidentIssueId) createIncident.mutate();
  };
  const submitProblem = (e: FormEvent) => {
    e.preventDefault();
    if (problemTitle.trim()) createProblem.mutate();
  };
  const submitLink = (e: FormEvent) => {
    e.preventDefault();
    if (linkProblemId && linkIssueId) linkIncident.mutate();
  };
  const submitChange = (e: FormEvent) => {
    e.preventDefault();
    if (changeIssueId) createChange.mutate();
  };

  const loading = issuesQuery.isLoading || incidentsQuery.isLoading || problemsQuery.isLoading || changesQuery.isLoading;
  const scheduledChanges = changes
    .filter((c) => c.scheduledStart)
    .sort((a, b) => (a.scheduledStart ?? "").localeCompare(b.scheduledStart ?? ""));

  return (
    <RequireAuth>
      <Link href={`/projects/${id}`} className="text-sm font-medium hover:underline">
        ← Back to project
      </Link>
      <h1 className="mb-4 mt-2 flex items-center gap-2 text-2xl font-bold">
        <ClipboardList className="size-6" aria-hidden /> ITSM
      </h1>
      {error ? (
        <div className="mb-4">
          <ErrorState message={error} />
        </div>
      ) : null}

      {report ? (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: "Open incidents", value: report.incidents.open },
            { label: "Major", value: report.incidents.major },
            { label: "MTTA (min)", value: report.incidents.mttaMinutes ?? "—" },
            { label: "MTTR (min)", value: report.incidents.mttrMinutes ?? "—" },
            { label: "SLA breaches", value: report.incidents.slaBreaches },
            { label: "PIR completion", value: report.changes.pirCompletion === null ? "—" : `${report.changes.pirCompletion}%` },
          ].map((c) => (
            <div key={c.label} className="rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
              <p className="text-xs text-stone-500">{c.label}</p>
              <p className="text-lg font-semibold">{c.value}</p>
            </div>
          ))}
        </div>
      ) : null}

      {loading ? (
        <LoadingState label="Loading ITSM…" />
      ) : issuesQuery.error ? (
        <ErrorState message={errorMessage(issuesQuery.error)} />
      ) : (
        <>
          <section className="mb-8">
            <h2 className="mb-2 flex items-center gap-2 font-semibold">
              <AlertTriangle className="size-4" aria-hidden /> Incidents
            </h2>
            <form onSubmit={submitIncident} className="mb-3 flex flex-wrap items-end gap-2">
              <div>
                <Label htmlFor="inc-issue" className="mb-1 block text-sm font-medium">Issue</Label>
                <Select value={incidentIssueId || "__none__"} onValueChange={(v) => setIncidentIssueId((v === "__none__" ? "" : v))}>
                  <SelectTrigger id="inc-issue" className={selectClass}>
                    <SelectValue placeholder="Select…" />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="__none__">Select…</SelectItem>
                  {issues.map((i) => (
                    <SelectItem key={i.id} value={i.id}>{i.key ?? `#${i.number}`} {i.title}</SelectItem>
                  ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="inc-impact" className="mb-1 block text-sm font-medium">Impact (1–3)</Label>
                <Select value={impact} onValueChange={(v) => setImpact(v)}>
                  <SelectTrigger id="inc-impact" className={selectClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="1">1</SelectItem><SelectItem value="2">2</SelectItem><SelectItem value="3">3</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="inc-urgency" className="mb-1 block text-sm font-medium">Urgency (1–3)</Label>
                <Select value={urgency} onValueChange={(v) => setUrgency(v)}>
                  <SelectTrigger id="inc-urgency" className={selectClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="1">1</SelectItem><SelectItem value="2">2</SelectItem><SelectItem value="3">3</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="inc-category" className="mb-1 block text-sm font-medium">Category</Label>
                <Input id="inc-category" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="network" className="w-36" />
              </div>
              <Label className="flex items-center gap-2 pb-2 text-sm">
                <Checkbox  checked={majorIncident} onCheckedChange={(checked) => setMajorIncident(checked === true)} /> Major
              </Label>
              <Button type="submit" size="sm" disabled={busy || !incidentIssueId}>Classify</Button>
            </form>
            {incidents.length === 0 ? (
              <EmptyState message="No incidents classified yet." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Issue</TableHead><TableHead>Impact×Urgency</TableHead><TableHead>Priority</TableHead><TableHead>Status</TableHead><TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {incidents.map((inc) => (
                    <TableRow key={inc.id}>
                      <TableCell className="font-medium">
                        <Link href={`/issues/${inc.issueId}`} className="hover:underline">{issueLabel(inc.issueId)}</Link>
                        {inc.majorIncident ? <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-medium text-red-800 dark:bg-red-950 dark:text-red-200">major</span> : null}
                      </TableCell>
                      <TableCell>{inc.impact} × {inc.urgency} = {inc.score}</TableCell>
                      <TableCell>{inc.computedPriority}</TableCell>
                      <TableCell>{inc.resolvedAt ? "resolved" : "open"}</TableCell>
                      <TableCell>
                        {!inc.resolvedAt ? (
                          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => resolveIncident.mutate(inc.id)}>Resolve</Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </section>

          <section className="mb-8">
            <h2 className="mb-2 font-semibold">Problems / known errors</h2>
            <form onSubmit={submitProblem} className="mb-3 flex flex-wrap items-end gap-2">
              <div className="min-w-56 flex-1">
                <Label htmlFor="prob-title" className="mb-1 block text-sm font-medium">Problem title</Label>
                <Input id="prob-title" required value={problemTitle} onChange={(e) => setProblemTitle(e.target.value)} placeholder="Recurring DB outages" />
              </div>
              <Button type="submit" size="sm" disabled={busy || !problemTitle.trim()}>Create problem</Button>
            </form>
            <form onSubmit={submitLink} className="mb-3 flex flex-wrap items-end gap-2">
              <div>
                <Label htmlFor="link-problem" className="mb-1 block text-sm font-medium">Problem</Label>
                <Select value={linkProblemId || "__none__"} onValueChange={(v) => setLinkProblemId((v === "__none__" ? "" : v))}>
                  <SelectTrigger id="link-problem" className={selectClass}>
                    <SelectValue placeholder="Select…" />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="__none__">Select…</SelectItem>
                  {problems.map((p) => <SelectItem key={p.id} value={p.id}>{p.title}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="link-issue" className="mb-1 block text-sm font-medium">Incident issue</Label>
                <Select value={linkIssueId || "__none__"} onValueChange={(v) => setLinkIssueId((v === "__none__" ? "" : v))}>
                  <SelectTrigger id="link-issue" className={selectClass}>
                    <SelectValue placeholder="Select…" />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="__none__">Select…</SelectItem>
                  {incidents.map((inc) => <SelectItem key={inc.id} value={inc.issueId}>{issueLabel(inc.issueId)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Button type="submit" size="sm" variant="outline" disabled={busy || !linkProblemId || !linkIssueId}>Link incident</Button>
            </form>
            {problems.length === 0 ? (
              <EmptyState message="No problems yet." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Problem</TableHead><TableHead>Status</TableHead><TableHead>Incidents</TableHead><TableHead /></TableRow>
                </TableHeader>
                <TableBody>
                  {problems.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="font-medium">{p.title}</TableCell>
                      <TableCell>{p.status}</TableCell>
                      <TableCell>{p.incidentCount}</TableCell>
                      <TableCell>
                        {p.status !== "known_error" ? (
                          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => patchProblem.mutate({ problemId: p.id, status: "known_error" })}>
                            Mark known error
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </section>

          <section className="mb-8">
            <h2 className="mb-2 flex items-center gap-2 font-semibold">
              <CalendarClock className="size-4" aria-hidden /> Changes (CAB → schedule → implement → PIR)
            </h2>
            <form onSubmit={submitChange} className="mb-3 flex flex-wrap items-end gap-2">
              <div>
                <Label htmlFor="chg-issue" className="mb-1 block text-sm font-medium">Issue</Label>
                <Select value={changeIssueId || "__none__"} onValueChange={(v) => setChangeIssueId((v === "__none__" ? "" : v))}>
                  <SelectTrigger id="chg-issue" className={selectClass}>
                    <SelectValue placeholder="Select…" />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="__none__">Select…</SelectItem>
                  {issues.map((i) => <SelectItem key={i.id} value={i.id}>{i.key ?? `#${i.number}`} {i.title}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="chg-type" className="mb-1 block text-sm font-medium">Type</Label>
                <Select value={changeType} onValueChange={(v) => setChangeType(v)}>
                  <SelectTrigger id="chg-type" className={selectClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="standard">standard</SelectItem><SelectItem value="normal">normal</SelectItem><SelectItem value="emergency">emergency</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="chg-risk" className="mb-1 block text-sm font-medium">Risk</Label>
                <Select value={changeRisk} onValueChange={(v) => setChangeRisk(v)}>
                  <SelectTrigger id="chg-risk" className={selectClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="low">low</SelectItem><SelectItem value="medium">medium</SelectItem><SelectItem value="high">high</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button type="submit" size="sm" disabled={busy || !changeIssueId}>Create change</Button>
            </form>
            {changes.length === 0 ? (
              <EmptyState message="No changes yet." />
            ) : (
              <ul className="space-y-3">
                {changes.map((c) => (
                  <li key={c.id} className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <Link href={`/issues/${c.issueId}`} className="font-medium hover:underline">{issueLabel(c.issueId)}</Link>
                      <span className="text-stone-500">{c.changeType} · risk {c.risk} · {c.status}</span>
                      {c.scheduledStart ? <span className="text-stone-500">· {formatDateTime(c.scheduledStart)} → {c.scheduledEnd ? formatDateTime(c.scheduledEnd) : ""}</span> : null}
                      {c.pir ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">PIR: {c.pir.outcome}</span> : null}
                    </div>
                    <div className="mt-2 flex flex-wrap items-end gap-2">
                      {["proposed", "cab_review"].includes(c.status) ? (
                        <>
                          <Button type="button" size="sm" disabled={busy} onClick={() => cab.mutate({ changeId: c.id, decision: "approved" })}>CAB approve</Button>
                          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => cab.mutate({ changeId: c.id, decision: "rejected" })}>CAB reject</Button>
                        </>
                      ) : null}
                      {c.status === "approved" ? (
                        <>
                          <Label className="text-xs">Start
                            <Input type="datetime-local" value={schedule[c.id]?.start ?? ""} onChange={(e) => setSchedule((s) => ({ ...s, [c.id]: { start: e.target.value, end: s[c.id]?.end ?? "" } }))} className="ml-1 w-44" />
                          </Label>
                          <Label className="text-xs">End
                            <Input type="datetime-local" value={schedule[c.id]?.end ?? ""} onChange={(e) => setSchedule((s) => ({ ...s, [c.id]: { start: s[c.id]?.start ?? "", end: e.target.value } }))} className="ml-1 w-44" />
                          </Label>
                          <Button type="button" size="sm" disabled={busy || !schedule[c.id]?.start || !schedule[c.id]?.end} onClick={() => scheduleChange.mutate(c.id)}>Schedule</Button>
                        </>
                      ) : null}
                      {c.status === "scheduled" ? (
                        <Button type="button" size="sm" disabled={busy} onClick={() => implement.mutate(c.id)}>
                          <RefreshCw aria-hidden /> Mark implemented
                        </Button>
                      ) : null}
                      {c.status === "implemented" ? (
                        <>
                          <Label className="text-xs">PIR outcome
                            <Select value={pirOutcome[c.id] ?? "success"} onValueChange={(v) => setPirOutcome((s) => ({ ...s, [c.id]: v }))}>
                              <SelectTrigger className={`${selectClass} ml-1`}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {/* items */}<SelectItem value="success">success</SelectItem><SelectItem value="partial">partial</SelectItem><SelectItem value="failed">failed</SelectItem>
                              </SelectContent>
                            </Select>
                          </Label>
                          <Button type="button" size="sm" disabled={busy} onClick={() => pir.mutate(c.id)}>Complete PIR</Button>
                        </>
                      ) : null}
                    </div>
                    {c.cabApprovals.length > 0 ? (
                      <p className="mt-1 text-xs text-stone-500">
                        CAB: {c.cabApprovals.map((a) => `${a.decision}${a.comment ? ` (${a.comment})` : ""}`).join(", ")}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <h3 className="mb-2 mt-6 font-medium">Change calendar</h3>
            {scheduledChanges.length === 0 ? (
              <p className="text-sm text-stone-500">Nothing scheduled.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {scheduledChanges.map((c) => (
                  <li key={c.id}>{c.scheduledStart ? formatDateTime(c.scheduledStart) : ""} — {issueLabel(c.issueId)} ({c.status})</li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </RequireAuth>
  );
}
