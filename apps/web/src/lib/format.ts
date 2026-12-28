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
  return new Date(iso).toLocaleDateString(locale === "ar" ? "ar-EG" : "en-US");
}
