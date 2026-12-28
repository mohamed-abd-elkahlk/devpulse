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
import { Input } from "../../../components/ui/input.js";
import { Label } from "../../../components/ui/label.js";
import { Button } from "../../../components/ui/button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../components/ui/select.js";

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
          <Label htmlFor="name" className="mb-1 block text-sm font-medium">Project name</Label>
          <Input id="name" required value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
        </div>
        <div>
          <Label htmlFor="githubRepoFullName" className="mb-1 block text-sm font-medium">
            GitHub repo (owner/repo, optional)
          </Label>
          <Input id="githubRepoFullName" value={githubRepo} onChange={(e) => setGithubRepo(e.target.value)} placeholder="devpulse/demo" className={inputClass} />
        </div>
        {workspaces.length > 0 ? (
          <>
            <div>
              <Label htmlFor="workspace" className="mb-1 block text-sm font-medium">Workspace (optional)</Label>
              <Select value={workspaceId || "__none__"} onValueChange={(v) => setWorkspaceId((v === "__none__" ? "" : v))}>
                <SelectTrigger id="workspace" className={inputClass}>
                  <SelectValue placeholder="No workspace (personal)" />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value="__none__">No workspace (personal)</SelectItem>
                {workspaces.map((ws) => (
                  <SelectItem key={ws.id} value={ws.id}>{ws.name} ({ws.role})</SelectItem>
                ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="visibility" className="mb-1 block text-sm font-medium">Visibility</Label>
              <Select value={visibility} onValueChange={(v) => setVisibility(v as ProjectVisibility)} disabled={!workspaceId}>
                <SelectTrigger id="visibility" className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value={PROJECT_VISIBILITY.PRIVATE}>Private — only project members</SelectItem>
                <SelectItem value={PROJECT_VISIBILITY.WORKSPACE}>Workspace — all workspace members</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {workspaceId && visibility === PROJECT_VISIBILITY.WORKSPACE ? (
              <div>
                <Label htmlFor="workspaceDefaultRole" className="mb-1 block text-sm font-medium">
                  Role workspace members get by default
                </Label>
                <Select value={workspaceDefaultRole} onValueChange={(v) => setWorkspaceDefaultRole(v as ProjectRole)}>
                  <SelectTrigger id="workspaceDefaultRole" className={inputClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value={ROLE.MAINTAINER}>maintainer</SelectItem>
                  <SelectItem value={ROLE.MEMBER}>member</SelectItem>
                  <SelectItem value={ROLE.COMMENTER}>commenter</SelectItem>
                  <SelectItem value={ROLE.VIEWER}>viewer</SelectItem>
                  </SelectContent>
                </Select>
                <p className="mt-1 text-xs text-stone-500">You assign this default; explicit project members keep their own role.</p>
              </div>
            ) : null}
          </>
        ) : null}
        <Button type="submit" disabled={mutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 font-medium text-white dark:text-stone-900 disabled:opacity-50">
          {mutation.isPending ? "Creating…" : "Create project"}
        </Button>
      </form>
    </RequireAuth>
  );
}
