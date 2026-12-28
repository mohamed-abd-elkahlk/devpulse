"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { RequireAuth } from "../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../components/states.js";
import { api } from "../../lib/api.js";
import { Input } from "../../components/ui/input.js";
import { Label } from "../../components/ui/label.js";
import { Button } from "../../components/ui/button.js";

function SearchInner() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [submitted, setSubmitted] = useState("");

  useEffect(() => {
    const initial = new URLSearchParams(window.location.search).get("q") ?? "";
    setQ(initial);
    setSubmitted(initial);
  }, []);

  const searchQuery = useQuery({
    queryKey: ["search", submitted],
    queryFn: () => api.search(submitted),
    enabled: submitted.trim().length >= 2,
  });
  const autocompleteQuery = useQuery({
    queryKey: ["search-autocomplete"],
    queryFn: () => api.searchAutocomplete(""),
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(q.trim());
    router.replace(`/search?q=${encodeURIComponent(q.trim())}`);
  };

  return (
    <RequireAuth>
      <h1 className="mb-4 text-2xl font-bold">Search</h1>
      <form onSubmit={onSubmit} className="mb-3 flex max-w-xl gap-2">
        <Label htmlFor="global-search" className="sr-only">Search issues and pages</Label>
        <Input
          id="global-search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Text plus filters: status:open priority:high assignee:me label:bug type:Bug after:2026-01-01"
          className="flex-1 rounded-md border border-stone-300 px-3 py-2 dark:border-stone-700 dark:bg-stone-900"
        />
        <Button
          type="submit"
          disabled={q.trim().length < 2}
          className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900"
        >
          Search
        </Button>
      </form>
      <p className="mb-6 text-xs text-stone-500">
        Autocomplete: {(autocompleteQuery.data?.fields ?? []).join(", ")} · statuses:{" "}
        {(autocompleteQuery.data?.values.status ?? []).join(", ")} · priorities:{" "}
        {(autocompleteQuery.data?.values.priority ?? []).join(", ")}
      </p>

      {submitted.length < 2 ? (
        <EmptyState message="Type at least 2 characters and press Search." />
      ) : searchQuery.isLoading ? (
        <LoadingState label="Searching…" />
      ) : searchQuery.error ? (
        <ErrorState message={errorMessage(searchQuery.error)} />
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          <section>
            <h2 className="mb-2 font-semibold">Issues ({searchQuery.data?.issues.length ?? 0})</h2>
            {(searchQuery.data?.issues ?? []).length === 0 ? (
              <p className="text-sm text-stone-500">No matching issues in projects you can see.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {(searchQuery.data?.issues ?? []).map((issue) => (
                  <li key={issue.id}>
                    <Link href={`/issues/${issue.id}`} className="font-medium hover:underline">
                      {issue.key ?? `#${issue.number}`} {issue.title}
                    </Link>{" "}
                    <span className="text-xs text-stone-500">
                      {issue.projectName} · {issue.status} · {issue.priority}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <h2 className="mb-2 font-semibold">Pages ({searchQuery.data?.pages.length ?? 0})</h2>
            {(searchQuery.data?.pages ?? []).length === 0 ? (
              <p className="text-sm text-stone-500">No matching pages.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {(searchQuery.data?.pages ?? []).map((page) => (
                  <li key={page.id}>
                    {page.projectId ? (
                      <Link href={`/projects/${page.projectId}/docs/${page.id}`} className="font-medium hover:underline">
                        {page.title}
                      </Link>
                    ) : (
                      <span className="font-medium">{page.title} (workspace)</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </RequireAuth>
  );
}

export default function SearchPage() {
  return (
    <Suspense fallback={<LoadingState label="Loading search…" />}>
      <SearchInner />
    </Suspense>
  );
}
