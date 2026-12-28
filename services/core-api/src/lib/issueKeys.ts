/** Project issue keys (`ABC-123`, Step 7m): prefix derived from the
 *  project name unless explicitly set; numeric per-project number stays
 *  the canonical id, the key is a human-readable reference. */

export function defaultKeyPrefix(name: string): string {
  const initials = name
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 4);
  return initials || "PRJ";
}

export function issueKeyFor(prefix: string | null | undefined, number: number): string | null {
  const p = (prefix ?? "").trim().toUpperCase();
  return p ? `${p}-${number}` : null;
}
