import Link from "next/link";
import type { Project } from "../lib/api.js";
import { EmptyState, ErrorState, LoadingState } from "./states.js";

export function ProjectListView({
  projects,
  isLoading,
  error,
}: {
  projects: Project[];
  isLoading: boolean;
  error: Error | null;
}) {
  if (isLoading) return <LoadingState label="Loading projects…" />;
  if (error) return <ErrorState message={error.message} />;
  if (projects.length === 0) {
    return <EmptyState message="No projects yet. Create your first project to get started." />;
  }
  return (
    <ul className="space-y-2">
      {projects.map((project) => (
        <li key={project.id}>
          <Link
            href={`/projects/${project.id}`}
            className="block rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-4 py-3 font-medium shadow-sm transition hover:border-stone-400"
          >
            {project.name}
            {project.githubRepoFullName ? (
              <span className="ml-2 text-xs font-normal text-stone-500">
                {project.githubRepoFullName}
              </span>
            ) : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}
