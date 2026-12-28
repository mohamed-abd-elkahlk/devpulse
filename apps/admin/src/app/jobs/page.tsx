"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AdminShell } from "../../components/AdminShell.js";
import { JobsTableView } from "../../components/JobsTable.js";
import { ErrorState, errorMessage } from "../../components/states.js";
import { adminApi } from "../../lib/admin-api.js";
import { Label } from "../../components/ui/label.js";
import { Button } from "../../components/ui/button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.js";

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
          <Label htmlFor="status-filter" className="sr-only">Status</Label>
          <Select value={status || "__none__"} onValueChange={(v) => {
              setStatus((v === "__none__" ? "" : v));
              setCursor(undefined);
            }}>
            <SelectTrigger id="status-filter" className={selectClass}>
              <SelectValue placeholder="All statuses" />
            </SelectTrigger>
            <SelectContent>
              {/* items */}<SelectItem value="__none__">All statuses</SelectItem>
            <SelectItem value="queued">queued</SelectItem>
            <SelectItem value="running">running</SelectItem>
            <SelectItem value="succeeded">succeeded</SelectItem>
            <SelectItem value="failed">failed</SelectItem>
            <SelectItem value="dead">dead</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="type-filter" className="sr-only">Type</Label>
          <Select value={type || "__none__"} onValueChange={(v) => {
              setType((v === "__none__" ? "" : v));
              setCursor(undefined);
            }}>
            <SelectTrigger id="type-filter" className={selectClass}>
              <SelectValue placeholder="All types" />
            </SelectTrigger>
            <SelectContent>
              {/* items */}<SelectItem value="__none__">All types</SelectItem>
            <SelectItem value="notify_user">notify_user</SelectItem>
            <SelectItem value="notify_team">notify_team</SelectItem>
            </SelectContent>
          </Select>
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
        <Button
          type="button"
          onClick={() => setCursor(jobsQuery.data?.nextCursor ?? undefined)}
          className="mt-4 rounded-md border border-stone-300 bg-white dark:bg-stone-900 px-4 py-2 text-sm font-medium hover:bg-stone-50"
        >
          Next page
        </Button>
      ) : null}
    </AdminShell>
  );
}
