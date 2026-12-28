"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { use, useState } from "react";
import { RequireAuth } from "../../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../../components/states.js";
import { api, memberLabel, type ReportOverview, type ReportPivotRow } from "../../../../lib/api.js";
import { queryKeys } from "../../../../lib/query-keys.js";

function Bar({ label, value, max, suffix }: { label: string; value: number; max: number; suffix?: string }) {
  const pct = max > 0 ? Math.round((value / max) * 100) : 0;
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="w-28 shrink-0 text-stone-500">{label}</span>
      <span className="h-3 flex-1 overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800">
        <span className="block h-full bg-stone-700 dark:bg-stone-300" style={{ width: `${pct}%` }} />
      </span>
      <span className="w-16 shrink-0 text-right font-medium">
        {value}
        {suffix ? ` ${suffix}` : ""}
      </span>
    </div>
  );
}

function Sparkline({ points, ideal }: { points: number[]; ideal?: number[] }) {
  const max = Math.max(1, ...points, ...(ideal ?? []));
  const w = 560;
  const h = 120;
  const x = (i: number) => (points.length <= 1 ? 0 : (i / (points.length - 1)) * w);
  const y = (v: number) => h - (v / max) * (h - 8) - 4;
  const line = points.map((p, i) => `${x(i)},${y(p)}`).join(" ");
  const idealLine = ideal?.map((p, i) => `${x(i)},${y(p)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label="Remaining issues over time">
      {idealLine ? (
        <polyline points={idealLine} fill="none" strokeWidth="1.5" strokeDasharray="4 3" className="stroke-stone-400" />
      ) : null}
      <polyline points={line} fill="none" strokeWidth="2" className="stroke-stone-800 dark:stroke-stone-100" />
    </svg>
  );
}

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
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase text-stone-500">
            <tr>
              <th className="py-1 pr-2">Key</th>
              <th className="py-1 pr-2">Open</th>
              <th className="py-1 pr-2">In progress</th>
              <th className="py-1 pr-2">Done</th>
              <th className="py-1">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={String(row.key)} className="border-t border-stone-100 dark:border-stone-800">
                <td className="py-1 pr-2 font-medium">{labelFor(row.key)}</td>
                <td className="py-1 pr-2">{row.open}</td>
                <td className="py-1 pr-2">{row.in_progress}</td>
                <td className="py-1 pr-2">{row.done}</td>
                <td className="py-1">{row.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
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
          <label htmlFor="report-cycle" className="sr-only">Cycle scope</label>
          <select id="report-cycle" value={cycleId} onChange={(e) => setCycleId(e.target.value)} className={inputClass}>
            <option value="">All cycles</option>
            {(cyclesQuery.data?.items ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="report-milestone" className="sr-only">Milestone scope</label>
          <select id="report-milestone" value={milestoneId} onChange={(e) => setMilestoneId(e.target.value)} className={inputClass}>
            <option value="">All milestones</option>
            {(milestonesQuery.data?.items ?? []).map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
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
            <div className="space-y-1.5">
              <Bar label="Open" value={report.byStatus.open} max={report.total} />
              <Bar label="In progress" value={report.byStatus.in_progress} max={report.total} />
              <Bar label="Done" value={report.byStatus.done} max={report.total} />
            </div>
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
            <Sparkline
              points={report.burndown.map((p) => p.remaining)}
              ideal={report.burndown.map((p) => p.ideal)}
            />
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
            <div className="space-y-1">
              {report.cumulativeFlow.slice(-14).map((day) => {
                const totalDay = day.open + day.in_progress + day.done;
                const pct = (n: number) => (totalDay === 0 ? 0 : Math.round((n / totalDay) * 100));
                return (
                  <div key={day.date} className="flex items-center gap-2 text-xs">
                    <span className="w-24 shrink-0 text-stone-500">{new Date(day.date).toLocaleDateString()}</span>
                    <span className="flex h-3 flex-1 overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800">
                      <span className="bg-stone-300 dark:bg-stone-600" style={{ width: `${pct(day.open)}%` }} />
                      <span className="bg-stone-500 dark:bg-stone-400" style={{ width: `${pct(day.in_progress)}%` }} />
                      <span className="bg-emerald-500" style={{ width: `${pct(day.done)}%` }} />
                    </span>
                    <span className="w-40 shrink-0 text-stone-500">
                      {day.open} open · {day.in_progress} doing · {day.done} done
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}
    </RequireAuth>
  );
}
