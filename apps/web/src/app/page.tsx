"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { ProjectListView } from "../components/ProjectList.js";
import { RequireAuth } from "../components/RequireAuth.js";
import { api } from "../lib/api.js";
import { queryKeys } from "../lib/query-keys.js";

export default function HomePage() {
  const { data, isLoading, error } = useQuery({
    queryKey: queryKeys.projects(),
    queryFn: () => api.listProjects(),
  });

  return (
    <RequireAuth>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold">Projects</h1>
        <Link
          href="/projects/new"
          className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 hover:bg-stone-700"
        >
          New project
        </Link>
      </div>
      <ProjectListView
        projects={data?.items ?? []}
        isLoading={isLoading}
        error={error instanceof Error ? error : null}
      />
    </RequireAuth>
  );
}
