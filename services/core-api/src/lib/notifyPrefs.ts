import type { NotificationPrefs } from "@devpulse/shared-types";
import { zonedMinutesOfDay } from "./timezone.js";

/**
 * Notification preference checks (Step 7l), shared by the inbox writer
 * (storage/notifications) and the email job producers (lib/jobs):
 * per-type toggles gate BOTH channels; quiet hours gate email only
 * (inbox rows are still recorded so nothing is lost, just not emailed
 * during the window).
 */

export type { NotificationPrefs };

export function parsePrefs(raw: unknown): NotificationPrefs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as NotificationPrefs;
}

/** Whether this notification type is enabled for the user (default on). */
export function prefsAllow(prefs: NotificationPrefs, type: string): boolean {
  switch (type) {
    case "assigned":
      return prefs.assigned !== false;
    case "commented":
      return prefs.commented !== false;
    case "mentioned":
      return prefs.mentioned !== false;
    case "status_changed":
      return prefs.status_changed !== false;
    case "updated":
      return prefs.updated !== false;
    default:
      return true;
  }
}

function parseHm(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** True when `now` falls in [quietStart, quietEnd) local time (wraps midnight). */
export function inQuietHours(prefs: NotificationPrefs, timezone: string, now: Date = new Date()): boolean {
  const start = parseHm(prefs.quietStart);
  const end = parseHm(prefs.quietEnd);
  if (start === null || end === null || start === end) return false;
  const current = zonedMinutesOfDay(now, timezone);
  return start < end ? current >= start && current < end : current >= start || current < end;
}
