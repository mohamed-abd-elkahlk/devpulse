"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useState, type FormEvent } from "react";
import { RequireAuth } from "../../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../../components/states.js";
import { api } from "../../../../lib/api.js";
import { useAuth } from "../../../../lib/auth.js";
import { queryKeys } from "../../../../lib/query-keys.js";
import { formatDate } from "../../../../lib/format.js";
import { Input } from "../../../../components/ui/input.js";
import { Label } from "../../../../components/ui/label.js";
import { Textarea } from "../../../../components/ui/textarea.js";
import { Button } from "../../../../components/ui/button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../../components/ui/select.js";

export default function ProjectDocsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [bodyMd, setBodyMd] = useState("");
  const [parentId, setParentId] = useState("");
  const [error, setError] = useState<string | null>(null);

  const pagesQuery = useQuery({
    queryKey: ["pages", "project", id],
    queryFn: () => api.listPages("project", id),
  });
  const membersQuery = useQuery({ queryKey: queryKeys.members(id), queryFn: () => api.listMembers(id) });
  const myRole = (membersQuery.data?.items ?? []).find((m) => m.userId === user?.id)?.role;
  const canEdit = myRole === "owner" || myRole === "maintainer" || myRole === "member";
  const pages = pagesQuery.data?.items ?? [];

  const createMutation = useMutation({
    mutationFn: () =>
      api.createPage({
        scope: "project",
        projectId: id,
        parentId: parentId || null,
        title: title.trim(),
        bodyMd,
      }),
    onSuccess: async () => {
      setTitle("");
      setBodyMd("");
      setParentId("");
      await queryClient.invalidateQueries({ queryKey: ["pages", "project", id] });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const onCreate = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    createMutation.mutate();
  };

  const inputClass =
    "w-full rounded-md border border-stone-300 px-3 py-2 dark:border-stone-700 dark:bg-stone-900";

  return (
    <RequireAuth>
      <Link href={`/projects/${id}`} className="text-sm font-medium hover:underline">
        ← Back to project
      </Link>
      <h1 className="mb-4 mt-2 text-2xl font-bold">Docs</h1>
      {error ? (
        <div className="mb-4">
          <ErrorState message={error} />
        </div>
      ) : null}
      {pagesQuery.isLoading ? (
        <LoadingState label="Loading pages…" />
      ) : pagesQuery.error ? (
        <ErrorState message={errorMessage(pagesQuery.error)} />
      ) : pages.length === 0 ? (
        <EmptyState message="No pages yet. Create the first doc below." />
      ) : (
        <ul className="mb-8 divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white shadow-sm dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
          {pages.map((page) => (
            <li key={page.id} className="flex items-center gap-2 px-4 py-3 text-sm">
              {page.parentId ? <span className="text-stone-400">↳</span> : null}
              <Link href={`/projects/${id}/docs/${page.id}`} className="font-medium hover:underline">
                {page.title}
              </Link>
              {page.locked ? (
                <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs dark:bg-stone-800">locked</span>
              ) : null}
              <span className="ml-auto text-xs text-stone-500">
                updated {formatDate(page.updatedAt)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {canEdit ? (
        <form onSubmit={onCreate} className="max-w-xl space-y-3">
          <h2 className="font-semibold">New page</h2>
          <div>
            <Label htmlFor="page-title" className="mb-1 block text-sm font-medium">Title</Label>
            <Input id="page-title" required value={title} onChange={(e) => setTitle(e.target.value)} className={inputClass} />
          </div>
          <div>
            <Label htmlFor="page-parent" className="mb-1 block text-sm font-medium">Parent page (optional)</Label>
            <Select value={parentId || "__none__"} onValueChange={(v) => setParentId((v === "__none__" ? "" : v))}>
              <SelectTrigger id="page-parent" className={inputClass}>
                <SelectValue placeholder="Top level" />
              </SelectTrigger>
              <SelectContent>
                {/* items */}<SelectItem value="__none__">Top level</SelectItem>
              {pages.map((p) => (
                <SelectItem key={p.id} value={p.id}>{p.title}</SelectItem>
              ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="page-body" className="mb-1 block text-sm font-medium">Body (Markdown)</Label>
            <Textarea id="page-body" rows={8} value={bodyMd} onChange={(e) => setBodyMd(e.target.value)} className={inputClass} />
          </div>
          <Button
            type="submit"
            disabled={createMutation.isPending}
            className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900"
          >
            {createMutation.isPending ? "Creating…" : "Create page"}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-stone-500">Your role can read docs but not create pages.</p>
      )}
    </RequireAuth>
  );
}
