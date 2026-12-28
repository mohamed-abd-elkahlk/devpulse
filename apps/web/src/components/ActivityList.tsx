import type { ActivityItem } from "../lib/api.js";
import { formatDateTime, formatRelativeTime } from "../lib/format.js";
import { useI18n } from "../lib/i18n.js";
import { Avatar } from "./Avatar.js";
import { EmptyState } from "./states.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.js";

function describeActivity(a: ActivityItem): string {
  const issue =
    typeof a.metadata.issueNumber === "number" ? ` #${a.metadata.issueNumber}` : "";
  const fields = Array.isArray(a.metadata.changedFields)
    ? (a.metadata.changedFields as string[]).join(", ")
    : "";
  switch (a.type) {
    case "project.created":
      return "created this project";
    case "project.updated":
      return fields ? `updated project settings (${fields})` : "updated project settings";
    case "member.added":
      return "added a team member";
    case "member.removed":
      return "removed a team member";
    case "invitation.created":
      return "sent an invitation";
    case "invitation.revoked":
      return "revoked an invitation";
    case "issue.created":
      return `created issue${issue}`;
    case "issue.updated":
      return `updated issue${issue}`;
    case "issue.deleted":
      return `deleted issue${issue}`;
    case "comment.created":
      return `commented on issue${issue}`;
    case "comment.deleted":
      return `deleted a comment on issue${issue}`;
    case "attachment.added":
      return `attached a file to issue${issue}`;
    case "attachment.removed":
      return `removed an attachment from issue${issue}`;
    default:
      return a.type;
  }
}

/** Presentational activity/audit list. All values render as text (React
 *  escaping) — metadata is ids/enums/counts only, never raw user content. */
export function ActivityList({ items }: { items: ActivityItem[] }) {
  const { locale } = useI18n();
  if (items.length === 0) return <EmptyState message="No activity yet." />;
  return (
    <ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 shadow-sm">
      {items.map((a) => {
        const actorLabel = a.actor ? a.actor.name : "System (GitHub sync)";
        return (
          <li key={a.id} className="flex items-center gap-3 px-4 py-3">
            <Avatar label={actorLabel} size="sm" />
            <span className="flex-1 text-sm">
              <span className="font-medium">{actorLabel}</span>{" "}
              <span className="text-stone-600 dark:text-stone-300">{describeActivity(a)}</span>
            </span>
            <Tooltip>
              <TooltipTrigger asChild>
                <time className="text-xs text-stone-500" dateTime={a.createdAt}>
                  {formatRelativeTime(a.createdAt, locale)}
                </time>
              </TooltipTrigger>
              <TooltipContent>{formatDateTime(a.createdAt)}</TooltipContent>
            </Tooltip>
          </li>
        );
      })}
    </ul>
  );
}
