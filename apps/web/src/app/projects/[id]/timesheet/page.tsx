"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { addDays, addWeeks, format, startOfWeek } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { use, useState } from "react";
import { RequireAuth } from "../../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../../components/states.js";
import { Button } from "../../../../components/ui/button.js";
import { Input } from "../../../../components/ui/input.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../../components/ui/table.js";
import { api } from "../../../../lib/api.js";

const toKey = (d: Date) => format(d, "yyyy-MM-dd");

export default function TimesheetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const queryClient = useQueryClient();
  const [weekOffset, setWeekOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const monday = addWeeks(startOfWeek(new Date(), { weekStartsOn: 1 }), weekOffset);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const weekStart = toKey(monday);
  const weekEnd = toKey(addDays(monday, 6));

  const issuesQuery = useQuery({
    queryKey: ["issues", id, "timesheet"],
    queryFn: () => api.listIssues(id, {}),
  });
  const myWeekQuery = useQuery({
    queryKey: ["my-timesheet", weekStart],
    queryFn: () => api.getMyWeek(weekStart),
  });
  const pendingQuery = useQuery({
    queryKey: ["timesheets-pending"],
    queryFn: () => api.listPendingTimesheets(),
  });

  const status = myWeekQuery.data?.status ?? "draft";
  const editable = status === "draft" || status === "rejected";
  const minutesByIssueDay = new Map<string, number>();
  for (const e of myWeekQuery.data?.entries ?? []) {
    minutesByIssueDay.set(`${e.issueId}|${e.date}`, e.minutes);
  }
  const issueIdsWithEntries = [...new Set((myWeekQuery.data?.entries ?? []).map((e) => e.issueId))];
  const rows = [
    ...(issuesQuery.data?.items ?? []),
    ...(myWeekQuery.data?.entries ?? [])
      .map((e) => e.issue)
      .filter((i): i is NonNullable<typeof i> => Boolean(i))
      .filter((i) => !(issuesQuery.data?.items ?? []).some((x) => x.id === i.id))
      .map((i) => ({ id: i.id, number: i.number, title: i.title, key: null as string | null })),
  ].filter((row, idx, arr) => arr.findIndex((r) => r.id === row.id) === idx);
  void issueIdsWithEntries;

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["my-timesheet", weekStart] }),
      queryClient.invalidateQueries({ queryKey: ["timesheets-pending"] }),
    ]);

  const saveCellMutation = useMutation({
    mutationFn: (input: { issueId: string; date: string; minutes: number }) =>
      api.upsertWorklog(input),
    onSuccess: invalidate,
    onError: (err) => setError(errorMessage(err)),
  });
  const submitMutation = useMutation({
    mutationFn: () => api.submitMyWeek(weekStart),
    onSuccess: invalidate,
    onError: (err) => setError(errorMessage(err)),
  });
  const reviewMutation = useMutation({
    mutationFn: (input: { userId: string; weekStart: string; action: "approve" | "reject" | "lock" }) =>
      api.reviewTimesheet(input.userId, input.weekStart, input.action),
    onSuccess: invalidate,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <RequireAuth>
      <Link href={`/projects/${id}`} className="text-sm font-medium hover:underline">
        ← Back to project
      </Link>
      <div className="mb-4 mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Timesheet</h1>
        <div className="flex items-center gap-1">
          <Button type="button" variant="outline" size="icon" aria-label="Previous week" onClick={() => setWeekOffset((o) => o - 1)}>
            <ChevronLeft />
          </Button>
          <span className="min-w-44 text-center text-sm font-medium">
            {format(monday, "MMM d")} – {format(addDays(monday, 6), "MMM d, yyyy")}
          </span>
          <Button type="button" variant="outline" size="icon" aria-label="Next week" onClick={() => setWeekOffset((o) => o + 1)}>
            <ChevronRight />
          </Button>
        </div>
        <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs font-medium dark:bg-stone-800">
          {status} · {myWeekQuery.data?.totalMinutes ?? 0} min
        </span>
        {editable ? (
          <Button type="button" size="sm" disabled={submitMutation.isPending} onClick={() => submitMutation.mutate()}>
            Submit week
          </Button>
        ) : null}
      </div>
      {error ? (
        <div className="mb-4">
          <ErrorState message={error} />
        </div>
      ) : null}

      {issuesQuery.isLoading || myWeekQuery.isLoading ? (
        <LoadingState label="Loading timesheet…" />
      ) : issuesQuery.error ? (
        <ErrorState message={errorMessage(issuesQuery.error)} />
      ) : rows.length === 0 ? (
        <EmptyState message="No issues in this project yet — create one first, then log time here." />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Issue</TableHead>
              {days.map((d) => (
                <TableHead key={toKey(d)} className="w-24">
                  {format(d, "EEE d")}
                </TableHead>
              ))}
              <TableHead className="w-20">Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((issue) => {
              const rowTotal = days.reduce(
                (sum, d) => sum + (minutesByIssueDay.get(`${issue.id}|${toKey(d)}`) ?? 0),
                0,
              );
              return (
                <TableRow key={issue.id}>
                  <TableCell className="font-medium">
                    <Link href={`/issues/${issue.id}`} className="hover:underline">
                      {issue.key ?? `#${issue.number}`} {issue.title}
                    </Link>
                  </TableCell>
                  {days.map((d) => {
                    const key = `${issue.id}|${toKey(d)}`;
                    return (
                      <TableCell key={key}>
                        <Input
                          type="number"
                          min={0}
                          max={1440}
                          disabled={!editable}
                          defaultValue={minutesByIssueDay.get(key) ?? ""}
                          aria-label={`${issue.title} ${format(d, "MMM d")}`}
                          onBlur={(e) => {
                            const minutes = Number(e.target.value);
                            if (!Number.isFinite(minutes) || minutes <= 0) return;
                            if (minutes === (minutesByIssueDay.get(key) ?? 0)) return;
                            saveCellMutation.mutate({ issueId: issue.id, date: toKey(d), minutes });
                          }}
                        />
                      </TableCell>
                    );
                  })}
                  <TableCell className="font-medium">{rowTotal || "—"}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <p className="mt-2 text-xs text-stone-500">
        Minutes are saved per cell when you leave the field. Submitted weeks lock editing until rejected.
      </p>

      {(pendingQuery.data?.items ?? []).length > 0 ? (
        <section className="mt-8">
          <h2 className="mb-2 font-semibold">Pending approvals</h2>
          <ul className="space-y-2">
            {(pendingQuery.data?.items ?? []).map((p) => (
              <li key={`${p.userId}-${p.weekStart}`} className="flex flex-wrap items-center gap-2 rounded-md border border-stone-200 px-3 py-2 text-sm dark:border-stone-800">
                <span className="flex-1">
                  <span className="font-medium">{p.user.name}</span>{" "}
                  <span className="text-stone-500">· week of {p.weekStart} · {p.totalMinutes} min</span>
                </span>
                <Button type="button" size="sm" disabled={reviewMutation.isPending} onClick={() => reviewMutation.mutate({ userId: p.userId, weekStart: p.weekStart, action: "approve" })}>
                  Approve
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={reviewMutation.isPending} onClick={() => reviewMutation.mutate({ userId: p.userId, weekStart: p.weekStart, action: "reject" })}>
                  Reject
                </Button>
                <Button type="button" size="sm" variant="secondary" disabled={reviewMutation.isPending} onClick={() => reviewMutation.mutate({ userId: p.userId, weekStart: p.weekStart, action: "lock" })}>
                  Lock
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <p className="mt-4 text-sm text-stone-500">
        Week range queried: {weekStart} – {weekEnd}
      </p>
    </RequireAuth>
  );
}
