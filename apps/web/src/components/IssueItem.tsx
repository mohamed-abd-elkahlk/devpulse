import Link from "next/link";
import type { Issue } from "../lib/api.js";
import { Avatar } from "./Avatar.js";
import { formatDate } from "../lib/format.js";

const PRIORITY_CLASSES: Record<Issue["priority"], string> = {
  none: "",
  low: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
  medium: "bg-amber-100 text-amber-800 dark:text-amber-200",
  high: "bg-orange-100 text-orange-800 dark:text-orange-200",
  urgent: "bg-red-100 text-red-800 dark:text-red-200",
};

const STATUS_CLASSES: Record<Issue["status"], string> = {
  open: "bg-emerald-100 text-emerald-800 dark:text-emerald-200",
  in_progress: "bg-amber-100 text-amber-800",
  done: "bg-stone-200 text-stone-700",
};

/**
 * Titles/descriptions are rendered as React text children only — never
 * dangerouslySetInnerHTML — so GitHub-mirrored or user-authored markup is
 * inert by construction (pinned by components.test.tsx).
 */
export function IssueItem({
  issue,
  assigneeLabel,
}: {
  issue: Issue;
  assigneeLabel?: string | null;
}) {
  return (
    <li className="flex items-center gap-3 rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-4 py-3 shadow-sm">
      <Link href={`/issues/${issue.id}`} className="min-w-0 flex-1 hover:underline">
        <span className="mr-2 text-stone-400">#{issue.number}</span>
        <span className="font-medium">{issue.title}</span>
      </Link>
      {issue.externalUrl?.startsWith("https://") ? (
        <a
          href={issue.externalUrl}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 text-xs text-stone-500 underline"
        >
          GitHub #{issue.externalNumber ?? ""}
        </a>
      ) : null}
      {issue.priority !== "none" ? (
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${PRIORITY_CLASSES[issue.priority]}`}
        >
          {issue.priority}
        </span>
      ) : null}
      {(issue.labels ?? []).map((label) => (
        <span
          key={label.id}
          className="shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium"
          style={{ borderColor: label.color, backgroundColor: `${label.color}26` }}
        >
          {label.name}
        </span>
      ))}
      {issue.dueDate && issue.status !== "done" ? (
        <span
          className={`shrink-0 text-xs ${new Date(issue.dueDate) < new Date() ? "font-semibold text-red-600 dark:text-red-400" : "text-stone-500"}`}
        >
          Due {formatDate(issue.dueDate)}
        </span>
      ) : null}
      {assigneeLabel ? <Avatar label={assigneeLabel} size="sm" /> : null}
      <span
        className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASSES[issue.status]}`}
      >
        {issue.status}
      </span>
    </li>
  );
}
