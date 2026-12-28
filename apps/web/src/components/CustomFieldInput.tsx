"use client";

import type { CustomFieldItem } from "../lib/api.js";
import { formatDate } from "../lib/format.js";
import { Checkbox } from "./ui/checkbox.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.js";

export type CustomValue = string | number | boolean | string[] | null;

/** Readable one-line rendering of a stored custom value (rail display). */
export function formatCustomValue(field: CustomFieldItem, value: unknown, userLabel?: (id: string) => string): string {
  if (value === undefined || value === null || value === "") return "—";
  if (Array.isArray(value)) return value.map((v) => String(v)).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (field.type === "user" && typeof value === "string") return userLabel?.(value) ?? value.slice(0, 8);
  if (field.type === "date" && typeof value === "string") return formatDate(value);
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
          <Label htmlFor={id}>{label}</Label>
          <Input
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
          <Label htmlFor={id}>{label}</Label>
          <Input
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
          <Checkbox
            id={id}
            
            disabled={disabled}
            checked={value === true}
            onCheckedChange={(checked) => onChange(checked === true)}
          />
          <Label htmlFor={id} className="text-sm font-medium">
            {field.name}
            {field.required ? <span className="text-red-600"> *</span> : null}
          </Label>
        </div>
      );
    case "select":
      return (
        <div>
          <Label htmlFor={id}>{label}</Label>
          <Select value={(typeof value === "string" ? value : "") || "__none__"} onValueChange={(v) => onChange((v === "__none__" ? "" : v) === "" ? null : (v === "__none__" ? "" : v))} disabled={disabled}>
            <SelectTrigger id={id} className={inputClass}>
              <SelectValue placeholder="—" />
            </SelectTrigger>
            <SelectContent>
              {/* items */}<SelectItem value="__none__">—</SelectItem>
            {field.options.map((opt) => (
              <SelectItem key={opt} value={opt}>{opt}</SelectItem>
            ))}
            </SelectContent>
          </Select>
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
              <Label key={opt} className="flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs">
                <Checkbox
                  
                  checked={selected.includes(opt)}
                  onCheckedChange={(checked) =>
                    onChange(
                      checked === true
                        ? [...selected, opt]
                        : selected.filter((v) => v !== opt),
                    )
                  }
                />
                {opt}
              </Label>
            ))}
          </div>
        </fieldset>
      );
    }
    case "user":
      return (
        <div>
          <Label htmlFor={id}>{label}</Label>
          <Select value={(typeof value === "string" ? value : "") || "__none__"} onValueChange={(v) => onChange((v === "__none__" ? "" : v) === "" ? null : (v === "__none__" ? "" : v))} disabled={disabled}>
            <SelectTrigger id={id} className={inputClass}>
              <SelectValue placeholder="—" />
            </SelectTrigger>
            <SelectContent>
              {/* items */}<SelectItem value="__none__">—</SelectItem>
            {(memberOptions ?? []).map((m) => (
              <SelectItem key={m.userId} value={m.userId}>{m.label}</SelectItem>
            ))}
            </SelectContent>
          </Select>
        </div>
      );
    case "url":
      return (
        <div>
          <Label htmlFor={id}>{label}</Label>
          <Input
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
          <Label htmlFor={id}>{label}</Label>
          <Input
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
