"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useRef, useState, type FormEvent } from "react";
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
} from "../../../components/ui/alert-dialog.js";
import { Avatar } from "../../../components/Avatar.js";
import { CustomFieldInput, formatCustomValue, type CustomValue } from "../../../components/CustomFieldInput.js";
import { renderMarkdown } from "../../../lib/markdown.js";
import { formatDateTime, formatRelativeTime } from "../../../lib/format.js";
import { RequireAuth } from "../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../components/states.js";
import { api, formatBytes, ISSUE_LINK_TYPE, memberLabel, type AttachmentItem, type Issue, type IssueLinkType, type IssuePriority, type IssueStatus } from "../../../lib/api.js";
import { Checkbox } from "../../../components/ui/checkbox.js";
import { Input } from "../../../components/ui/input.js";
import { Label } from "../../../components/ui/label.js";
import { Textarea } from "../../../components/ui/textarea.js";
import { Button } from "../../../components/ui/button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../components/ui/select.js";

const PRIORITY_CLASSES: Record<IssuePriority, string> = {
  none: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300",
  low: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
  medium: "bg-amber-100 text-amber-800 dark:text-amber-200",
  high: "bg-orange-100 text-orange-800 dark:text-orange-200",
  urgent: "bg-red-100 text-red-800 dark:text-red-200",
};

/** ISO instant → `datetime-local` input value in the viewer's local time. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
import { useAuth } from "../../../lib/auth.js";
import { queryKeys } from "../../../lib/query-keys.js";
import { useProjectEvents } from "../../../lib/useProjectEvents.js";

export default function IssuePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();

  const issueQuery = useQuery({ queryKey: queryKeys.issue(id), queryFn: () => api.getIssue(id) });
  const issue = issueQuery.data;
  const { sendTyping, sendViewing, typingUserIds, viewingByIssue } = useProjectEvents(issue?.projectId ?? null);
  useEffect(() => {
    if (!issue) return;
    sendViewing(id);
    const timer = setInterval(() => sendViewing(id), 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issue?.id]);
  const viewingOthers = (viewingByIssue[id] ?? []).filter((uid) => uid !== user?.id);
  const lastTypingSentRef = useRef(0);
  const projectId = issue?.projectId ?? "";
  const membersQuery = useQuery({
    queryKey: queryKeys.members(projectId),
    queryFn: () => api.listMembers(projectId),
    enabled: Boolean(projectId),
  });
  // Plugin panels (backlog #6): sandboxed iframes, no credentials/tokens in the URL.
  const pluginsQuery = useQuery({
    queryKey: ["plugins", projectId],
    queryFn: () => api.listPlugins(projectId),
    enabled: Boolean(projectId),
  });
  const pluginPanels = (pluginsQuery.data?.items ?? [])
    .filter((p) => p.enabled)
    .flatMap((p) => p.panels.filter((panel) => panel.placement === "issue_sidebar").map((panel) => ({ plugin: p, panel })));
  const commentsQuery = useInfiniteQuery({
    queryKey: queryKeys.comments(id),
    queryFn: ({ pageParam }) => api.listComments(id, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: Boolean(issue),
  });
  const comments = commentsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const attachmentsQuery = useQuery({
    queryKey: ["attachments", id],
    queryFn: () => api.listAttachments(projectId, id),
    enabled: Boolean(issue),
  });
  const attachments = attachmentsQuery.data?.items ?? [];
  const watchersQuery = useQuery({
    queryKey: ["watchers", id],
    queryFn: () => api.listWatchers(id),
    enabled: Boolean(issue),
  });
  const watchers = watchersQuery.data?.items ?? [];
  const labelsQuery = useQuery({
    queryKey: ["labels", projectId],
    queryFn: () => api.listLabels(projectId),
    enabled: Boolean(projectId),
  });
  const projectLabels = labelsQuery.data?.items ?? [];

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [priority, setPriority] = useState<IssuePriority>("none");
  const [dueDate, setDueDate] = useState("");
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [estimate, setEstimate] = useState("");
  const [parentId, setParentId] = useState("");
  const [cycleId, setCycleId] = useState("");
  const [milestoneId, setMilestoneId] = useState("");
  const [issueTypeId, setIssueTypeId] = useState("");
  const [customValues, setCustomValues] = useState<Record<string, CustomValue>>({});
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);
  const [linkTargetId, setLinkTargetId] = useState("");
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [moveTargetId, setMoveTargetId] = useState("");
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [componentId, setComponentId] = useState("");
  const [versionId, setVersionId] = useState("");
  const [linkType, setLinkType] = useState<IssueLinkType>(ISSUE_LINK_TYPE.RELATES);
  const [commentBody, setCommentBody] = useState("");
  const [commentInternal, setCommentInternal] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (issue) {
      setTitle(issue.title);
      setDescription(issue.description);
      setAssigneeId(issue.assigneeId ?? "");
      setPriority(issue.priority);
      setDueDate(toLocalInput(issue.dueDate));
      setLabelIds((issue.labels ?? []).map((l) => l.id));
      setEstimate(issue.estimate === null ? "" : String(issue.estimate));
      setParentId(issue.parentId ?? "");
      setCycleId(issue.cycleId ?? "");
      setComponentId(issue.componentId ?? "");
      setVersionId(issue.versionId ?? "");
      setMilestoneId(issue.milestoneId ?? "");
      setIssueTypeId(issue.issueTypeId ?? "");
      setCustomValues((issue.customValues ?? {}) as Record<string, CustomValue>);
      setReviewerIds(issue.reviewers ?? []);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- form sync runs on issue identity change only, not every refetch
  }, [issue?.id]);

  const members = membersQuery.data?.items ?? [];
  const myRole = members.find((m) => m.userId === user?.id)?.role;
  const canEditIssue = myRole === "owner" || myRole === "maintainer" || myRole === "member";
  const authorLabel = (userId: string): string =>
    members.find((m) => m.userId === userId)?.user?.email ?? `${userId.slice(0, 8)}…`;

  const invalidateIssue = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.issue(id) });
    void queryClient.invalidateQueries({ queryKey: ["issues", projectId] });
  };

  const saveMutation = useMutation({
    mutationFn: () =>
      api.updateIssue(id, {
        title,
        description,
        priority,
        dueDate: dueDate ? new Date(dueDate).toISOString() : null,
        assigneeId: assigneeId || null,
        estimate: estimate === "" ? null : Number(estimate),
        parentId: parentId || null,
        cycleId: cycleId || null,
        milestoneId: milestoneId || null,
        componentId: componentId || null,
        versionId: versionId || null,
        issueTypeId: issueTypeId || null,
        customValues,
        reviewerIds,
        labelIds,
      }),
    onSuccess: invalidateIssue,
    onError: (err) => setError(errorMessage(err)),
  });

  const projectIssuesQuery = useQuery({
    queryKey: ["issues", projectId, "relations"],
    queryFn: () => api.listIssues(projectId, {}),
    enabled: Boolean(projectId),
  });
  const projectIssues = projectIssuesQuery.data?.items ?? [];
  const cyclesQuery = useQuery({
    queryKey: ["cycles", projectId],
    queryFn: () => api.listCycles(projectId),
    enabled: Boolean(projectId),
  });
  const milestonesQuery = useQuery({
    queryKey: ["milestones", projectId],
    queryFn: () => api.listMilestones(projectId),
    enabled: Boolean(projectId),
  });
  const issueTypesQuery = useQuery({
    queryKey: ["issue-types", projectId],
    queryFn: () => api.listIssueTypes(projectId),
    enabled: Boolean(projectId),
  });
  const customFieldsQuery = useQuery({
    queryKey: ["custom-fields", projectId],
    queryFn: () => api.listCustomFields(projectId),
    enabled: Boolean(projectId),
  });
  const customFieldDefs = (customFieldsQuery.data?.items ?? []).filter(
    (f) => f.issueTypeId === null || f.issueTypeId === (issueTypeId || null),
  );
  const linksQuery = useQuery({
    queryKey: ["links", id],
    queryFn: () => api.listLinks(id),
    enabled: Boolean(issue),
  });
  const pullRequestsQuery = useQuery({
    queryKey: ["pull-requests", id],
    queryFn: () => api.listPullRequests(id),
    enabled: Boolean(issue),
  });
  const createLinkMutation = useMutation({
    mutationFn: () => api.createLink(id, { linkedIssueId: linkTargetId, type: linkType }),
    onSuccess: async () => {
      setLinkTargetId("");
      await queryClient.invalidateQueries({ queryKey: ["links", id] });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteLinkMutation = useMutation({
    mutationFn: (linkId: string) => api.deleteLink(id, linkId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["links", id] }),
    onError: (err) => setError(errorMessage(err)),
  });

  // Optimistic status change with rollback (web CLAUDE rule): paint the new
  // status immediately, restore the previous cached issue if the API rejects.
  const statusMutation = useMutation({
    mutationFn: (status: IssueStatus) => api.updateIssue(id, { status }),
    onMutate: async (status) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.issue(id) });
      const previous = queryClient.getQueryData<Issue>(queryKeys.issue(id));
      if (previous) {
        queryClient.setQueryData<Issue>(queryKeys.issue(id), { ...previous, status });
      }
      return { previous };
    },
    onError: (err, _status, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.issue(id), context.previous);
      setError(errorMessage(err));
    },
    onSettled: invalidateIssue,
  });

  const deleteIssueMutation = useMutation({
    mutationFn: () => api.deleteIssue(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["issues", projectId] });
      router.push(`/projects/${projectId}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const componentsQuery = useQuery({
    queryKey: ["components", projectId],
    queryFn: () => api.listComponents(projectId),
    enabled: Boolean(projectId),
  });
  const versionsQuery = useQuery({
    queryKey: ["versions", projectId],
    queryFn: () => api.listVersions(projectId),
    enabled: Boolean(projectId),
  });
  const revisionsQuery = useQuery({
    queryKey: ["issue-revisions", id],
    queryFn: () => api.listIssueRevisions(id),
    enabled: Boolean(issue),
  });
  const voteMutation = useMutation({
    mutationFn: () => (issue?.votedByMe ? api.unvoteIssue(id) : api.voteIssue(id)),
    onSuccess: invalidateIssue,
    onError: (err) => setError(errorMessage(err)),
  });
  const cloneMutation = useMutation({
    mutationFn: () => api.cloneIssue(id),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: ["issues", projectId] });
      router.push(`/issues/${created.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const moveMutation = useMutation({
    mutationFn: () => api.moveIssue(id, moveTargetId),
    onSuccess: async (moved) => {
      await queryClient.invalidateQueries({ queryKey: ["issues", projectId] });
      router.push(`/issues/${moved.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const shareMutation = useMutation({
    mutationFn: () => api.createShareLink("issue", id),
    onSuccess: (res) => setShareUrl(`${window.location.origin}${res.url}`),
    onError: (err) => setError(errorMessage(err)),
  });
  const restoreRevisionMutation = useMutation({
    mutationFn: (revisionId: string) => api.restoreIssueRevision(id, revisionId),
    onSuccess: invalidateIssue,
    onError: (err) => setError(errorMessage(err)),
  });
  const allProjectsQuery = useQuery({
    queryKey: queryKeys.projects(),
    queryFn: () => api.listProjects(),
  });

  const commentMutation = useMutation({
    mutationFn: () => api.createComment(id, commentBody, replyToId, commentInternal),
    onSuccess: async () => {
      setCommentBody("");
      setCommentInternal(false);
      setReplyToId(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.comments(id) });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const deleteCommentMutation = useMutation({
    mutationFn: (commentId: string) => api.deleteComment(id, commentId),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.comments(id) }),
    onError: (err) => setError(errorMessage(err)),
  });

  const invalidateAttachments = () =>
    queryClient.invalidateQueries({ queryKey: ["attachments", id] });
  const uploadMutation = useMutation({
    mutationFn: (file: File) => api.uploadAttachment(projectId, id, file),
    onSuccess: () => {
      if (fileInputRef.current) fileInputRef.current.value = "";
      void invalidateAttachments();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const downloadMutation = useMutation({
    mutationFn: (att: AttachmentItem) => api.downloadAttachment(att.id),
    onSuccess: (blob, att) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = att.filename;
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteAttachmentMutation = useMutation({
    mutationFn: (attachmentId: string) => api.deleteAttachment(attachmentId),
    onSuccess: invalidateAttachments,
    onError: (err) => setError(errorMessage(err)),
  });
  const isWatching = watchers.some((w) => w.userId === user?.id);
  const watchMutation = useMutation({
    mutationFn: () => (isWatching ? api.unwatchIssue(id) : api.watchIssue(id)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["watchers", id] }),
    onError: (err) => setError(errorMessage(err)),
  });

  const onUpload = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const file = fileInputRef.current?.files?.[0];
    if (!file) {
      setError("Choose a file first");
      return;
    }
    uploadMutation.mutate(file);
  };

  const onSave = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    saveMutation.mutate();
  };
  const onPasteImage = async (
    event: React.ClipboardEvent<HTMLTextAreaElement>,
    current: string,
    apply: (next: string) => void,
  ) => {
    const file = [...event.clipboardData.files].find((f) => f.type.startsWith("image/"));
    if (!file) return;
    event.preventDefault();
    try {
      const att = await api.uploadAttachment(projectId, id, file);
      apply(`${current}\n![${file.name}](/api/v1/attachments/${att.id}/download)\n`);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const onComment = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    commentMutation.mutate();
  };

  const inputClass = "w-full rounded-md border border-stone-300 px-3 py-2";

  return (
    <RequireAuth>
      {issueQuery.isLoading ? (
        <LoadingState label="Loading issue…" />
      ) : issueQuery.error || !issue ? (
        <ErrorState message={issueQuery.error ? errorMessage(issueQuery.error) : "Issue not found"} />
      ) : (
        <>
          <Link href={`/projects/${issue.projectId}`} className="text-sm font-medium hover:underline">
            ← Back to project
          </Link>
          <h1 className="mb-1 mt-2 text-2xl font-bold">
            <span className="text-stone-400">#{issue.number}</span> {issue.title}
          </h1>
          {issue.externalSource ? (
            <p className="mb-4 text-sm text-stone-500">
              Mirrored from GitHub #{issue.externalNumber}
              {issue.externalUrl ? (
                <>
                  {" "}(
                  <a href={issue.externalUrl} target="_blank" rel="noreferrer" className="underline">
                    open
                  </a>
                  )
                </>
              ) : null}
            </p>
          ) : null}
          {error ? <div className="mb-4"><ErrorState message={error} /></div> : null}

          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="min-w-0">
          <form onSubmit={onSave} className="mb-10 w-full space-y-3 rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-4 shadow-sm">
            <h2 className="font-semibold">Edit issue</h2>
            <div>
              <Label htmlFor="title" className="mb-1 block text-sm font-medium">Title</Label>
              <Input id="title" required disabled={!canEditIssue} value={title} onChange={(e) => setTitle(e.target.value)} className={inputClass} />
            </div>
            <div>
              <Label htmlFor="description" className="mb-1 block text-sm font-medium">Description</Label>
              <Textarea
                id="description"
                disabled={!canEditIssue}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                onPaste={(e) => void onPasteImage(e, description, setDescription)}
                rows={4}
                className={inputClass}
              />
              {description ? (
                <div
                  className="mt-1 rounded-md border border-stone-200 p-3 text-sm dark:border-stone-800"
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(description) }}
                />
              ) : null}
            </div>
            <div>
              <Label htmlFor="assignee" className="mb-1 block text-sm font-medium">Assignee</Label>
              <Select value={assigneeId || "__none__"} onValueChange={(v) => setAssigneeId((v === "__none__" ? "" : v))} disabled={!canEditIssue}>
                <SelectTrigger id="assignee" className={inputClass}>
                  <SelectValue placeholder="Unassigned" />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value="__none__">Unassigned</SelectItem>
                {members
                  .filter(
                    (m) =>
                      ["owner", "maintainer", "member"].includes(m.role) ||
                      m.userId === issue.assigneeId,
                  )
                  .map((m) => (
                  <SelectItem key={m.userId} value={m.userId}>{memberLabel(m)}</SelectItem>
                ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="priority" className="mb-1 block text-sm font-medium">Priority</Label>
              <Select value={priority} onValueChange={(v) => setPriority(v as IssuePriority)} disabled={!canEditIssue}>
                <SelectTrigger id="priority" className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value="none">none</SelectItem>
                <SelectItem value="low">low</SelectItem>
                <SelectItem value="medium">medium</SelectItem>
                <SelectItem value="high">high</SelectItem>
                <SelectItem value="urgent">urgent</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="dueDate" className="mb-1 block text-sm font-medium">Due date</Label>
              <Input id="dueDate" type="datetime-local" disabled={!canEditIssue} value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={inputClass} />
            </div>
            <div>
              <Label htmlFor="estimate" className="mb-1 block text-sm font-medium">Estimate (story points)</Label>
              <Input id="estimate" type="number" min={0} max={10000} disabled={!canEditIssue} value={estimate} onChange={(e) => setEstimate(e.target.value)} className={inputClass} />
            </div>
            <div>
              <Label htmlFor="parent" className="mb-1 block text-sm font-medium">Parent issue</Label>
              <Select value={parentId || "__none__"} onValueChange={(v) => setParentId((v === "__none__" ? "" : v))} disabled={!canEditIssue}>
                <SelectTrigger id="parent" className={inputClass}>
                  <SelectValue placeholder="No parent" />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value="__none__">No parent</SelectItem>
                {projectIssues
                  .filter((pi) => pi.id !== id)
                  .map((pi) => (
                    <SelectItem key={pi.id} value={pi.id}>#{pi.number} {pi.title}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="cycle" className="mb-1 block text-sm font-medium">Cycle</Label>
              <Select value={cycleId || "__none__"} onValueChange={(v) => setCycleId((v === "__none__" ? "" : v))} disabled={!canEditIssue}>
                <SelectTrigger id="cycle" className={inputClass}>
                  <SelectValue placeholder="No cycle" />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value="__none__">No cycle</SelectItem>
                {(cyclesQuery.data?.items ?? []).map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.name}{c.completedAt ? " (completed)" : ""}</SelectItem>
                ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="milestone" className="mb-1 block text-sm font-medium">Milestone</Label>
              <Select value={milestoneId || "__none__"} onValueChange={(v) => setMilestoneId((v === "__none__" ? "" : v))} disabled={!canEditIssue}>
                <SelectTrigger id="milestone" className={inputClass}>
                  <SelectValue placeholder="No milestone" />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value="__none__">No milestone</SelectItem>
                {(milestonesQuery.data?.items ?? []).map((m) => (
                  <SelectItem key={m.id} value={m.id}>{m.name}{m.completedAt ? " (completed)" : ""}</SelectItem>
                ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="issueType" className="mb-1 block text-sm font-medium">Issue type</Label>
              <Select value={issueTypeId || "__none__"} onValueChange={(v) => setIssueTypeId((v === "__none__" ? "" : v))} disabled={!canEditIssue}>
                <SelectTrigger id="issueType" className={inputClass}>
                  <SelectValue placeholder="Untyped" />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value="__none__">Untyped</SelectItem>
                {(issueTypesQuery.data?.items ?? []).map((t) => (
                  <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                ))}
                </SelectContent>
              </Select>
              {issueTypeId !== (issue?.issueTypeId ?? "") ? (
                <p className="mt-1 text-xs text-stone-500">
                  Changing type re-validates required fields for the new type on save.
                </p>
              ) : null}
            </div>
            {customFieldDefs.map((field) => (
              <CustomFieldInput
                key={field.id}
                field={field}
                value={customValues[field.id]}
                onChange={(v) => setCustomValues((prev) => ({ ...prev, [field.id]: v }))}
                disabled={!canEditIssue}
                memberOptions={members.map((m) => ({ userId: m.userId, label: memberLabel(m) }))}
              />
            ))}
            <div>
              <Label htmlFor="component" className="mb-1 block text-sm font-medium">Component</Label>
              <Select value={componentId || "__none__"} onValueChange={(v) => setComponentId((v === "__none__" ? "" : v))} disabled={!canEditIssue}>
                <SelectTrigger id="component" className={inputClass}>
                  <SelectValue placeholder="No component" />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value="__none__">No component</SelectItem>
                {(componentsQuery.data?.items ?? []).map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="version" className="mb-1 block text-sm font-medium">Fix version</Label>
              <Select value={versionId || "__none__"} onValueChange={(v) => setVersionId((v === "__none__" ? "" : v))} disabled={!canEditIssue}>
                <SelectTrigger id="version" className={inputClass}>
                  <SelectValue placeholder="No version" />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value="__none__">No version</SelectItem>
                {(versionsQuery.data?.items ?? []).map((v) => (
                  <SelectItem key={v.id} value={v.id}>{v.name}{v.releasedAt ? " (released)" : ""}</SelectItem>
                ))}
                </SelectContent>
              </Select>
            </div>
            <fieldset disabled={!canEditIssue}>
              <legend className="mb-1 text-sm font-medium">Reviewers</legend>
              <div className="flex flex-wrap gap-2">
                {members.map((m) => (
                  <Label key={m.userId} className="flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs">
                    <Checkbox
                      
                      checked={reviewerIds.includes(m.userId)}
                      onCheckedChange={(checked) =>
                        setReviewerIds((prev) =>
                          checked === true ? [...prev, m.userId] : prev.filter((x) => x !== m.userId),
                        )
                      }
                    />
                    {memberLabel(m)}
                  </Label>
                ))}
              </div>
            </fieldset>
            {projectLabels.length > 0 ? (
              <fieldset disabled={!canEditIssue}>
                <legend className="mb-1 text-sm font-medium">Labels</legend>
                <div className="flex flex-wrap gap-2">
                  {projectLabels.map((label) => (
                    <Label key={label.id} className="flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs" style={{ borderColor: label.color }}>
                      <Checkbox
                        
                        checked={labelIds.includes(label.id)}
                        onCheckedChange={(checked) =>
                          setLabelIds((prev) =>
                            checked === true
                              ? [...prev, label.id]
                              : prev.filter((x) => x !== label.id),
                          )
                        }
                      />
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: label.color }} />
                      {label.name}
                    </Label>
                  ))}
                </div>
              </fieldset>
            ) : null}
            <Button type="submit" disabled={saveMutation.isPending || !canEditIssue} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">
              {saveMutation.isPending ? "Saving…" : "Save changes"}
            </Button>
          </form>

          <section className="mb-10">
            <h2 className="mb-4 text-lg font-semibold">Attachments</h2>
            {attachmentsQuery.isLoading ? (
              <LoadingState label="Loading attachments…" />
            ) : attachmentsQuery.error ? (
              <ErrorState message={errorMessage(attachmentsQuery.error)} />
            ) : attachments.length === 0 ? (
              <EmptyState message="No attachments yet." />
            ) : (
              <ul className="mb-4 space-y-2">
                {attachments.map((att) => {
                  const canDelete =
                    att.uploadedById === user?.id || myRole === "owner" || myRole === "maintainer";
                  return (
                    <li
                      key={att.id}
                      className="flex flex-wrap items-center gap-3 rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-4 py-3 shadow-sm"
                    >
                      <span className="min-w-[12rem] flex-1 text-sm">
                        <span className="font-medium">{att.filename}</span>{" "}
                        <span className="text-stone-500">
                          {formatBytes(att.sizeBytes)} · {authorLabel(att.uploadedById)} ·{" "}
                          {formatDateTime(att.createdAt)}
                        </span>
                      </span>
                      <Button
                        type="button"
                        disabled={downloadMutation.isPending}
                        onClick={() => downloadMutation.mutate(att)}
                        className="text-sm font-medium hover:underline disabled:opacity-50"
                      >
                        Download
                      </Button>
                      {canDelete ? (
                        <Button
                          type="button"
                          disabled={deleteAttachmentMutation.isPending}
                          onClick={() => deleteAttachmentMutation.mutate(att.id)}
                          className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50"
                        >
                          Delete
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {myRole !== "viewer" ? (
              <form onSubmit={onUpload} className="flex flex-wrap items-center gap-3">
                <Label htmlFor="attachment-file" className="sr-only">
                  Attach a file (max 10 MB)
                </Label>
                <Input
                  id="attachment-file"
                  ref={fileInputRef}
                  type="file"
                  required
                  accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/plain,application/zip"
                  className="text-sm"
                />
                <Button
                  type="submit"
                  disabled={uploadMutation.isPending}
                  className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50"
                >
                  {uploadMutation.isPending ? "Uploading…" : "Attach file"}
                </Button>
              </form>
            ) : null}
          </section>

          <h2 className="mb-4 text-lg font-semibold">Comments</h2>
          {commentsQuery.isLoading ? (
            <LoadingState label="Loading comments…" />
          ) : commentsQuery.error ? (
            <ErrorState message={errorMessage(commentsQuery.error)} />
          ) : comments.length === 0 ? (
            <EmptyState message="No comments yet. Start the discussion below." />
          ) : (
            <>
            <ul className="mb-6 space-y-3">
              {comments.map((comment) => (
                <li
                  key={comment.id}
                  className={`rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-4 py-3 shadow-sm ${comment.parentId ? "ml-8" : ""}`}
                >
                  <p className="mb-1 flex items-center gap-1.5 text-xs text-stone-500">
                    <Avatar label={authorLabel(comment.authorId)} size="sm" />
                    <span>{authorLabel(comment.authorId)} · {formatRelativeTime(comment.createdAt)}</span>
                    {comment.internal ? (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                        Internal note
                      </span>
                    ) : null}
                    <Button
                      type="button"
                      onClick={() => setReplyToId(comment.id)}
                      className="ml-3 font-medium text-stone-600 hover:underline dark:text-stone-300"
                    >
                      Reply
                    </Button>
                    {(comment.authorId === user?.id || myRole === "owner" || myRole === "maintainer") ? (
                      <Button
                        type="button"
                        onClick={() => deleteCommentMutation.mutate(comment.id)}
                        className="ml-3 font-medium text-red-700 hover:underline"
                      >
                        Delete
                      </Button>
                    ) : null}
                  </p>
                  <div className="text-sm" dangerouslySetInnerHTML={{ __html: renderMarkdown(comment.body) }} />
                </li>
              ))}
            </ul>
            {commentsQuery.hasNextPage ? (
              <Button
                type="button"
                disabled={commentsQuery.isFetchingNextPage}
                onClick={() => void commentsQuery.fetchNextPage()}
                className="mb-6 rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800"
              >
                {commentsQuery.isFetchingNextPage ? "Loading more…" : "Load more comments"}
              </Button>
            ) : null}
            </>
          )}

          {myRole === "viewer" ? (
            <p className="text-sm text-stone-500">Viewers can’t comment.</p>
          ) : (
          <form onSubmit={onComment} className="max-w-xl space-y-3">
            <div>
              <Label htmlFor="comment" className="mb-1 block text-sm font-medium">Add a comment</Label>
              {replyToId ? (
                <p className="mb-1 flex items-center gap-2 text-xs text-stone-500">
                  Replying…
                  <Button type="button" onClick={() => setReplyToId(null)} className="font-medium underline">
                    Cancel reply
                  </Button>
                </p>
              ) : null}
              {viewingOthers.length > 0 ? (
                <p role="status" className="mb-1 text-xs text-stone-500">
                  Also viewing:{" "}
                  {viewingOthers
                    .map((uid) => members.find((m) => m.userId === uid)?.user?.name ?? "Someone")
                    .join(", ")}
                </p>
              ) : null}
              <Textarea
                id="comment"
                required
                onPaste={(e) => void onPasteImage(e, commentBody, setCommentBody)}
                value={commentBody}
                onChange={(e) => {
                  setCommentBody(e.target.value);
                  const now = Date.now();
                  if (now - lastTypingSentRef.current > 2000) {
                    lastTypingSentRef.current = now;
                    sendTyping(id);
                  }
                }}
                rows={3}
                className={inputClass}
              />
              <p className="mt-1 text-xs text-stone-500">Mention a teammate with @their@email to notify them here.</p>
              <Label className="flex items-center gap-2 text-sm">
                <Checkbox  checked={commentInternal} onCheckedChange={(checked) => setCommentInternal(checked === true)} />
                Internal note (team only — hidden from service-desk customers)
              </Label>
              {typingUserIds.filter((uid) => uid !== user?.id).length > 0 ? (
                <p role="status" className="mt-1 text-xs text-stone-500">
                  {typingUserIds
                    .filter((uid) => uid !== user?.id)
                    .map((uid) => members.find((m) => m.userId === uid)?.user?.name ?? "Someone")
                    .join(", ")}{" "}
                  is typing…
                </p>
              ) : null}
            </div>
            <Button type="submit" disabled={commentMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">
              {commentMutation.isPending ? "Posting…" : "Post comment"}
            </Button>
          </form>
          )}
            </div>

            <aside className="space-y-4 rounded-lg border border-stone-200 bg-white p-4 shadow-sm dark:border-stone-800 dark:bg-stone-900 lg:sticky lg:top-4">
              <div>
                <Label htmlFor="status" className="mb-1 block text-sm font-medium">Status</Label>
                <Select value={issue.status} onValueChange={(v) => statusMutation.mutate(v as IssueStatus)} disabled={!canEditIssue}>
                  <SelectTrigger id="status" className="w-full rounded-md border border-stone-300 px-3 py-2 dark:border-stone-700 dark:bg-stone-900">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="open">open</SelectItem>
                  <SelectItem value="in_progress">in_progress</SelectItem>
                  <SelectItem value="done">done</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <dl className="space-y-2 text-sm">
                <div>
                  <dt className="text-xs uppercase text-stone-400">Assignee</dt>
                  <dd className="flex items-center gap-1.5">
                    {issue.assigneeId ? (
                      <>
                        <Avatar label={authorLabel(issue.assigneeId)} size="sm" />
                        <span>{authorLabel(issue.assigneeId)}</span>
                      </>
                    ) : (
                      "Unassigned"
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-stone-400">Reporter</dt>
                  <dd>
                    {issue.reporterId
                      ? authorLabel(issue.reporterId)
                      : issue.externalSource
                        ? "GitHub (external)"
                        : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-stone-400">Priority</dt>
                  <dd>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${PRIORITY_CLASSES[issue.priority]}`}>
                      {issue.priority}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-stone-400">Due date</dt>
                  <dd className={issue.dueDate && issue.status !== "done" && new Date(issue.dueDate) < new Date() ? "font-semibold text-red-600 dark:text-red-400" : undefined}>
                    {issue.dueDate ? formatDateTime(issue.dueDate) : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-stone-400">Labels</dt>
                  <dd className="flex flex-wrap gap-1.5">
                    {(issue.labels ?? []).length === 0 ? (
                      <span className="text-stone-500">None</span>
                    ) : (
                      (issue.labels ?? []).map((label) => (
                        <span
                          key={label.id}
                          className="rounded-full border px-2 py-0.5 text-xs font-medium"
                          style={{ borderColor: label.color, backgroundColor: `${label.color}26` }}
                        >
                          {label.name}
                        </span>
                      ))
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-stone-400">Type</dt>
                  <dd>{(issueTypesQuery.data?.items ?? []).find((t) => t.id === issue.issueTypeId)?.name ?? "—"}</dd>
                </div>
                {(customFieldsQuery.data?.items ?? []).map((field) => (
                  <div key={field.id}>
                    <dt className="text-xs uppercase text-stone-400">{field.name}</dt>
                    <dd>
                      {formatCustomValue(field, issue.customValues?.[field.id], (uid) =>
                        members.find((m) => m.userId === uid)?.user?.name ?? uid.slice(0, 8),
                      )}
                    </dd>
                  </div>
                ))}
                <div>
                  <dt className="text-xs uppercase text-stone-400">Cycle</dt>
                  <dd>{(cyclesQuery.data?.items ?? []).find((c) => c.id === issue.cycleId)?.name ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-stone-400">Milestone</dt>
                  <dd>{(milestonesQuery.data?.items ?? []).find((m) => m.id === issue.milestoneId)?.name ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-stone-400">Estimate</dt>
                  <dd>{issue.estimate === null ? "—" : `${issue.estimate} pts`}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-stone-400">Parent</dt>
                  <dd>
                    {issue.parentId ? (
                      <Link href={`/issues/${issue.parentId}`} className="font-medium hover:underline">
                        {(() => {
                          const p = projectIssues.find((pi) => pi.id === issue.parentId);
                          return p ? `#${p.number} ${p.title}` : "Parent issue";
                        })()}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-stone-400">Reviewers</dt>
                  <dd className="flex flex-wrap gap-1.5">
                    {(issue.reviewers ?? []).length === 0 ? (
                      <span className="text-stone-500">None</span>
                    ) : (
                      (issue.reviewers ?? []).map((uid) => (
                        <span key={uid} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs dark:bg-stone-800">
                          {members.find((m) => m.userId === uid)?.user?.name ?? uid.slice(0, 8)}
                        </span>
                      ))
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase text-stone-400">Created</dt>
                  <dd>{formatDateTime(issue.createdAt)}</dd>
                </div>
                {issue.externalUrl?.startsWith("https://") ? (
                  <div>
                    <dt className="text-xs uppercase text-stone-400">External</dt>
                    <dd>
                      <a href={issue.externalUrl} target="_blank" rel="noreferrer" className="underline">
                        GitHub #{issue.externalNumber ?? ""}
                      </a>
                    </dd>
                  </div>
                ) : null}
              {(pullRequestsQuery.data?.items ?? []).length > 0 ? (
                <div>
                  <dt className="mb-1 text-xs uppercase text-stone-400">Pull requests</dt>
                  <dd className="space-y-1">
                    {(pullRequestsQuery.data?.items ?? []).map((pr) => (
                      <span key={pr.id} className="flex items-center gap-1.5 text-sm">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${pr.state === "merged" ? "bg-violet-100 text-violet-800 dark:text-violet-200" : pr.state === "closed" ? "bg-red-100 text-red-800 dark:text-red-200" : "bg-emerald-100 text-emerald-800 dark:text-emerald-200"}`}>
                          {pr.state}
                        </span>
                        <a href={pr.prUrl} target="_blank" rel="noreferrer" className="font-medium hover:underline">
                          #{pr.prNumber} {pr.prTitle}
                        </a>
                      </span>
                    ))}
                  </dd>
                </div>
              ) : null}
              <div>
                <dt className="mb-1 text-xs uppercase text-stone-400">Links</dt>
                <dd className="space-y-1.5">
                  {linksQuery.isLoading ? (
                    <span className="text-sm text-stone-500">Loading…</span>
                  ) : (linksQuery.data?.items ?? []).length === 0 ? (
                    <span className="text-sm text-stone-500">No links yet</span>
                  ) : (
                    (linksQuery.data?.items ?? []).map((link) => (
                      <span key={link.id} className="flex items-center gap-1.5 text-sm">
                        <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs dark:bg-stone-800">{link.type}</span>
                        <Link href={`/issues/${link.issueId}`} className="font-medium hover:underline">
                          #{link.linkedIssue.number} {link.linkedIssue.title}
                        </Link>
                        {canEditIssue ? (
                          <Button
                            type="button"
                            aria-label={`Remove link to ${link.linkedIssue.title}`}
                            disabled={deleteLinkMutation.isPending}
                            onClick={() => deleteLinkMutation.mutate(link.id)}
                            className="font-bold text-stone-400 hover:text-red-600 disabled:opacity-50"
                          >
                            ×
                          </Button>
                        ) : null}
                      </span>
                    ))
                  )}
                </dd>
                {canEditIssue ? (
                  <form
                    className="mt-2 flex flex-wrap gap-1.5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (linkTargetId) createLinkMutation.mutate();
                    }}
                  >
                    <Label htmlFor="link-target" className="sr-only">Link target issue</Label>
                    <Select value={linkTargetId || "__none__"} onValueChange={(v) => setLinkTargetId((v === "__none__" ? "" : v))}>
                      <SelectTrigger id="link-target" className={`${inputClass} w-auto text-sm`}>
                        <SelectValue placeholder="Choose issue…" />
                      </SelectTrigger>
                      <SelectContent>
                        {/* items */}<SelectItem value="__none__">Choose issue…</SelectItem>
                      {projectIssues
                        .filter((pi) => pi.id !== id)
                        .map((pi) => (
                          <SelectItem key={pi.id} value={pi.id}>#{pi.number} {pi.title}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Label htmlFor="link-type" className="sr-only">Link type</Label>
                    <Select value={linkType} onValueChange={(v) => setLinkType(v as IssueLinkType)}>
                      <SelectTrigger id="link-type" className={`${inputClass} w-auto text-sm`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {/* items */}<SelectItem value={ISSUE_LINK_TYPE.BLOCKS}>blocks</SelectItem>
                      <SelectItem value={ISSUE_LINK_TYPE.RELATES}>relates to</SelectItem>
                      <SelectItem value={ISSUE_LINK_TYPE.DUPLICATES}>duplicates</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      type="submit"
                      disabled={!linkTargetId || createLinkMutation.isPending}
                      className="rounded-md border border-stone-300 px-2 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-700"
                    >
                      Link
                    </Button>
                  </form>
                ) : null}
              </div>
              <div>
                <dt className="mb-1 text-xs uppercase text-stone-400">Watchers</dt>
                <dd className="flex flex-wrap items-center gap-1.5">
                  {watchersQuery.isLoading ? (
                    <span className="text-sm text-stone-500">Loading…</span>
                  ) : watchers.length === 0 ? (
                    <span className="text-sm text-stone-500">No watchers yet</span>
                  ) : (
                    watchers.map((w) => (
                      <span key={w.userId} className="flex items-center gap-1 text-sm">
                        <Avatar label={w.user?.name ?? w.userId} size="sm" />
                        <span>{w.user?.name ?? w.user?.email ?? w.userId.slice(0, 8)}</span>
                      </span>
                    ))
                  )}
                </dd>
              </div>
              </dl>
              <div className="space-y-2">
                <Button
                  type="button"
                  disabled={voteMutation.isPending}
                  onClick={() => voteMutation.mutate()}
                  className="w-full rounded-md border border-stone-300 px-4 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:hover:bg-stone-800"
                >
                  {issue.votedByMe ? "♥" : "♡"} Vote ({issue.voteCount})
                </Button>
                {canEditIssue ? (
                  <>
                    <Button
                      type="button"
                      disabled={cloneMutation.isPending}
                      onClick={() => cloneMutation.mutate()}
                      className="w-full rounded-md border border-stone-300 px-4 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:hover:bg-stone-800"
                    >
                      Clone issue
                    </Button>
                    <div className="flex gap-1.5">
                      <Label htmlFor="move-target" className="sr-only">Move to project</Label>
                      <Select value={moveTargetId || "__none__"} onValueChange={(v) => setMoveTargetId((v === "__none__" ? "" : v))}>
                        <SelectTrigger id="move-target" className={`${inputClass} w-auto flex-1 text-sm`}>
                          <SelectValue placeholder="Move to…" />
                        </SelectTrigger>
                        <SelectContent>
                          {/* items */}<SelectItem value="__none__">Move to…</SelectItem>
                        {(allProjectsQuery.data?.items ?? [])
                          .filter((p) => p.id !== projectId)
                          .map((p) => (
                            <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        disabled={!moveTargetId || moveMutation.isPending}
                        onClick={() => moveMutation.mutate()}
                        className="rounded-md border border-stone-300 px-3 py-2 text-sm font-medium disabled:opacity-50 dark:border-stone-700"
                      >
                        Move
                      </Button>
                    </div>
                    <Button
                      type="button"
                      disabled={shareMutation.isPending}
                      onClick={() => shareMutation.mutate()}
                      className="w-full rounded-md border border-stone-300 px-4 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:hover:bg-stone-800"
                    >
                      Create share link
                    </Button>
                    {shareUrl ? (
                      <p className="break-all rounded-md bg-stone-100 p-2 font-mono text-xs dark:bg-stone-800">{shareUrl}</p>
                    ) : null}
                  </>
                ) : null}
                {(revisionsQuery.data?.items ?? []).length > 0 ? (
                  <div>
                    <h3 className="mb-1 text-xs font-semibold uppercase text-stone-400">Revisions</h3>
                    <ul className="space-y-1 text-xs text-stone-500">
                      {(revisionsQuery.data?.items ?? []).slice(0, 5).map((rev) => (
                        <li key={rev.id} className="flex items-center gap-2">
                          <span className="flex-1 truncate">
                            {rev.title} · {formatRelativeTime(rev.createdAt)}
                          </span>
                          {canEditIssue ? (
                            <Button
                              type="button"
                              disabled={restoreRevisionMutation.isPending}
                              onClick={() => restoreRevisionMutation.mutate(rev.id)}
                              className="font-medium text-emerald-700 hover:underline disabled:opacity-50"
                            >
                              Restore
                            </Button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {pluginPanels.length > 0 ? (
                  <div className="space-y-3">
                    {pluginPanels.map(({ plugin, panel }) => {
                      const sep = panel.url.includes("?") ? "&" : "?";
                      const src = `${panel.url}${sep}projectId=${encodeURIComponent(projectId)}&issueId=${encodeURIComponent(id)}&pluginId=${encodeURIComponent(plugin.id)}`;
                      return (
                        <div key={`${plugin.id}:${panel.key}`}>
                          <h3 className="mb-1 text-xs font-semibold uppercase text-stone-400">
                            {panel.title} <span className="normal-case font-normal">· {plugin.name}</span>
                          </h3>
                          <iframe
                            title={panel.title}
                            src={src}
                            sandbox="allow-scripts"
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            className="h-48 w-full rounded-md border border-stone-200 dark:border-stone-800"
                          />
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
              <Button
                type="button"
                disabled={watchMutation.isPending}
                onClick={() => watchMutation.mutate()}
                className="w-full rounded-md border border-stone-300 px-4 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:hover:bg-stone-800"
              >
                {isWatching ? "Unwatch" : "Watch"}
              </Button>
              {myRole === "owner" ||
              myRole === "maintainer" ||
              issue.reporterId === user?.id ||
              issue.assigneeId === user?.id ? (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      type="button"
                      className="w-full rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 dark:bg-red-950 dark:text-red-300"
                    >
                      Delete issue
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete this issue?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This permanently deletes the issue, its comments, and its attachments.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        onClick={() => deleteIssueMutation.mutate()}
                      >
                        Delete issue
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : null}
            </aside>
          </div>
        </>
      )}
    </RequireAuth>
  );
}
