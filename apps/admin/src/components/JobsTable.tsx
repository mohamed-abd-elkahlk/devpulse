import { Fragment } from "react";
import type { JobView } from "../lib/admin-api.js";
import { EmptyState, ErrorState, SkeletonRows } from "./states.js";
import { formatDateTime } from "../lib/format.js";
import { Button } from "./ui/button.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.js";

const STATUS_CLASSES: Record<string, string> = {
  queued: "bg-sky-100 text-sky-800",
  running: "bg-amber-100 text-amber-800",
  succeeded: "bg-emerald-100 text-emerald-800",
  failed: "bg-red-100 text-red-800 dark:text-red-200",
  dead: "bg-red-200 text-red-900",
};

export function JobsTableView({
  jobs,
  isLoading,
  error,
  onRetry,
  retryingId,
  expandedIds,
  onTogglePayload,
}: {
  jobs: JobView[];
  isLoading: boolean;
  error: Error | null;
  onRetry: (id: string) => void;
  retryingId?: string | null;
  expandedIds: Set<string>;
  onTogglePayload: (id: string) => void;
}) {
  if (isLoading) return <SkeletonRows count={5} />;
  if (error) return <ErrorState message={error.message} />;
  if (jobs.length === 0) return <EmptyState message="No jobs match these filters." />;

  return (
    <div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 shadow-sm">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-stone-200 dark:border-stone-800 bg-stone-50 text-xs uppercase text-stone-500">
          <tr>
            <th className="px-4 py-2">Type</th>
            <th className="px-4 py-2">Status</th>
            <th className="px-4 py-2">Attempts</th>
            <th className="px-4 py-2">Created</th>
            <th className="px-4 py-2">Last error</th>
            <th className="px-4 py-2">Payload</th>
            <th className="px-4 py-2">Action</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <Fragment key={job.id}>
              <tr className="border-b border-stone-100">
                <td className="px-4 py-2 font-medium">{job.type}</td>
                <td className="px-4 py-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASSES[job.status] ?? "bg-stone-100 text-stone-700"}`}
                  >
                    {job.status}
                  </span>
                </td>
                <td className="px-4 py-2">
                  {job.attempts}/{job.max_attempts}
                </td>
                <td className="whitespace-nowrap px-4 py-2 text-stone-500">
                  {formatDateTime(job.created_at)}
                </td>
                <td className="max-w-56 truncate px-4 py-2 text-red-700">
                  {job.last_error ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span>{job.last_error}</span>
                      </TooltipTrigger>
                      <TooltipContent className="max-w-md whitespace-pre-wrap break-words">
                        {job.last_error}
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-4 py-2">
                  <Button
                    type="button"
                    onClick={() => onTogglePayload(job.id)}
                    className="font-medium text-stone-600 underline"
                  >
                    {expandedIds.has(job.id) ? "Hide" : "View"}
                  </Button>
                </td>
                <td className="px-4 py-2">
                  {job.status === "dead" ? (
                    <Button size="sm"
                      type="button"
                      disabled={retryingId === job.id}
                      onClick={() => onRetry(job.id)}
                      className="rounded-md bg-stone-900 dark:bg-stone-100 px-3 py-1 text-xs font-medium text-white dark:text-stone-900 disabled:opacity-50"
                    >
                      {retryingId === job.id ? "Retrying…" : "Retry"}
                    </Button>
                  ) : null}
                </td>
              </tr>
              {expandedIds.has(job.id) ? (
                <tr key={`${job.id}-payload`}>
                  <td colSpan={7} className="bg-stone-50 px-4 py-3">
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">
                      {JSON.stringify(job.payload, null, 2).slice(0, 2000)}
                    </pre>
                  </td>
                </tr>
              ) : null}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
