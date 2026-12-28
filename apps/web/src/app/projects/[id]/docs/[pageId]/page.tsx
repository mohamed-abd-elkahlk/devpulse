"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useState, type FormEvent } from "react";
import { RequireAuth } from "../../../../../components/RequireAuth.js";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../../../../../components/ui/alert-dialog.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../../../components/states.js";
import { api } from "../../../../../lib/api.js";
import { useAuth } from "../../../../../lib/auth.js";
import { queryKeys } from "../../../../../lib/query-keys.js";
import { formatDateTime } from "../../../../../lib/format.js";
import { Input } from "../../../../../components/ui/input.js";
import { Label } from "../../../../../components/ui/label.js";
import { Textarea } from "../../../../../components/ui/textarea.js";
import { Button } from "../../../../../components/ui/button.js";

export default function DocPage({ params }: { params: Promise<{ id: string; pageId: string }> }) {
  const { id: projectId, pageId } = use(params);
  const { user } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [bodyMd, setBodyMd] = useState("");
  const [commentBody, setCommentBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const pageQuery = useQuery({ queryKey: ["page", pageId], queryFn: () => api.getPage(pageId) });
  const page = pageQuery.data;
  const membersQuery = useQuery({
    queryKey: queryKeys.members(projectId),
    queryFn: () => api.listMembers(projectId),
  });
  const revisionsQuery = useQuery({
    queryKey: ["page-revisions", pageId],
    queryFn: () => api.listPageRevisions(pageId),
    enabled: Boolean(page),
  });
  const commentsQuery = useQuery({
    queryKey: ["page-comments", pageId],
    queryFn: () => api.listPageComments(pageId),
    enabled: Boolean(page),
  });

  const myRole = (membersQuery.data?.items ?? []).find((m) => m.userId === user?.id)?.role;
  const canEdit = myRole === "owner" || myRole === "maintainer" || myRole === "member";
  const canAdmin = myRole === "owner" || myRole === "maintainer";
  const locked = page?.locked ?? false;

  useEffect(() => {
    if (page) {
      setTitle(page.title);
      setBodyMd(page.bodyMd);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- editor sync runs on page identity change only, not every refetch
  }, [page?.id]);

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["page", pageId] }),
      queryClient.invalidateQueries({ queryKey: ["pages", "project", projectId] }),
      queryClient.invalidateQueries({ queryKey: ["page-revisions", pageId] }),
      queryClient.invalidateQueries({ queryKey: ["page-comments", pageId] }),
    ]);

  const saveMutation = useMutation({
    mutationFn: () => api.updatePage(pageId, { title: title.trim(), bodyMd }),
    onSuccess: async () => {
      setSaved(true);
      await invalidate();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const lockMutation = useMutation({
    mutationFn: (next: boolean) => api.updatePage(pageId, { locked: next }),
    onSuccess: invalidate,
    onError: (err) => setError(errorMessage(err)),
  });
  const restoreMutation = useMutation({
    mutationFn: (revisionId: string) => api.restorePageRevision(pageId, revisionId),
    onSuccess: invalidate,
    onError: (err) => setError(errorMessage(err)),
  });
  const deletePageMutation = useMutation({
    mutationFn: () => api.deletePage(pageId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["pages", "project", projectId] });
      router.push(`/projects/${projectId}/docs`);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const convertMutation = useMutation({
    mutationFn: () => api.convertPageToIssue(pageId),
    onSuccess: async (issue) => {
      await queryClient.invalidateQueries({ queryKey: ["issues", projectId] });
      router.push(`/issues/${issue.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const commentMutation = useMutation({
    mutationFn: () => api.createPageComment(pageId, commentBody.trim()),
    onSuccess: async () => {
      setCommentBody("");
      await queryClient.invalidateQueries({ queryKey: ["page-comments", pageId] });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteCommentMutation = useMutation({
    mutationFn: (commentId: string) => api.deletePageComment(pageId, commentId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["page-comments", pageId] }),
    onError: (err) => setError(errorMessage(err)),
  });

  const onSave = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaved(false);
    saveMutation.mutate();
  };

  const inputClass =
    "w-full rounded-md border border-stone-300 px-3 py-2 dark:border-stone-700 dark:bg-stone-900";

  return (
    <RequireAuth>
      <Link href={`/projects/${projectId}/docs`} className="text-sm font-medium hover:underline">
        ← All docs
      </Link>
      {error ? (
        <div className="my-4">
          <ErrorState message={error} />
        </div>
      ) : null}
      {pageQuery.isLoading ? (
        <LoadingState label="Loading page…" />
      ) : pageQuery.error || !page ? (
        <ErrorState message={pageQuery.error ? errorMessage(pageQuery.error) : "Page not found"} />
      ) : (
        <div className="mt-4 grid gap-8 lg:grid-cols-[1fr_320px]">
          <div>
            <form onSubmit={onSave} className="space-y-3">
              <div>
                <Label htmlFor="doc-title" className="mb-1 block text-sm font-medium">Title</Label>
                <Input
                  id="doc-title"
                  required
                  disabled={!canEdit || (locked && !canAdmin)}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <Label htmlFor="doc-body" className="mb-1 block text-sm font-medium">Body (Markdown)</Label>
                <Textarea
                  id="doc-body"
                  rows={18}
                  disabled={!canEdit || (locked && !canAdmin)}
                  value={bodyMd}
                  onChange={(e) => setBodyMd(e.target.value)}
                  className={`${inputClass} font-mono text-sm`}
                />
              </div>
              {saved ? (
                <p role="status" className="text-sm text-emerald-700">Saved.</p>
              ) : null}
              {locked ? (
                <p className="text-sm text-amber-700">This page is locked — only maintainers/owner can edit.</p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  disabled={saveMutation.isPending || !canEdit}
                  className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900"
                >
                  {saveMutation.isPending ? "Saving…" : "Save page"}
                </Button>
                {canAdmin ? (
                  <Button
                    type="button"
                    disabled={lockMutation.isPending}
                    onClick={() => lockMutation.mutate(!locked)}
                    className="rounded-md border border-stone-300 px-4 py-2 text-sm font-medium disabled:opacity-50 dark:border-stone-700"
                  >
                    {locked ? "Unlock" : "Lock"}
                  </Button>
                ) : null}
                {canEdit ? (
                  <Button
                    type="button"
                    disabled={convertMutation.isPending}
                    onClick={() => convertMutation.mutate()}
                    className="rounded-md border border-stone-300 px-4 py-2 text-sm font-medium disabled:opacity-50 dark:border-stone-700"
                  >
                    Convert to issue
                  </Button>
                ) : null}
                {canEdit ? (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        type="button"
                        disabled={deletePageMutation.isPending}
                        className="rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-700 disabled:opacity-50 dark:border-red-800"
                      >
                        Delete page
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete this page?</AlertDialogTitle>
                        <AlertDialogDescription>
                          This permanently deletes the page and its revision history.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                          variant="destructive"
                          disabled={deletePageMutation.isPending}
                          onClick={() => deletePageMutation.mutate()}
                        >
                          Delete page
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                ) : null}
              </div>
            </form>

            <section className="mt-10">
              <h2 className="mb-3 text-lg font-semibold">Comments</h2>
              {commentsQuery.isLoading ? (
                <LoadingState label="Loading comments…" />
              ) : commentsQuery.error ? (
                <ErrorState message={errorMessage(commentsQuery.error)} />
              ) : (commentsQuery.data?.items ?? []).length === 0 ? (
                <EmptyState message="No comments yet." />
              ) : (
                <ul className="mb-4 space-y-3">
                  {(commentsQuery.data?.items ?? []).map((comment) => (
                    <li key={comment.id} className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
                      <p className="whitespace-pre-wrap text-sm">{comment.body}</p>
                      <p className="mt-1 flex items-center gap-2 text-xs text-stone-500">
                        {formatDateTime(comment.createdAt)}
                        {(comment.authorId === user?.id || canAdmin) ? (
                          <Button
                            type="button"
                            disabled={deleteCommentMutation.isPending}
                            onClick={() => deleteCommentMutation.mutate(comment.id)}
                            className="font-medium text-red-700 hover:underline disabled:opacity-50"
                          >
                            Delete
                          </Button>
                        ) : null}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (commentBody.trim()) commentMutation.mutate();
                }}
                className="space-y-2"
              >
                <Label htmlFor="comment-body" className="mb-1 block text-sm font-medium">
                  Add a comment (use @email to mention)
                </Label>
                <Textarea
                  id="comment-body"
                  rows={3}
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  className={inputClass}
                />
                <Button
                  type="submit"
                  disabled={!commentBody.trim() || commentMutation.isPending}
                  className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900"
                >
                  Comment
                </Button>
              </form>
            </section>
          </div>

          <aside>
            <h2 className="mb-3 font-semibold">Revision history</h2>
            {revisionsQuery.isLoading ? (
              <LoadingState label="Loading history…" />
            ) : revisionsQuery.error ? (
              <ErrorState message={errorMessage(revisionsQuery.error)} />
            ) : (
              <ul className="space-y-2 text-sm">
                {(revisionsQuery.data?.items ?? []).map((rev) => (
                  <li key={rev.id} className="rounded-md border border-stone-200 p-2 dark:border-stone-800">
                    <p className="font-medium">{rev.title}</p>
                    <p className="text-xs text-stone-500">{formatDateTime(rev.createdAt)}</p>
                    <p className="mt-1 line-clamp-2 text-xs text-stone-500">{rev.bodyMd}</p>
                    {canEdit ? (
                      <Button size="sm"
                        type="button"
                        disabled={restoreMutation.isPending}
                        onClick={() => restoreMutation.mutate(rev.id)}
                        className="mt-1 text-xs font-medium text-emerald-700 hover:underline disabled:opacity-50"
                      >
                        Restore
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </div>
      )}
    </RequireAuth>
  );
}
