"use client";

import Link from "next/link";
import { useState, type DragEvent } from "react";
import type { Issue, IssueStatus } from "../lib/api.js";
import { Avatar } from "./Avatar.js";

export interface BoardColumn {
  status: IssueStatus;
  issues: Issue[];
}

const COLUMN_TITLES: Record<IssueStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  done: "Done",
};

/**
 * Kanban board (Step 7a): columns are fixed issue statuses; drag a card to
 * another column to PATCH its status (parent owns the mutation + invalidation).
 * Keyboard users get the same move from the issue page status control —
 * drag is a progressive enhancement, never the only path.
 */
export function IssueBoard({
  columns,
  canMove,
  onMove,
  assigneeLabelFor,
}: {
  columns: BoardColumn[];
  canMove: boolean;
  onMove: (issueId: string, status: IssueStatus) => void;
  assigneeLabelFor?: (issue: Issue) => string | null;
}) {
  const [dragOverStatus, setDragOverStatus] = useState<IssueStatus | null>(null);

  const onDrop = (event: DragEvent, status: IssueStatus) => {
    event.preventDefault();
    setDragOverStatus(null);
    const issueId = event.dataTransfer.getData("text/plain");
    if (issueId) onMove(issueId, status);
  };

  return (
    <div className="grid gap-3 md:grid-cols-3" data-testid="issue-board">
      {columns.map((column) => (
        <section
          key={column.status}
          aria-label={COLUMN_TITLES[column.status]}
          onDragOver={(event) => {
            if (!canMove) return;
            event.preventDefault();
            setDragOverStatus(column.status);
          }}
          onDragLeave={() => setDragOverStatus(null)}
          onDrop={(event) => canMove && onDrop(event, column.status)}
          className={`min-h-24 rounded-lg border bg-stone-50 p-2 dark:bg-stone-900 ${
            dragOverStatus === column.status
              ? "border-stone-500 dark:border-stone-400"
              : "border-stone-200 dark:border-stone-800"
          }`}
        >
          <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-stone-500">
            {COLUMN_TITLES[column.status]} ({column.issues.length})
          </h3>
          <ul className="space-y-2">
            {column.issues.map((issue) => {
              const assigneeLabel = assigneeLabelFor?.(issue) ?? null;
              return (
                <li
                  key={issue.id}
                  draggable={canMove}
                  onDragStart={(event) => {
                    event.dataTransfer.setData("text/plain", issue.id);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  className={`rounded-md border border-stone-200 bg-white p-2 text-sm shadow-sm dark:border-stone-700 dark:bg-stone-800 ${
                    canMove ? "cursor-grab active:cursor-grabbing" : ""
                  }`}
                >
                  <Link href={`/issues/${issue.id}`} className="font-medium hover:underline">
                    <span className="text-stone-400">#{issue.number}</span> {issue.title}
                  </Link>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {issue.priority !== "none" ? (
                      <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium dark:bg-stone-700">
                        {issue.priority}
                      </span>
                    ) : null}
                    {(issue.labels ?? []).map((label) => (
                      <span
                        key={label.id}
                        className="rounded-full border px-2 py-0.5 text-xs font-medium"
                        style={{ borderColor: label.color, backgroundColor: `${label.color}26` }}
                      >
                        {label.name}
                      </span>
                    ))}
                    {issue.dueDate && issue.status !== "done" ? (
                      <span
                        className={`text-xs ${
                          new Date(issue.dueDate) < new Date()
                            ? "font-semibold text-red-600 dark:text-red-400"
                            : "text-stone-500"
                        }`}
                      >
                        Due {new Date(issue.dueDate).toLocaleDateString()}
                      </span>
                    ) : null}
                    {assigneeLabel ? <Avatar label={assigneeLabel} size="sm" /> : null}
                  </div>
                </li>
              );
            })}
          </ul>
          {column.issues.length === 0 ? (
            <p className="px-1 pb-1 text-xs text-stone-400">No issues</p>
          ) : null}
        </section>
      ))}
    </div>
  );
}
