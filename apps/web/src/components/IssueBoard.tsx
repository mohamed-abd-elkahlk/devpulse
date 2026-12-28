"use client";

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { Issue, IssueStatus } from "../lib/api.js";
import { formatDate } from "../lib/format.js";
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

function IssueCard({
  issue,
  canMove,
  assigneeLabel,
  overlay = false,
}: {
  issue: Issue;
  canMove: boolean;
  assigneeLabel: string | null;
  overlay?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: issue.id,
    disabled: !canMove || overlay,
    data: { status: issue.status },
  });

  return (
    <li
      ref={setNodeRef}
      {...(overlay ? {} : listeners)}
      {...(overlay ? {} : attributes)}
      style={
        transform && !overlay
          ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
          : undefined
      }
      className={`rounded-md border border-stone-200 bg-white p-2 text-sm shadow-sm dark:border-stone-700 dark:bg-stone-800 ${
        canMove && !overlay ? "cursor-grab active:cursor-grabbing touch-none" : ""
      } ${isDragging ? "opacity-40" : ""}`}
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
            Due {formatDate(issue.dueDate)}
          </span>
        ) : null}
        {assigneeLabel ? <Avatar label={assigneeLabel} size="sm" /> : null}
      </div>
    </li>
  );
}

function BoardColumnSection({
  column,
  canMove,
  isActiveColumn,
  children,
}: {
  column: BoardColumn;
  canMove: boolean;
  isActiveColumn: boolean;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column.status, disabled: !canMove });
  return (
    <section
      ref={setNodeRef}
      aria-label={COLUMN_TITLES[column.status]}
      className={`min-h-24 rounded-lg border bg-stone-50 p-2 dark:bg-stone-900 ${
        isOver || isActiveColumn
          ? "border-stone-500 dark:border-stone-400"
          : "border-stone-200 dark:border-stone-800"
      }`}
    >
      <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-stone-500">
        {COLUMN_TITLES[column.status]} ({column.issues.length})
      </h3>
      {children}
      {column.issues.length === 0 ? (
        <p className="px-1 pb-1 text-sm text-stone-400">No issues</p>
      ) : null}
    </section>
  );
}

/**
 * Kanban board (Step 7a): columns are fixed issue statuses; drag a card to
 * another column to PATCH its status (parent owns the mutation + invalidation).
 * @dnd-kit PointerSensor (touch-friendly, 4px activation so link clicks still
 * work) + KeyboardSensor (focus a card, Space/Enter to lift, arrows to move)
 * — drag is a progressive enhancement, never the only path: the issue page
 * status control remains the fallback.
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
  const [activeIssueId, setActiveIssueId] = useState<string | null>(null);
  const [overStatus, setOverStatus] = useState<IssueStatus | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor),
  );

  const activeIssue = activeIssueId
    ? (columns.flatMap((c) => c.issues).find((i) => i.id === activeIssueId) ?? null)
    : null;

  const onDragStart = (event: DragStartEvent) => {
    setActiveIssueId(String(event.active.id));
  };

  const onDragEnd = (event: DragEndEvent) => {
    setActiveIssueId(null);
    setOverStatus(null);
    const over = event.over;
    if (!over) return;
    const target = over.id as IssueStatus;
    const issueId = String(event.active.id);
    const current = columns.find((c) => c.issues.some((i) => i.id === issueId))?.status;
    if (current && target !== current) onMove(issueId, target);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={onDragStart}
      onDragOver={(event) => setOverStatus(event.over ? (event.over.id as IssueStatus) : null)}
      onDragCancel={() => {
        setActiveIssueId(null);
        setOverStatus(null);
      }}
      onDragEnd={onDragEnd}
    >
      <div className="grid gap-3 md:grid-cols-3" data-testid="issue-board">
        {columns.map((column) => (
          <BoardColumnSection
            key={column.status}
            column={column}
            canMove={canMove}
            isActiveColumn={overStatus === column.status}
          >
            <ul className="space-y-2">
              {column.issues.map((issue) => (
                <IssueCard
                  key={issue.id}
                  issue={issue}
                  canMove={canMove}
                  assigneeLabel={assigneeLabelFor?.(issue) ?? null}
                />
              ))}
            </ul>
          </BoardColumnSection>
        ))}
      </div>
      <DragOverlay>
        {activeIssue ? (
          <ul className="list-none">
            <IssueCard
              issue={activeIssue}
              canMove={false}
              overlay
              assigneeLabel={assigneeLabelFor?.(activeIssue) ?? null}
            />
          </ul>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
