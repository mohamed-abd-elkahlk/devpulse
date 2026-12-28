"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AdminShell } from "../../components/AdminShell.js";
import { JobsTableView } from "../../components/JobsTable.js";
import { ErrorState, errorMessage } from "../../components/states.js";
import { adminApi } from "../../lib/admin-api.js";

export default function JobsPage() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState("");
  const [type, setType] = useState("");
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [actionError, setActionError] = useState<string | null>(null);

  const filters = { status, type, cursor };
  const jobsQuery = useQuery({
    queryKey: ["admin-jobs", filters],
    queryFn: () => adminApi.jobs(filters),
    refetchInterval: 5_000,
  });

  const retryMutation = useMutation({
    mutationFn: (id: string) => adminApi.retryJob(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin-jobs"] }),
    onError: (err) => setActionError(errorMessage(err)),
  });

  const togglePayload = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectClass = "rounded-md border border-stone-300 bg-white dark:bg-stone-900 px-3 py-2";
  const jobs = jobsQuery.data?.items ?? [];

  return (
    <AdminShell>
      <h1 className="mb-6 text-2xl font-bold">Jobs</h1>
      {actionError ? (
        <div className="mb-4"><ErrorState message={actionError} /></div>
      ) : null}

      <div className="mb-4 flex flex-wrap gap-3">
        <div>
          <label htmlFor="status-filter" className="sr-only">Status</label>
          <select
            id="status-filter"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setCursor(undefined);
            }}
            className={selectClass}
          >
            <option value="">All statuses</option>
            <option value="queued">queued</option>
            <option value="running">running</option>
            <option value="succeeded">succeeded</option>
            <option value="failed">failed</option>
            <option value="dead">dead</option>
          </select>
        </div>
        <div>
          <label htmlFor="type-filter" className="sr-only">Type</label>
          <select
            id="type-filter"
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setCursor(undefined);
            }}
            className={selectClass}
          >
            <option value="">All types</option>
            <option value="notify_user">notify_user</option>
            <option value="notify_team">notify_team</option>
          </select>
        </div>
      </div>

      <JobsTableView
        jobs={jobs}
        isLoading={jobsQuery.isLoading}
        error={jobsQuery.error instanceof Error ? jobsQuery.error : null}
        onRetry={(id) => retryMutation.mutate(id)}
        retryingId={retryMutation.isPending ? retryMutation.variables ?? null : null}
        expandedIds={expandedIds}
        onTogglePayload={togglePayload}
      />

      {jobsQuery.data?.nextCursor ? (
        <button
          type="button"
          onClick={() => setCursor(jobsQuery.data?.nextCursor ?? undefined)}
          className="mt-4 rounded-md border border-stone-300 bg-white dark:bg-stone-900 px-4 py-2 text-sm font-medium hover:bg-stone-50"
        >
          Next page
        </button>
      ) : null}
    </AdminShell>
  );
}
