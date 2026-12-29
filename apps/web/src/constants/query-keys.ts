/**
 * Frozen TanStack Query keys (Phase 2, consumed by Phase 4 WS invalidation).
 * Changing a shape here is a contract change: useProjectEvents invalidates
 * these exact keys when live events arrive.
 */
export const queryKeys = {
  projects: () => ["projects"] as const,
  project: (id: string) => ["project", id] as const,
  issues: (projectId: string, filters: Record<string, string>) =>
    ["issues", projectId, filters] as const,
  issue: (id: string) => ["issue", id] as const,
  comments: (issueId: string) => ["comments", issueId] as const,
  members: (projectId: string) => ["members", projectId] as const,
} as const;
