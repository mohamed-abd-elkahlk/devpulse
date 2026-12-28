"use client";

import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { RequireAuth } from "../../components/RequireAuth.js";
import { EmptyState, ErrorState, SkeletonRows, errorMessage } from "../../components/states.js";
import { api, type NotificationItem } from "../../lib/api.js";
import { formatDateTime } from "../../lib/format.js";
import { Checkbox } from "../../components/ui/checkbox.js";
import { Label } from "../../components/ui/label.js";
import { Button } from "../../components/ui/button.js";

const TYPE_LABELS: Record<string, string> = {
  assigned: "Assigned",
  status_changed: "Status",
  commented: "Comment",
  mentioned: "Mention",
  updated: "Update",
};

export default function NotificationsPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [actionError, setErrorText] = useState<string | null>(null);

  const query = useInfiniteQuery({
    queryKey: ["notifications", unreadOnly],
    queryFn: ({ pageParam }) => api.listNotifications({ cursor: pageParam, unreadOnly }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    refetchInterval: 30_000,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
  };
  const readMutation = useMutation({
    mutationFn: (n: NotificationItem) => api.markNotificationRead(n.id),
    onSuccess: (_res, n) => {
      invalidate();
      if (n.issueId) router.push(`/issues/${n.issueId}`);
    },
    onError: (err) => setErrorText(errorMessage(err)),
  });
  const readAllMutation = useMutation({
    mutationFn: () => api.markAllNotificationsRead(),
    onSuccess: invalidate,
    onError: (err) => setErrorText(errorMessage(err)),
  });
  return (
    <RequireAuth>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Notifications</h1>
        <div className="flex items-center gap-3">
          <Label className="flex items-center gap-2 text-sm">
            <Checkbox
              
              checked={unreadOnly}
              onCheckedChange={(checked) => setUnreadOnly(checked === true)}
            />
            Unread only
          </Label>
          <Button
            type="button"
            disabled={readAllMutation.isPending}
            onClick={() => readAllMutation.mutate()}
            className="rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:hover:bg-stone-800"
          >
            Mark all read
          </Button>
        </div>
      </div>
      {actionError ? (
        <div className="mb-4">
          <ErrorState message={actionError} />
        </div>
      ) : null}
      {query.isLoading ? (
        <SkeletonRows count={4} />
      ) : query.error ? (
        <ErrorState message={errorMessage(query.error)} />
      ) : items.length === 0 ? (
        <EmptyState message={unreadOnly ? "No unread notifications." : "No notifications yet."} />
      ) : (
        <>
          <ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 shadow-sm">
            {items.map((n) => (
              <li key={n.id}>
                <Button
                  type="button"
                  disabled={readMutation.isPending}
                  onClick={() => readMutation.mutate(n)}
                  className={`flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-stone-50 dark:hover:bg-stone-800 ${n.readAt ? "" : "bg-blue-50 dark:bg-blue-950"}`}
                >
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.readAt ? "bg-transparent" : "bg-blue-600"}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium dark:bg-stone-800">
                        {TYPE_LABELS[n.type] ?? n.type}
                      </span>
                      <span className="text-sm font-medium">{n.message}</span>
                    </span>
                    <span className="mt-0.5 block text-xs text-stone-500">
                      {n.actor ? `${n.actor.name} · ` : "System · "}
                      {formatDateTime(n.createdAt)}
                      {n.readAt ? " · read" : " · unread"}
                    </span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
          {query.hasNextPage ? (
            <Button
              type="button"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
              className="mt-4 rounded-md border border-stone-300 px-4 py-2 text-sm font-medium hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800 disabled:opacity-50"
            >
              {query.isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          ) : null}
        </>
      )}
    </RequireAuth>
  );
}
