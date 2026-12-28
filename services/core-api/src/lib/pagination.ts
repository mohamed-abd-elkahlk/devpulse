import { validationError } from "./errors.js";

export interface Cursor {
  createdAt: string;
  id: string;
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeCursor(raw: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw validationError("Invalid cursor");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as Cursor).createdAt !== "string" ||
    typeof (parsed as Cursor).id !== "string"
  ) {
    throw validationError("Invalid cursor");
  }
  return parsed as Cursor;
}

export function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return 25;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw validationError("limit must be between 1 and 100");
  }
  return limit;
}

/** Keyset condition for `(created_at, id)` ordering, DESC or ASC. */
export function cursorWhere(
  cursor: Cursor | undefined,
  dir: "asc" | "desc",
): Record<string, unknown> | undefined {
  if (!cursor) return undefined;
  const createdAt = new Date(cursor.createdAt);
  const op = dir === "desc" ? "lt" : "gt";
  return {
    OR: [
      { createdAt: { [op]: createdAt } },
      { createdAt, id: { [op]: cursor.id } },
    ],
  };
}
