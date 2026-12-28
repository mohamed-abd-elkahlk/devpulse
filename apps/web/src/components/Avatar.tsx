import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.js";

const PALETTE = [
  "bg-rose-200 text-rose-900",
  "bg-amber-200 text-amber-900",
  "bg-emerald-200 text-emerald-900",
  "bg-sky-200 text-sky-900",
  "bg-violet-200 text-violet-900",
  "bg-teal-200 text-teal-900",
];

export function avatarInitials(label: string): string {
  const namePart = label.includes("(") ? label.split("(")[0] ?? label : label;
  const words = namePart.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
  const emailLocal = namePart.split("@")[0] ?? namePart;
  const cleaned = emailLocal.replace(/[^A-Za-z]/g, "");
  return (cleaned.slice(0, 2) || "?").toUpperCase();
}

export function avatarColorClass(label: string): string {
  let sum = 0;
  for (const ch of label) sum += ch.charCodeAt(0);
  return PALETTE[sum % PALETTE.length]!;
}

/** Initials avatar; decorative (aria-hidden) next to a real text label.
 *  `online` adds a presence dot (green online / gray offline) bottom-right. */
export function Avatar({
  label,
  size = "md",
  online,
  src,
}: {
  label: string;
  size?: "sm" | "md";
  online?: boolean;
  /** Profile picture URL (Step 7m); falls back to initials when absent/broken. */
  src?: string | null;
}) {
  const dimension = size === "sm" ? "h-6 w-6 text-[10px]" : "h-8 w-8 text-xs";
  return (
    <span className="relative inline-flex shrink-0" data-online={online}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            aria-hidden="true"
            className={`relative inline-flex items-center justify-center overflow-hidden rounded-full font-semibold ${dimension} ${avatarColorClass(label)}`}
          >
            {src ? (
              // Authenticated avatar endpoint: plain img (no next/image optimization
              // for private API-hosted images).
              // eslint-disable-next-line @next/next/no-img-element
              <img src={src} alt="" className="absolute inset-0 h-full w-full object-cover" />
            ) : (
              avatarInitials(label)
            )}
          </span>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      {online !== undefined ? (
        <span
          aria-hidden="true"
          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white dark:border-stone-900 ${
            online ? "bg-emerald-500" : "bg-stone-400"
          }`}
        />
      ) : null}
    </span>
  );
}
