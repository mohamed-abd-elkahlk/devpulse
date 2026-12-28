"use client";

import type { CustomFieldItem } from "../lib/api.js";

export type CustomValue = string | number | boolean | string[] | null;

/** Readable one-line rendering of a stored custom value (rail display). */
export function formatCustomValue(field: CustomFieldItem, value: unknown, userLabel?: (id: string) => string): string {
  if (value === undefined || value === null || value === "") return "—";
  if (Array.isArray(value)) return value.map((v) => String(v)).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (field.type === "user" && typeof value === "string") return userLabel?.(value) ?? value.slice(0, 8);
  if (field.type === "date" && typeof value === "string") return new Date(value).toLocaleDateString();
  return String(value);
}

/**
 * Typed input for one custom field (Step 7d). Values are plain JSON in
 * `Issue.customValues` keyed by field id; the server re-validates every
 * kind (options membership, member-only user fields, required rules).
 */
export function CustomFieldInput({
  field,
  value,
  onChange,
  disabled,
  memberOptions,
}: {
  field: CustomFieldItem;
  value: CustomValue | undefined;
  onChange: (value: CustomValue) => void;
  disabled?: boolean;
  memberOptions?: Array<{ userId: string; label: string }>;
}) {
  const inputClass =
    "w-full rounded-md border border-stone-300 px-3 py-2 dark:border-stone-700 dark:bg-stone-900";
  const id = `cf-${field.id}`;
  const label = (
    <span className="mb-1 block text-sm font-medium">
      {field.name}
      {field.required ? <span className="text-red-600"> *</span> : null}
    </span>
  );

  switch (field.type) {
    case "number":
      return (
        <div>
          <label htmlFor={id}>{label}</label>
          <input
            id={id}
            type="number"
            disabled={disabled}
            value={typeof value === "number" ? String(value) : ""}
            onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
            className={inputClass}
          />
        </div>
      );
    case "date":
      return (
        <div>
          <label htmlFor={id}>{label}</label>
          <input
            id={id}
            type="date"
            disabled={disabled}
            value={typeof value === "string" ? value.slice(0, 10) : ""}
            onChange={(e) => onChange(e.target.value === "" ? null : new Date(e.target.value).toISOString())}
            className={inputClass}
          />
        </div>
      );
    case "checkbox":
      return (
        <div className="flex items-center gap-2">
          <input
            id={id}
            type="checkbox"
            disabled={disabled}
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
          />
          <label htmlFor={id} className="text-sm font-medium">
            {field.name}
            {field.required ? <span className="text-red-600"> *</span> : null}
          </label>
        </div>
      );
    case "select":
      return (
        <div>
          <label htmlFor={id}>{label}</label>
          <select
            id={id}
            disabled={disabled}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
            className={inputClass}
          >
            <option value="">—</option>
            {field.options.map((opt) => (
              <option key={opt} value={opt}>{opt}</option>
            ))}
          </select>
        </div>
      );
    case "multi_select": {
      const selected = Array.isArray(value) ? value : [];
      return (
        <fieldset disabled={disabled}>
          <legend className="mb-1 text-sm font-medium">
            {field.name}
            {field.required ? <span className="text-red-600"> *</span> : null}
          </legend>
          <div className="flex flex-wrap gap-2">
            {field.options.map((opt) => (
              <label key={opt} className="flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs">
                <input
                  type="checkbox"
                  checked={selected.includes(opt)}
                  onChange={(e) =>
                    onChange(
                      e.target.checked
                        ? [...selected, opt]
                        : selected.filter((v) => v !== opt),
                    )
                  }
                />
                {opt}
              </label>
            ))}
          </div>
        </fieldset>
      );
    }
    case "user":
      return (
        <div>
          <label htmlFor={id}>{label}</label>
          <select
            id={id}
            disabled={disabled}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
            className={inputClass}
          >
            <option value="">—</option>
            {(memberOptions ?? []).map((m) => (
              <option key={m.userId} value={m.userId}>{m.label}</option>
            ))}
          </select>
        </div>
      );
    case "url":
      return (
        <div>
          <label htmlFor={id}>{label}</label>
          <input
            id={id}
            type="url"
            disabled={disabled}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
            className={inputClass}
          />
        </div>
      );
    default:
      return (
        <div>
          <label htmlFor={id}>{label}</label>
          <input
            id={id}
            disabled={disabled}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
            className={inputClass}
          />
        </div>
      );
  }
}
