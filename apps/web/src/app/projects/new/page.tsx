"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ErrorState, errorMessage } from "../../../components/states.js";
import { RequireAuth } from "../../../components/RequireAuth.js";
import {
  api,
  PROJECT_VISIBILITY,
  ROLE,
  type ProjectRole,
  type ProjectVisibility,
} from "../../../lib/api.js";
import { queryKeys } from "../../../lib/query-keys.js";

export default function NewProjectPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [githubRepo, setGithubRepo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [visibility, setVisibility] = useState<ProjectVisibility>(PROJECT_VISIBILITY.PRIVATE);
  const [workspaceDefaultRole, setWorkspaceDefaultRole] = useState<ProjectRole>(ROLE.MEMBER);

  const workspacesQuery = useQuery({
    queryKey: ["workspaces"],
    queryFn: () => api.listWorkspaces(),
  });
  const workspaces = workspacesQuery.data?.items ?? [];

  const mutation = useMutation({
    mutationFn: () =>
      api.createProject({
        name,
        githubRepoFullName: githubRepo.trim() ? githubRepo.trim() : null,
        workspaceId: workspaceId || null,
        visibility: workspaceId ? visibility : PROJECT_VISIBILITY.PRIVATE,
        workspaceDefaultRole,
      }),
    onSuccess: async (project) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.projects() });
      router.push(`/projects/${project.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    mutation.mutate();
  };

  const inputClass = "w-full rounded-md border border-stone-300 px-3 py-2";
  return (
    <RequireAuth>
      <form onSubmit={onSubmit} className="mx-auto max-w-md space-y-4">
        <h1 className="text-2xl font-bold">New project</h1>
        {error ? <ErrorState message={error} /> : null}
        <div>
          <label htmlFor="name" className="mb-1 block text-sm font-medium">Project name</label>
          <input id="name" required value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
        </div>
        <div>
          <label htmlFor="githubRepoFullName" className="mb-1 block text-sm font-medium">
            GitHub repo (owner/repo, optional)
          </label>
          <input id="githubRepoFullName" value={githubRepo} onChange={(e) => setGithubRepo(e.target.value)} placeholder="devpulse/demo" className={inputClass} />
        </div>
        {workspaces.length > 0 ? (
          <>
            <div>
              <label htmlFor="workspace" className="mb-1 block text-sm font-medium">Workspace (optional)</label>
              <select id="workspace" value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)} className={inputClass}>
                <option value="">No workspace (personal)</option>
                {workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>{ws.name} ({ws.role})</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="visibility" className="mb-1 block text-sm font-medium">Visibility</label>
              <select id="visibility" disabled={!workspaceId} value={visibility} onChange={(e) => setVisibility(e.target.value as ProjectVisibility)} className={inputClass}>
                <option value={PROJECT_VISIBILITY.PRIVATE}>Private — only project members</option>
                <option value={PROJECT_VISIBILITY.WORKSPACE}>Workspace — all workspace members</option>
              </select>
            </div>
            {workspaceId && visibility === PROJECT_VISIBILITY.WORKSPACE ? (
              <div>
                <label htmlFor="workspaceDefaultRole" className="mb-1 block text-sm font-medium">
                  Role workspace members get by default
                </label>
                <select id="workspaceDefaultRole" value={workspaceDefaultRole} onChange={(e) => setWorkspaceDefaultRole(e.target.value as ProjectRole)} className={inputClass}>
                  <option value={ROLE.MAINTAINER}>maintainer</option>
                  <option value={ROLE.MEMBER}>member</option>
                  <option value={ROLE.COMMENTER}>commenter</option>
                  <option value={ROLE.VIEWER}>viewer</option>
                </select>
                <p className="mt-1 text-xs text-stone-500">You assign this default; explicit project members keep their own role.</p>
              </div>
            ) : null}
          </>
        ) : null}
        <button type="submit" disabled={mutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 font-medium text-white dark:text-stone-900 disabled:opacity-50">
          {mutation.isPending ? "Creating…" : "Create project"}
        </button>
      </form>
    </RequireAuth>
  );
}
