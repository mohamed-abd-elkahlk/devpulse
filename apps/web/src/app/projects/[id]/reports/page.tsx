"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { use, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { RequireAuth } from "../../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../../components/states.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../../components/ui/table.js";
import { api, memberLabel, type ReportOverview, type ReportPivotRow } from "../../../../lib/api.js";
import { queryKeys } from "../../../../lib/query-keys.js";
import { formatDate } from "../../../../lib/format.js";
import { Label } from "../../../../components/ui/label.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../../components/ui/select.js";

const FLOW_COLORS = { open: "#a8a29e", in_progress: "#78716c", done: "#10b981" } as const;

function PivotTable({
  title,
  rows,
  labelFor,
}: {
  title: string;
  rows: ReportPivotRow[];
  labelFor: (key: string | null) => string;
}) {
  return (
    <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-stone-500">No data.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Key</TableHead>
              <TableHead>Open</TableHead>
              <TableHead>In progress</TableHead>
              <TableHead>Done</TableHead>
              <TableHead>Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={String(row.key)}>
                <TableCell className="font-medium">{labelFor(row.key)}</TableCell>
                <TableCell>{row.open}</TableCell>
                <TableCell>{row.in_progress}</TableCell>
                <TableCell>{row.done}</TableCell>
                <TableCell>{row.total}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

export default function ReportsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [cycleId, setCycleId] = useState("");
  const [milestoneId, setMilestoneId] = useState("");

  const membersQuery = useQuery({ queryKey: queryKeys.members(id), queryFn: () => api.listMembers(id) });
  const cyclesQuery = useQuery({ queryKey: ["cycles", id], queryFn: () => api.listCycles(id) });
  const milestonesQuery = useQuery({
    queryKey: ["milestones", id],
    queryFn: () => api.listMilestones(id),
  });
  const labelsQuery = useQuery({ queryKey: ["labels", id], queryFn: () => api.listLabels(id) });
  const typesQuery = useQuery({
    queryKey: ["issue-types", id],
    queryFn: () => api.listIssueTypes(id),
  });
  const reportQuery = useQuery({
    queryKey: ["report", id, cycleId, milestoneId],
    queryFn: () => api.getReportOverview(id, { cycleId: cycleId || null, milestoneId: milestoneId || null }),
  });
  const report: ReportOverview | undefined = reportQuery.data;

  const memberName = (userId: string | null) =>
    userId === null
      ? "Unassigned"
      : (membersQuery.data?.items ?? []).find((m) => m.userId === userId)
        ? memberLabel((membersQuery.data?.items ?? []).find((m) => m.userId === userId)!)
        : userId.slice(0, 8);
  const labelName = (labelId: string | null) =>
    (labelsQuery.data?.items ?? []).find((l) => l.id === labelId)?.name ?? (labelId ? labelId.slice(0, 8) : "—");
  const typeName = (typeId: string | null) =>
    typeId === null
      ? "Untyped"
      : ((typesQuery.data?.items ?? []).find((t) => t.id === typeId)?.name ?? typeId.slice(0, 8));

  const inputClass =
    "rounded-md border border-stone-300 px-3 py-2 text-sm dark:border-stone-700 dark:bg-stone-900";

  return (
    <RequireAuth>
      <Link href={`/projects/${id}`} className="text-sm font-medium hover:underline">
        ← Back to project
      </Link>
      <div className="mb-4 mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Reports</h1>
        <div>
          <Label htmlFor="report-cycle" className="sr-only">Cycle scope</Label>
          <Select value={cycleId || "__none__"} onValueChange={(v) => setCycleId((v === "__none__" ? "" : v))}>
            <SelectTrigger id="report-cycle" className={inputClass}>
              <SelectValue placeholder="All cycles" />
            </SelectTrigger>
            <SelectContent>
              {/* items */}<SelectItem value="__none__">All cycles</SelectItem>
            {(cyclesQuery.data?.items ?? []).map((c) => (
              <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
            ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="report-milestone" className="sr-only">Milestone scope</Label>
          <Select value={milestoneId || "__none__"} onValueChange={(v) => setMilestoneId((v === "__none__" ? "" : v))}>
            <SelectTrigger id="report-milestone" className={inputClass}>
              <SelectValue placeholder="All milestones" />
            </SelectTrigger>
            <SelectContent>
              {/* items */}<SelectItem value="__none__">All milestones</SelectItem>
            {(milestonesQuery.data?.items ?? []).map((m) => (
              <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
            ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {reportQuery.isLoading ? (
        <LoadingState label="Loading reports…" />
      ) : reportQuery.error ? (
        <ErrorState message={errorMessage(reportQuery.error)} />
      ) : !report ? (
        <EmptyState message="No report data." />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
            <h2 className="mb-2 text-sm font-semibold">Status distribution</h2>
            <ResponsiveContainer width="100%" height={140}>
              <BarChart
                layout="vertical"
                data={[
                  { name: "Open", value: report.byStatus.open },
                  { name: "In progress", value: report.byStatus.in_progress },
                  { name: "Done", value: report.byStatus.done },
                ]}
                margin={{ top: 0, right: 12, bottom: 0, left: 0 }}
              >
                <CartesianGrid horizontal={false} stroke="#e7e5e4" />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
                <YAxis type="category" dataKey="name" width={84} tick={{ fontSize: 12 }} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: "transparent" }} />
                <Bar dataKey="value" radius={[0, 4, 4, 0]} barSize={18}>
                  <Cell fill={FLOW_COLORS.open} />
                  <Cell fill={FLOW_COLORS.in_progress} />
                  <Cell fill={FLOW_COLORS.done} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
            <p className="mt-2 text-sm text-stone-500">
              {report.total} issues · {report.percentDone}% done · estimates:{" "}
              {report.estimateByStatus.open} open / {report.estimateByStatus.in_progress} in progress /{" "}
              {report.estimateByStatus.done} done pts
            </p>
          </section>

          <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
            <h2 className="mb-2 text-sm font-semibold">Flow &amp; velocity</h2>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <div>
                <dt className="text-stone-500">Done (7d)</dt>
                <dd className="text-lg font-semibold">{report.velocity.last7Days}</dd>
              </div>
              <div>
                <dt className="text-stone-500">Done (14d)</dt>
                <dd className="text-lg font-semibold">{report.velocity.last14Days}</dd>
              </div>
              <div>
                <dt className="text-stone-500">Done (window)</dt>
                <dd className="text-lg font-semibold">{report.velocity.inWindow}</dd>
              </div>
              <div>
                <dt className="text-stone-500">Avg cycle time</dt>
                <dd className="text-lg font-semibold">
                  {report.avgCycleTimeDays === null ? "—" : `${report.avgCycleTimeDays}d`}
                </dd>
              </div>
              <div>
                <dt className="text-stone-500">Avg age in Open</dt>
                <dd>{report.avgCurrentStatusAgeDays.open === null ? "—" : `${report.avgCurrentStatusAgeDays.open}d`}</dd>
              </div>
              <div>
                <dt className="text-stone-500">Avg age In progress</dt>
                <dd>{report.avgCurrentStatusAgeDays.in_progress === null ? "—" : `${report.avgCurrentStatusAgeDays.in_progress}d`}</dd>
              </div>
            </dl>
          </section>

          <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800 lg:col-span-2">
            <h2 className="mb-2 text-sm font-semibold">
              Burndown <span className="font-normal text-stone-500">(solid = remaining, dashed = ideal)</span>
            </h2>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart
                data={report.burndown.map((p) => ({
                  label: formatDate(p.date),
                  remaining: p.remaining,
                  ideal: p.ideal,
                }))}
                margin={{ top: 4, right: 12, bottom: 0, left: 0 }}
              >
                <CartesianGrid stroke="#e7e5e4" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={32} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                <Tooltip />
                <Legend />
                <Line type="monotone" dataKey="remaining" name="Remaining" stroke="#44403c" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="ideal" name="Ideal" stroke={FLOW_COLORS.open} strokeDasharray="4 3" dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </section>

          <PivotTable title="Workload by assignee" rows={report.workload} labelFor={memberName} />
          <PivotTable title="By priority" rows={report.byPriority} labelFor={(k) => k ?? "—"} />
          <PivotTable title="By issue type" rows={report.byType} labelFor={typeName} />
          <PivotTable title="By label" rows={report.byLabel} labelFor={labelName} />

          <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
            <h2 className="mb-2 text-sm font-semibold">Blocked issues</h2>
            {report.blockers.length === 0 ? (
              <p className="text-sm text-stone-500">Nothing blocked.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {report.blockers.map((b) => (
                  <li key={b.id}>
                    <Link href={`/issues/${b.id}`} className="font-medium hover:underline">
                      #{b.number} {b.title}
                    </Link>{" "}
                    <span className="text-stone-500">({b.status})</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
            <h2 className="mb-2 text-sm font-semibold">Most-changed issues (14d)</h2>
            {report.churn.length === 0 ? (
              <p className="text-sm text-stone-500">No recent churn.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {report.churn.map((c) => (
                  <li key={c.id}>
                    <Link href={`/issues/${c.id}`} className="font-medium hover:underline">
                      #{c.number} {c.title}
                    </Link>{" "}
                    <span className="text-stone-500">· {c.updates14d} updates</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800 lg:col-span-2">
            <h2 className="mb-2 text-sm font-semibold">Epics &amp; parent rollups</h2>
            {report.epics.length === 0 ? (
              <p className="text-sm text-stone-500">No parent issues with children yet.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {report.epics.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-2">
                    <Link href={`/issues/${e.id}`} className="font-medium hover:underline">
                      #{e.number} {e.title}
                    </Link>
                    <span className="text-stone-500">
                      {e.doneIssues}/{e.totalIssues} done · {e.estimateSum} pts
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800 lg:col-span-2">
            <h2 className="mb-2 text-sm font-semibold">Cumulative flow (30d)</h2>
            <ResponsiveContainer width="100%" height={240}>
              <BarChart
                data={report.cumulativeFlow.slice(-14).map((day) => ({
                  label: formatDate(day.date),
                  open: day.open,
                  in_progress: day.in_progress,
                  done: day.done,
                }))}
                margin={{ top: 4, right: 12, bottom: 0, left: 0 }}
              >
                <CartesianGrid stroke="#e7e5e4" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={24} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                <Tooltip />
                <Legend />
                <Bar dataKey="open" name="Open" stackId="flow" fill={FLOW_COLORS.open} />
                <Bar dataKey="in_progress" name="In progress" stackId="flow" fill={FLOW_COLORS.in_progress} />
                <Bar dataKey="done" name="Done" stackId="flow" fill={FLOW_COLORS.done} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </section>
        </div>
      )}
    </RequireAuth>
  );
}
