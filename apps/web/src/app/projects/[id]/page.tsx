"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useEffect, useState, type FormEvent } from "react";
import { IssueItem } from "../../../components/IssueItem.js";
import { RequireAuth } from "../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, SkeletonRows, errorMessage } from "../../../components/states.js";
import { IssueBoard } from "../../../components/IssueBoard.js";
import { CustomFieldInput, type CustomValue } from "../../../components/CustomFieldInput.js";
import { api, memberLabel, type IssuePriority, type IssueStatus, type SavedView } from "../../../lib/api.js";
import { useAuth } from "../../../lib/auth.js";
import { queryKeys } from "../../../lib/query-keys.js";
import { useProjectEvents } from "../../../lib/useProjectEvents.js";

export default function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  useProjectEvents(id);
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [search, setSearch] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [priorityFilter, setPriorityFilter] = useState("");
  const [labelFilter, setLabelFilter] = useState("");
  const [createPriority, setCreatePriority] = useState<IssuePriority>("none");
  const [createDue, setCreateDue] = useState("");
  const [createLabelIds, setCreateLabelIds] = useState<string[]>([]);
  const [createIssueTypeId, setCreateIssueTypeId] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [createCustomValues, setCreateCustomValues] = useState<Record<string, CustomValue>>({});
  const [viewMode, setViewMode] = useState<"list" | "board" | "table" | "calendar" | "timeline">("list");
  const [tableSort, setTableSort] = useState<{ key: string; dir: 1 | -1 }>({ key: "number", dir: 1 });
  const [titleColWidth, setTitleColWidth] = useState<number>(() => {
    try {
      return Number(localStorage.getItem("dp-table-title-w")) || 320;
    } catch {
      return 320;
    }
  });
  const [viewName, setViewName] = useState("");

  const filters = {
    status: statusFilter,
    priority: priorityFilter,
    labelId: labelFilter,
    assigneeId: assigneeFilter,
    q: search,
  };
  const projectQuery = useQuery({ queryKey: queryKeys.project(id), queryFn: () => api.getProject(id) });
  const membersQuery = useQuery({ queryKey: queryKeys.members(id), queryFn: () => api.listMembers(id) });
  const labelsQuery = useQuery({ queryKey: ["labels", id], queryFn: () => api.listLabels(id) });
  const issueTypesQuery = useQuery({
    queryKey: ["issue-types", id],
    queryFn: () => api.listIssueTypes(id),
  });
  const templatesQuery = useQuery({
    queryKey: ["issue-templates", id],
    queryFn: () => api.listIssueTemplates(id),
  });
  const [debouncedTitle, setDebouncedTitle] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedTitle(title.trim()), 400);
    return () => clearTimeout(timer);
  }, [title]);
  const similarQuery = useQuery({
    queryKey: ["similar-issues", id, debouncedTitle],
    queryFn: () => api.similarIssues(id, debouncedTitle),
    enabled: debouncedTitle.length >= 4,
  });
  const customFieldsQuery = useQuery({
    queryKey: ["custom-fields", id],
    queryFn: () => api.listCustomFields(id),
  });
  const createFieldDefs = (customFieldsQuery.data?.items ?? []).filter(
    (f) => f.issueTypeId === null || f.issueTypeId === (createIssueTypeId || null),
  );
  const memberOptions = (membersQuery.data?.items ?? []).map((m) => ({
    userId: m.userId,
    label: memberLabel(m),
  }));
  const projectLabels = labelsQuery.data?.items ?? [];
  const myRole = (membersQuery.data?.items ?? []).find((m) => m.userId === user?.id)?.role;
  const canCreateIssue = myRole === "owner" || myRole === "maintainer" || myRole === "member";
  const issuesQuery = useInfiniteQuery({
    queryKey: queryKeys.issues(id, filters),
    queryFn: ({ pageParam }) => api.listIssues(id, { ...filters, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const viewsQuery = useQuery({ queryKey: ["views", id], queryFn: () => api.listViews(id) });
  const cyclesQuery = useQuery({ queryKey: ["cycles", id], queryFn: () => api.listCycles(id) });
  const milestonesQuery = useQuery({
    queryKey: ["milestones", id],
    queryFn: () => api.listMilestones(id),
  });
  const [cycleName, setCycleName] = useState("");
  const [cycleStart, setCycleStart] = useState("");
  const [cycleEnd, setCycleEnd] = useState("");
  const [milestoneName, setMilestoneName] = useState("");
  const [milestoneDue, setMilestoneDue] = useState("");
  const canManagePlanning = myRole === "owner" || myRole === "maintainer";
  const invalidatePlanning = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["cycles", id] }),
      queryClient.invalidateQueries({ queryKey: ["milestones", id] }),
      queryClient.invalidateQueries({ queryKey: ["issues", id] }),
    ]);
  const createCycleMutation = useMutation({
    mutationFn: () =>
      api.createCycle(id, {
        name: cycleName.trim(),
        startDate: new Date(cycleStart).toISOString(),
        endDate: new Date(cycleEnd).toISOString(),
      }),
    onSuccess: async () => {
      setCycleName("");
      setCycleStart("");
      setCycleEnd("");
      await invalidatePlanning();
    },
    onError: (err) => setFormError(errorMessage(err)),
  });
  const completeCycleMutation = useMutation({
    mutationFn: (cycleId: string) => api.completeCycle(id, cycleId),
    onSuccess: invalidatePlanning,
    onError: (err) => setFormError(errorMessage(err)),
  });
  const deleteCycleMutation = useMutation({
    mutationFn: (cycleId: string) => api.deleteCycle(id, cycleId),
    onSuccess: invalidatePlanning,
    onError: (err) => setFormError(errorMessage(err)),
  });
  const createMilestoneMutation = useMutation({
    mutationFn: () =>
      api.createMilestone(id, {
        name: milestoneName.trim(),
        dueDate: milestoneDue ? new Date(milestoneDue).toISOString() : null,
      }),
    onSuccess: async () => {
      setMilestoneName("");
      setMilestoneDue("");
      await invalidatePlanning();
    },
    onError: (err) => setFormError(errorMessage(err)),
  });
  const completeMilestoneMutation = useMutation({
    mutationFn: (milestoneId: string) => api.completeMilestone(id, milestoneId),
    onSuccess: invalidatePlanning,
    onError: (err) => setFormError(errorMessage(err)),
  });
  const deleteMilestoneMutation = useMutation({
    mutationFn: (milestoneId: string) => api.deleteMilestone(id, milestoneId),
    onSuccess: invalidatePlanning,
    onError: (err) => setFormError(errorMessage(err)),
  });
  const boardQueries = (["open", "in_progress", "done"] as IssueStatus[]).map((status) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks -- fixed-length array, stable order
    useQuery({
      queryKey: queryKeys.issues(id, { ...filters, status }),
      queryFn: () => api.listIssues(id, { ...filters, status }),
      enabled: viewMode === "board",
    }),
  );

  const saveViewMutation = useMutation({
    mutationFn: () =>
      api.createView(id, {
        name: viewName.trim(),
        query: {
          ...(statusFilter ? { status: statusFilter as IssueStatus } : {}),
          ...(priorityFilter ? { priority: priorityFilter as IssuePriority } : {}),
          ...(labelFilter ? { labelId: labelFilter } : {}),
          ...(assigneeFilter ? { assigneeId: assigneeFilter } : {}),
          ...(search ? { q: search } : {}),
        },
      }),
    onSuccess: async () => {
      setViewName("");
      await queryClient.invalidateQueries({ queryKey: ["views", id] });
    },
    onError: (err) => setFormError(errorMessage(err)),
  });
  const deleteViewMutation = useMutation({
    mutationFn: (viewId: string) => api.deleteView(id, viewId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["views", id] }),
    onError: (err) => setFormError(errorMessage(err)),
  });
  const moveMutation = useMutation({
    mutationFn: ({ issueId, status }: { issueId: string; status: IssueStatus }) =>
      api.updateIssue(issueId, { status }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["issues", id] }),
    onError: (err) => setFormError(errorMessage(err)),
  });

  const applyView = (view: SavedView) => {
    setStatusFilter(view.query.status ?? "");
    setPriorityFilter(view.query.priority ?? "");
    setLabelFilter(view.query.labelId ?? "");
    setAssigneeFilter(view.query.assigneeId ?? "");
    setSearch(view.query.q ?? "");
  };

  const createMutation = useMutation({
    mutationFn: () =>
      selectedTemplateId
        ? api.instantiateTemplate(id, selectedTemplateId, title.trim() || undefined)
        : api.createIssue(id, {
        title,
        description,
        priority: createPriority,
        dueDate: createDue ? new Date(createDue).toISOString() : null,
        assigneeId: assigneeId || null,
        issueTypeId: createIssueTypeId || null,
        customValues: createCustomValues,
        labelIds: createLabelIds,
      }),
    onSuccess: async () => {
      setTitle("");
      setDescription("");
      setAssigneeId("");
      setCreatePriority("none");
      setCreateDue("");
      setCreateLabelIds([]);
      setCreateCustomValues({});
      await queryClient.invalidateQueries({ queryKey: ["issues", id] });
    },
    onError: (err) => setFormError(errorMessage(err)),
  });

  const onCreate = (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    createMutation.mutate();
  };

  const inputClass = "rounded-md border border-stone-300 px-3 py-2";
  const issues = issuesQuery.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <RequireAuth>
      {projectQuery.isLoading ? (
        <LoadingState label="Loading project…" />
      ) : projectQuery.error ? (
        <ErrorState message={errorMessage(projectQuery.error)} />
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-2xl font-bold">{projectQuery.data?.name}</h1>
            <nav className="flex gap-4 text-sm font-medium">
              <Link href="/plans" className="hover:underline">Plans</Link>
              <Link href={`/projects/${id}/assets`} className="hover:underline">Assets</Link>
              <Link href={`/projects/${id}/itsm`} className="hover:underline">ITSM</Link>
              <Link href={`/projects/${id}/desk`} className="hover:underline">Desk</Link>
              <Link href={`/projects/${id}/timesheet`} className="hover:underline">Timesheet</Link>
              <Link href={`/projects/${id}/reports`} className="hover:underline">Reports</Link>
              <Link href={`/projects/${id}/docs`} className="hover:underline">Docs</Link>
              <Link href={`/projects/${id}/members`} className="hover:underline">Members</Link>
              <Link href={`/projects/${id}/activity`} className="hover:underline">Activity</Link>
              <Link href={`/projects/${id}/settings`} className="hover:underline">Settings</Link>
            </nav>
          </div>
          {projectQuery.data?.githubRepoFullName ? (
            <p className="mb-6">
              <a
                href={`https://github.com/${projectQuery.data.githubRepoFullName}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full border border-stone-300 bg-white dark:bg-stone-900 px-3 py-1 text-xs font-medium text-stone-700 shadow-sm hover:border-stone-500"
                aria-label={`Linked GitHub repository ${projectQuery.data.githubRepoFullName}`}
              >
                <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
                  <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
                </svg>
                {projectQuery.data.githubRepoFullName}
                <span className="text-stone-400">issues mirror here</span>
              </a>
            </p>
          ) : null}
          {projectQuery.data?.forgeRepoFullName ? (
            <p className="mb-6">
              <span
                className="inline-flex items-center gap-1.5 rounded-full border border-violet-300 bg-white dark:bg-stone-900 px-3 py-1 text-xs font-medium text-stone-700 dark:text-stone-200 shadow-sm"
                aria-label={`Linked Forgejo/Gitea repository ${projectQuery.data.forgeRepoFullName}`}
              >
                🔀 {projectQuery.data.forgeRepoFullName}
                <span className="text-stone-400">forge issues mirror here</span>
              </span>
            </p>
          ) : null}

          {canCreateIssue ? (
          <form onSubmit={onCreate} className="mb-8 space-y-3 rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-4 shadow-sm">
            <h2 className="font-semibold">New issue</h2>
            {formError ? <ErrorState message={formError} /> : null}
            {(templatesQuery.data?.items ?? []).length > 0 ? (
              <div>
                <label htmlFor="issue-template" className="mb-1 block text-sm font-medium">Start from template (optional)</label>
                <select id="issue-template" value={selectedTemplateId} onChange={(e) => setSelectedTemplateId(e.target.value)} className={inputClass}>
                  <option value="">Blank issue</option>
                  {(templatesQuery.data?.items ?? []).map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
                {selectedTemplateId ? (
                  <p className="mt-1 text-xs text-stone-500">Title below overrides the template title when filled in.</p>
                ) : null}
              </div>
            ) : null}
            <div>
              <label htmlFor="issue-title" className="mb-1 block text-sm font-medium">Title</label>
              <input id="issue-title" required value={title} onChange={(e) => setTitle(e.target.value)} className={`${inputClass} w-full`} />
              {(similarQuery.data?.items ?? []).length > 0 ? (
                <p className="mt-1 text-xs text-stone-500">
                  Similar:{" "}
                  {(similarQuery.data?.items ?? []).slice(0, 3).map((s, i, arr) => (
                    <span key={s.id}>
                      <Link href={`/issues/${s.id}`} className="font-medium hover:underline">
                        #{s.number} {s.title}
                      </Link>
                      {i < arr.length - 1 ? " · " : ""}
                    </span>
                  ))}
                </p>
              ) : null}
            </div>
            <div>
              <label htmlFor="issue-description" className="mb-1 block text-sm font-medium">Description</label>
              <textarea id="issue-description" value={description} onChange={(e) => setDescription(e.target.value)} className={`${inputClass} w-full`} rows={3} />
            </div>
            <div>
              <label htmlFor="issue-assignee" className="mb-1 block text-sm font-medium">Assignee</label>
              <select id="issue-assignee" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} className={inputClass}>
                <option value="">Unassigned</option>
                {(membersQuery.data?.items ?? [])
                  .filter((m) => ["owner", "maintainer", "member"].includes(m.role))
                  .map((m) => (
                  <option key={m.userId} value={m.userId}>{memberLabel(m)}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="issue-priority" className="mb-1 block text-sm font-medium">Priority</label>
              <select id="issue-priority" value={createPriority} onChange={(e) => setCreatePriority(e.target.value as IssuePriority)} className={inputClass}>
                <option value="none">none</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
                <option value="urgent">urgent</option>
              </select>
            </div>
            <div>
              <label htmlFor="issue-due" className="mb-1 block text-sm font-medium">Due date</label>
              <input id="issue-due" type="datetime-local" value={createDue} onChange={(e) => setCreateDue(e.target.value)} className={inputClass} />
            </div>
            {(issueTypesQuery.data?.items ?? []).length > 0 ? (
              <div>
                <label htmlFor="issue-type" className="mb-1 block text-sm font-medium">Issue type</label>
                <select id="issue-type" value={createIssueTypeId} onChange={(e) => setCreateIssueTypeId(e.target.value)} className={inputClass}>
                  <option value="">Untyped</option>
                  {(issueTypesQuery.data?.items ?? []).map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </div>
            ) : null}
            {createFieldDefs.map((field) => (
              <CustomFieldInput
                key={field.id}
                field={field}
                value={createCustomValues[field.id]}
                onChange={(v) => setCreateCustomValues((prev) => ({ ...prev, [field.id]: v }))}
                memberOptions={memberOptions}
              />
            ))}
            {projectLabels.length > 0 ? (
              <fieldset>
                <legend className="mb-1 text-sm font-medium">Labels</legend>
                <div className="flex flex-wrap gap-2">
                  {projectLabels.map((label) => (
                    <label key={label.id} className="flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs" style={{ borderColor: label.color }}>
                      <input
                        type="checkbox"
                        checked={createLabelIds.includes(label.id)}
                        onChange={(e) =>
                          setCreateLabelIds((prev) =>
                            e.target.checked
                              ? [...prev, label.id]
                              : prev.filter((x) => x !== label.id),
                          )
                        }
                      />
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: label.color }} />
                      {label.name}
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
            <button type="submit" disabled={createMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">
              {createMutation.isPending ? "Creating…" : "Create issue"}
            </button>
          </form>
          ) : myRole ? (
            <p className="mb-8 text-sm text-stone-500">
              Your role ({myRole}) can’t create issues in this project.
            </p>
          ) : null}

          <div className="mb-4 flex flex-wrap gap-3">
            <div>
              <label htmlFor="status-filter" className="sr-only">Status</label>
              <select id="status-filter" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={inputClass}>
                <option value="">All statuses</option>
                <option value="open">open</option>
                <option value="in_progress">in_progress</option>
                <option value="done">done</option>
              </select>
            </div>
            <div>
              <label htmlFor="assignee-filter" className="sr-only">Filter by assignee</label>
              <select id="assignee-filter" value={assigneeFilter} onChange={(e) => setAssigneeFilter(e.target.value)} className={inputClass}>
                <option value="">All assignees</option>
                {(membersQuery.data?.items ?? []).map((m) => (
                  <option key={m.userId} value={m.userId}>{memberLabel(m)}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="priority-filter" className="sr-only">Priority</label>
              <select id="priority-filter" value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} className={inputClass}>
                <option value="">All priorities</option>
                <option value="urgent">urgent</option>
                <option value="high">high</option>
                <option value="medium">medium</option>
                <option value="low">low</option>
                <option value="none">none</option>
              </select>
            </div>
            <div>
              <label htmlFor="label-filter" className="sr-only">Label</label>
              <select id="label-filter" value={labelFilter} onChange={(e) => setLabelFilter(e.target.value)} className={inputClass}>
                <option value="">All labels</option>
                {projectLabels.map((label) => (
                  <option key={label.id} value={label.id}>{label.name}</option>
                ))}
              </select>
            </div>
            <div className="min-w-48 flex-1">
              <label htmlFor="search" className="sr-only">Search issues</label>
              <input id="search" placeholder="Search issues…" value={search} onChange={(e) => setSearch(e.target.value)} className={`${inputClass} w-full`} />
            </div>
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-2">
            <div role="group" aria-label="View mode" className="flex overflow-hidden rounded-md border border-stone-300 dark:border-stone-700">
              {(["list", "board", "table", "calendar", "timeline"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={viewMode === mode}
                  onClick={() => setViewMode(mode)}
                  className={`px-3 py-1.5 text-sm font-medium capitalize ${
                    viewMode === mode
                      ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900"
                      : "bg-white dark:bg-stone-900"
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
            {(viewsQuery.data?.items ?? []).map((view) => (
              <span
                key={view.id}
                className="inline-flex items-center gap-1 rounded-full border border-stone-300 px-2 py-1 text-xs dark:border-stone-700"
              >
                <button type="button" onClick={() => applyView(view)} className="font-medium hover:underline">
                  {view.name}
                  {view.shared ? " · shared" : ""}
                </button>
                {view.userId === user?.id ? (
                  <button
                    type="button"
                    aria-label={`Delete view ${view.name}`}
                    onClick={() => deleteViewMutation.mutate(view.id)}
                    className="font-bold text-stone-400 hover:text-red-600"
                  >
                    ×
                  </button>
                ) : null}
              </span>
            ))}
            <form
              className="flex items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                if (viewName.trim()) saveViewMutation.mutate();
              }}
            >
              <label htmlFor="view-name" className="sr-only">New view name</label>
              <input
                id="view-name"
                value={viewName}
                onChange={(e) => setViewName(e.target.value)}
                placeholder="Save current filters as…"
                className="rounded-md border border-stone-300 px-2 py-1.5 text-sm dark:border-stone-700 dark:bg-stone-900"
              />
              <button
                type="submit"
                disabled={!viewName.trim() || saveViewMutation.isPending}
                className="rounded-md border border-stone-300 px-2 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-700"
              >
                Save view
              </button>
            </form>
            <button
              type="button"
              onClick={() => {
                setAssigneeFilter(user?.id ?? "");
                setViewMode("board");
              }}
              className="rounded-md border border-stone-300 px-2 py-1.5 text-sm font-medium dark:border-stone-700"
            >
              Standup (my board)
            </button>
          </div>

          <div className="mb-6 grid gap-4 md:grid-cols-2">
            <section aria-label="Cycles" className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
              <h2 className="mb-2 text-sm font-semibold">Cycles</h2>
              {(cyclesQuery.data?.items ?? []).length === 0 ? (
                <p className="text-sm text-stone-500">No cycles yet.</p>
              ) : (
                <ul className="space-y-1.5 text-sm">
                  {(cyclesQuery.data?.items ?? []).map((cycle) => (
                    <li key={cycle.id} className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{cycle.name}</span>
                      <span className="text-xs text-stone-500">
                        {new Date(cycle.startDate).toLocaleDateString()} – {new Date(cycle.endDate).toLocaleDateString()}
                        {cycle.completedAt ? " · completed" : ""}
                        {cycle.progress ? ` · ${cycle.progress.byStatus.done}/${cycle.progress.total} done (${cycle.progress.percentDone}%)` : ""}
                      </span>
                      {canManagePlanning && !cycle.completedAt ? (
                        <>
                          <button type="button" disabled={completeCycleMutation.isPending} onClick={() => completeCycleMutation.mutate(cycle.id)} className="text-xs font-medium text-emerald-700 hover:underline disabled:opacity-50">Complete</button>
                          <button type="button" disabled={deleteCycleMutation.isPending} onClick={() => deleteCycleMutation.mutate(cycle.id)} className="text-xs font-medium text-red-600 hover:underline disabled:opacity-50">Delete</button>
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {canManagePlanning ? (
                <form
                  className="mt-2 flex flex-wrap gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (cycleName.trim() && cycleStart && cycleEnd) createCycleMutation.mutate();
                  }}
                >
                  <label htmlFor="cycle-name" className="sr-only">Cycle name</label>
                  <input id="cycle-name" required value={cycleName} onChange={(e) => setCycleName(e.target.value)} placeholder="Sprint 1" className="rounded-md border border-stone-300 px-2 py-1.5 text-sm dark:border-stone-700 dark:bg-stone-900" />
                  <label htmlFor="cycle-start" className="sr-only">Start date</label>
                  <input id="cycle-start" required type="date" value={cycleStart} onChange={(e) => setCycleStart(e.target.value)} className="rounded-md border border-stone-300 px-2 py-1.5 text-sm dark:border-stone-700 dark:bg-stone-900" />
                  <label htmlFor="cycle-end" className="sr-only">End date</label>
                  <input id="cycle-end" required type="date" value={cycleEnd} onChange={(e) => setCycleEnd(e.target.value)} className="rounded-md border border-stone-300 px-2 py-1.5 text-sm dark:border-stone-700 dark:bg-stone-900" />
                  <button type="submit" disabled={createCycleMutation.isPending} className="rounded-md bg-stone-900 px-2 py-1.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900">
                    Create cycle
                  </button>
                </form>
              ) : null}
            </section>
            <section aria-label="Milestones" className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
              <h2 className="mb-2 text-sm font-semibold">Milestones</h2>
              {(milestonesQuery.data?.items ?? []).length === 0 ? (
                <p className="text-sm text-stone-500">No milestones yet.</p>
              ) : (
                <ul className="space-y-1.5 text-sm">
                  {(milestonesQuery.data?.items ?? []).map((milestone) => (
                    <li key={milestone.id} className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{milestone.name}</span>
                      <span className="text-xs text-stone-500">
                        {milestone.dueDate ? `due ${new Date(milestone.dueDate).toLocaleDateString()} · ` : ""}
                        {milestone.completedAt ? "completed" : ""}
                        {milestone.progress ? `${milestone.progress.byStatus.done}/${milestone.progress.total} done (${milestone.progress.percentDone}%)` : ""}
                      </span>
                      {canManagePlanning && !milestone.completedAt ? (
                        <>
                          <button type="button" disabled={completeMilestoneMutation.isPending} onClick={() => completeMilestoneMutation.mutate(milestone.id)} className="text-xs font-medium text-emerald-700 hover:underline disabled:opacity-50">Complete</button>
                          <button type="button" disabled={deleteMilestoneMutation.isPending} onClick={() => deleteMilestoneMutation.mutate(milestone.id)} className="text-xs font-medium text-red-600 hover:underline disabled:opacity-50">Delete</button>
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {canManagePlanning ? (
                <form
                  className="mt-2 flex flex-wrap gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (milestoneName.trim()) createMilestoneMutation.mutate();
                  }}
                >
                  <label htmlFor="milestone-name" className="sr-only">Milestone name</label>
                  <input id="milestone-name" required value={milestoneName} onChange={(e) => setMilestoneName(e.target.value)} placeholder="v1.0 launch" className="rounded-md border border-stone-300 px-2 py-1.5 text-sm dark:border-stone-700 dark:bg-stone-900" />
                  <label htmlFor="milestone-due" className="sr-only">Due date (optional)</label>
                  <input id="milestone-due" type="date" value={milestoneDue} onChange={(e) => setMilestoneDue(e.target.value)} className="rounded-md border border-stone-300 px-2 py-1.5 text-sm dark:border-stone-700 dark:bg-stone-900" />
                  <button type="submit" disabled={createMilestoneMutation.isPending} className="rounded-md bg-stone-900 px-2 py-1.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900">
                    Create milestone
                  </button>
                </form>
              ) : null}
            </section>
          </div>

          {viewMode === "board" ? (
            boardQueries.some((q) => q.isLoading) ? (
              <SkeletonRows count={4} />
            ) : boardQueries.some((q) => q.error) ? (
              <ErrorState message={errorMessage(boardQueries.find((q) => q.error)?.error ?? new Error("Failed to load board"))} />
            ) : (
              <>
                <IssueBoard
                  columns={(["open", "in_progress", "done"] as IssueStatus[]).map((status, i) => ({
                    status,
                    issues: boardQueries[i]?.data?.items ?? [],
                  }))}
                  canMove={canCreateIssue}
                  onMove={(issueId, status) => moveMutation.mutate({ issueId, status })}
                  assigneeLabelFor={(issue) => {
                    const m = (membersQuery.data?.items ?? []).find((x) => x.userId === issue.assigneeId);
                    return m ? memberLabel(m) : null;
                  }}
                />
                {boardQueries.some((q) => q.data?.nextCursor) ? (
                  <p className="mt-2 text-xs text-stone-500">
                    Showing the first page per column — use the list view for the full set.
                  </p>
                ) : null}
              </>
            )
          ) : viewMode === "table" ? (
            issues.length === 0 ? (
              <EmptyState message="No issues match." />
            ) : (
              <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white shadow-sm dark:border-stone-800 dark:bg-stone-900">
                <table className="w-full text-left text-sm">
                  <thead className="bg-stone-50 text-xs uppercase text-stone-500 dark:bg-stone-800">
                    <tr>
                      {(
                        [
                          ["number", "#"],
                          ["title", "Title"],
                          ["status", "Status"],
                          ["priority", "Priority"],
                          ["estimate", "Estimate"],
                          ["assignee", "Assignee"],
                          ["dueDate", "Due"],
                        ] as const
                      ).map(([key, label]) => (
                        <th key={key} className="relative px-3 py-2" style={key === "title" ? { width: titleColWidth } : undefined}>
                          <button
                            type="button"
                            onClick={() =>
                              setTableSort((prev) =>
                                prev.key === key ? { key, dir: (prev.dir * -1) as 1 | -1 } : { key, dir: 1 },
                              )
                            }
                            className="font-semibold hover:underline"
                          >
                            {label}
                            {tableSort.key === key ? (tableSort.dir === 1 ? " ↑" : " ↓") : ""}
                          </button>
                          {key === "title" ? (
                            <span
                              role="separator"
                              aria-label="Resize title column"
                              className="absolute right-0 top-0 h-full w-2 cursor-col-resize"
                              onMouseDown={(event) => {
                                event.preventDefault();
                                const startX = event.clientX;
                                const startW = titleColWidth;
                                const onMove = (move: MouseEvent) => setTitleColWidth(Math.max(140, startW + move.clientX - startX));
                                const onUp = () => {
                                  window.removeEventListener("mousemove", onMove);
                                  window.removeEventListener("mouseup", onUp);
                                  try {
                                    localStorage.setItem("dp-table-title-w", String(titleColWidth));
                                  } catch {
                                    // storage unavailable; width still applies this session
                                  }
                                };
                                window.addEventListener("mousemove", onMove);
                                window.addEventListener("mouseup", onUp);
                              }}
                            />
                          ) : null}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {[...issues]
                      .sort((a, b) => {
                        const av = tableSort.key === "assignee" ? (a.assigneeId ?? "") : String(a[tableSort.key as keyof typeof a] ?? "");
                        const bv = tableSort.key === "assignee" ? (b.assigneeId ?? "") : String(b[tableSort.key as keyof typeof b] ?? "");
                        return av.localeCompare(bv, undefined, { numeric: true }) * tableSort.dir;
                      })
                      .map((issue) => (
                        <tr key={issue.id} className="border-t border-stone-100 dark:border-stone-800">
                          <td className="px-3 py-2 text-stone-400">{issue.key ?? `#${issue.number}`}</td>
                          <td className="px-3 py-2 font-medium">
                            <Link href={`/issues/${issue.id}`} className="hover:underline">{issue.title}</Link>
                          </td>
                          <td className="px-3 py-2">{issue.status}</td>
                          <td className="px-3 py-2">{issue.priority}</td>
                          <td className="px-3 py-2">{issue.estimate ?? "—"}</td>
                          <td className="px-3 py-2">
                            {issue.assigneeId
                              ? ((membersQuery.data?.items ?? []).find((m) => m.userId === issue.assigneeId)?.user?.name ?? "—")
                              : "—"}
                          </td>
                          <td className="px-3 py-2">{issue.dueDate ? new Date(issue.dueDate).toLocaleDateString() : "—"}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )
          ) : viewMode === "calendar" ? (
            issues.length === 0 ? (
              <EmptyState message="No issues match." />
            ) : (
              <div className="space-y-4">
                {[...new Set(issues.map((i) => (i.dueDate ? i.dueDate.slice(0, 10) : "No due date")))]
                  .sort()
                  .map((day) => (
                    <section key={day}>
                      <h3 className="mb-1 text-sm font-semibold">{day === "No due date" ? day : new Date(day).toLocaleDateString()}</h3>
                      <ul className="space-y-1.5">
                        {issues
                          .filter((i) => (i.dueDate ? i.dueDate.slice(0, 10) : "No due date") === day)
                          .map((issue) => (
                            <li key={issue.id} className="rounded-md border border-stone-200 bg-white px-3 py-2 text-sm dark:border-stone-800 dark:bg-stone-900">
                              <Link href={`/issues/${issue.id}`} className="font-medium hover:underline">
                                {issue.key ?? `#${issue.number}`} {issue.title}
                              </Link>{" "}
                              <span className="text-xs text-stone-500">({issue.status})</span>
                            </li>
                          ))}
                      </ul>
                    </section>
                  ))}
              </div>
            )
          ) : viewMode === "timeline" ? (
            issues.length === 0 ? (
              <EmptyState message="No issues match." />
            ) : (
              <div className="space-y-1.5">
                {(() => {
                  const times = issues.flatMap((i) => [new Date(i.createdAt).getTime(), new Date(i.dueDate ?? i.createdAt).getTime()]);
                  const min = Math.min(...times, Date.now());
                  const max = Math.max(...times, Date.now());
                  const span = Math.max(max - min, 86400000);
                  return issues.map((issue) => {
                    const start = ((new Date(issue.createdAt).getTime() - min) / span) * 100;
                    const end = ((new Date(issue.dueDate ?? issue.createdAt).getTime() - min) / span) * 100;
                    return (
                      <div key={issue.id} className="flex items-center gap-2 text-sm">
                        <Link href={`/issues/${issue.id}`} className="w-44 shrink-0 truncate font-medium hover:underline">
                          {issue.key ?? `#${issue.number}`} {issue.title}
                        </Link>
                        <div className="relative h-4 flex-1 rounded bg-stone-100 dark:bg-stone-800">
                          <div
                            className="absolute top-1 h-2 rounded bg-stone-500 dark:bg-stone-300"
                            style={{ left: `${start}%`, width: `${Math.max(1.5, end - start)}%` }}
                            title={`${new Date(issue.createdAt).toLocaleDateString()}${issue.dueDate ? ` → ${new Date(issue.dueDate).toLocaleDateString()}` : ""}`}
                          />
                        </div>
                        <span className="w-24 shrink-0 text-right text-xs text-stone-500">{issue.status}</span>
                      </div>
                    );
                  });
                })()}
              </div>
            )
          ) : issuesQuery.isLoading ? (
            <SkeletonRows count={4} />
          ) : issuesQuery.error ? (
            <ErrorState message={errorMessage(issuesQuery.error)} />
          ) : issues.length === 0 ? (
            <EmptyState message="No issues match. Create the first issue above." />
          ) : (
            <ul className="space-y-2">
              {issues.map((issue) => {
                const assignee = (membersQuery.data?.items ?? []).find(
                  (m) => m.userId === issue.assigneeId,
                );
                return (
                  <IssueItem
                    key={issue.id}
                    issue={issue}
                    assigneeLabel={assignee ? memberLabel(assignee) : null}
                  />
                );
              })}
            </ul>
          )}
          {issuesQuery.hasNextPage ? (
            <button
              type="button"
              disabled={issuesQuery.isFetchingNextPage}
              onClick={() => void issuesQuery.fetchNextPage()}
              className="mt-4 rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800"
            >
              {issuesQuery.isFetchingNextPage ? "Loading more…" : "Load more issues"}
            </button>
          ) : null}
        </>
      )}
    </RequireAuth>
  );
}
