"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AdminShell } from "../../components/AdminShell.js";
import { EmptyState, ErrorState, SkeletonRows, errorMessage } from "../../components/states.js";

const EVENT_STATUS_CLASSES: Record<string, string> = {
  processed: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  failed: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
  received: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
};
import { adminApi } from "../../lib/admin-api.js";
import { formatDateTime } from "../../lib/format.js";
import { Button } from "../../components/ui/button.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip.js";

export default function EventsPage() {
  const queryClient = useQueryClient();
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | null>(null);

  const eventsQuery = useQuery({
    queryKey: ["admin-events", cursor],
    queryFn: () => adminApi.events(cursor),
    refetchInterval: 5_000,
  });

  const reprocessMutation = useMutation({
    mutationFn: (id: string) => adminApi.reprocessEvent(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin-events"] }),
    onError: (err) => setActionError(errorMessage(err)),
  });

  const events = eventsQuery.data?.items ?? [];

  return (
    <AdminShell>
      <h1 className="mb-6 text-2xl font-bold">GitHub webhook events</h1>
      {actionError ? (
        <div className="mb-4"><ErrorState message={actionError} /></div>
      ) : null}

      {eventsQuery.isLoading ? (
        <SkeletonRows count={5} />
      ) : eventsQuery.error ? (
        <ErrorState message={errorMessage(eventsQuery.error)} />
      ) : events.length === 0 ? (
        <EmptyState message="No webhook events yet. Link a repo and open an issue." />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 shadow-sm">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-stone-200 dark:border-stone-800 bg-stone-50 text-xs uppercase text-stone-500">
              <tr>
                <th className="px-4 py-2">Received</th>
                <th className="px-4 py-2">Event</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Reason / error</th>
                <th className="px-4 py-2">Action</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id} className="border-b border-stone-100">
                  <td className="whitespace-nowrap px-4 py-2 text-stone-500">
                    {formatDateTime(event.receivedAt)}
                  </td>
                  <td className="px-4 py-2 font-medium">{event.eventType}</td>
                  <td className="px-4 py-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${EVENT_STATUS_CLASSES[event.status] ?? "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300"}`}
                    >
                      {event.status}
                    </span>
                  </td>
                  <td className="max-w-64 truncate px-4 py-2 text-stone-600">
                    {event.reason ?? event.error ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span>{event.reason ?? event.error}</span>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-md whitespace-pre-wrap break-words">
                          {event.error ?? event.reason}
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-4 py-2">
                    {event.status !== "processed" ? (
                      <Button size="sm"
                        type="button"
                        disabled={reprocessMutation.isPending}
                        onClick={() => reprocessMutation.mutate(event.id)}
                        className="rounded-md bg-stone-900 dark:bg-stone-100 px-3 py-1 text-xs font-medium text-white dark:text-stone-900 disabled:opacity-50"
                      >
                        Reprocess
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {eventsQuery.data?.nextCursor ? (
        <Button
          type="button"
          onClick={() => setCursor(eventsQuery.data?.nextCursor ?? undefined)}
          className="mt-4 rounded-md border border-stone-300 bg-white dark:bg-stone-900 px-4 py-2 text-sm font-medium hover:bg-stone-50"
        >
          Next page
        </Button>
      ) : null}
    </AdminShell>
  );
}
