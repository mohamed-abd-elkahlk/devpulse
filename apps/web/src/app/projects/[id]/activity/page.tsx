"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import Link from "next/link";
import { use } from "react";
import { ActivityList } from "../../../../components/ActivityList.js";
import { RequireAuth } from "../../../../components/RequireAuth.js";
import { ErrorState, SkeletonRows, errorMessage } from "../../../../components/states.js";
import { api } from "../../../../lib/api.js";
import { Button } from "../../../../components/ui/button.js";

export default function ActivityPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const query = useInfiniteQuery({
    queryKey: ["activity", id],
    queryFn: ({ pageParam }) => api.listActivity(id, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <RequireAuth>
      <Link href={`/projects/${id}`} className="text-sm font-medium hover:underline">← Back to project</Link>
      <h1 className="mb-6 mt-2 text-2xl font-bold">Activity</h1>
      <p className="mb-6 max-w-xl text-sm text-stone-500">
        Everything the team did in this project — issues, comments, members and settings,
        including changes synced from GitHub.
      </p>
      {query.isLoading ? (
        <SkeletonRows count={4} />
      ) : query.error ? (
        <ErrorState message={errorMessage(query.error)} />
      ) : (
        <>
          <ActivityList items={items} />
          {query.hasNextPage ? (
            <Button
              type="button"
              onClick={() => void query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
              className="mt-4 rounded-md border border-stone-300 px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              {query.isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          ) : null}
        </>
      )}
    </RequireAuth>
  );
}
