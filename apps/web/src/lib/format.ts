import { format } from "date-fns";
import { arEG, enUS, type Locale as DateFnsLocale } from "date-fns/locale";

/** Relative timestamps via Intl (en/ar), Step 7m. */
export function formatRelativeTime(iso: string, locale: "en" | "ar" = "en"): string {
  const then = new Date(iso).getTime();
  const diffSeconds = Math.round((then - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale === "ar" ? "ar-EG" : "en", { numeric: "auto" });
  const abs = Math.abs(diffSeconds);
  if (abs < 60) return rtf.format(Math.trunc(diffSeconds), "second");
  if (abs < 3600) return rtf.format(Math.trunc(diffSeconds / 60), "minute");
  if (abs < 86400) return rtf.format(Math.trunc(diffSeconds / 3600), "hour");
  if (abs < 2592000) return rtf.format(Math.trunc(diffSeconds / 86400), "day");
  return formatDate(iso, locale);
}

/** App locale (persisted `dp-locale`) as a date-fns locale; en until hydration. */
export function dateLocale(explicit?: "en" | "ar"): DateFnsLocale {
  if (explicit) return explicit === "ar" ? arEG : enUS;
  try {
    return localStorage.getItem("dp-locale") === "ar" ? arEG : enUS;
  } catch {
    return enUS;
  }
}

/**
 * Parse an ISO string (or Date) for formatting. Date-only strings
 * (`YYYY-MM-DD`, e.g. due dates) are parsed as LOCAL midnight — `new Date()`
 * would read them as UTC and shift the day in negative-offset timezones.
 */
function parseDate(value: string | Date): Date {
  if (value instanceof Date) return value;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(value);
}

/** Localized calendar date, e.g. "Jan 5, 2026" / Arabic equivalent. */
export function formatDate(value: string | Date, locale?: "en" | "ar"): string {
  return format(parseDate(value), "PP", { locale: dateLocale(locale) });
}

/** Localized date + time. */
export function formatDateTime(value: string | Date, locale?: "en" | "ar"): string {
  return format(parseDate(value), "PPp", { locale: dateLocale(locale) });
}
