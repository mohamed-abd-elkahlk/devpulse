import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CustomFieldInput, formatCustomValue } from "../src/components/CustomFieldInput.js";
import type { CustomFieldItem } from "../src/lib/api.js";

const field = (over: Partial<CustomFieldItem>): CustomFieldItem => ({
  id: "f1",
  projectId: "p1",
  issueTypeId: null,
  name: "Severity",
  type: "select",
  options: ["S1", "S2"],
  required: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...over,
});

describe("CustomFieldInput (Step 7d)", () => {
  it("select renders options + required marker and reports changes", () => {
    const onChange = vi.fn();
    render(<CustomFieldInput field={field({})} value={null} onChange={onChange} />);
    expect(screen.getByText(/Severity/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Severity/), { target: { value: "S2" } });
    expect(onChange).toHaveBeenCalledWith("S2");
  });

  it("number input reports numbers and null when cleared", () => {
    const onChange = vi.fn();
    render(<CustomFieldInput field={field({ name: "Score", type: "number", options: [], required: false })} value={3} onChange={onChange} />);
    const input = screen.getByLabelText(/Score/);
    fireEvent.change(input, { target: { value: "7" } });
    expect(onChange).toHaveBeenCalledWith(7);
    fireEvent.change(input, { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("formatCustomValue renders arrays, booleans, users, dashes", () => {
    expect(formatCustomValue(field({}), ["a", "b"])).toBe("a, b");
    expect(formatCustomValue(field({ type: "checkbox", options: [] }), true)).toBe("Yes");
    expect(formatCustomValue(field({ type: "checkbox", options: [] }), false)).toBe("No");
    expect(formatCustomValue(field({ type: "user", options: [] }), "u1", (id) => `User ${id}`)).toBe("User u1");
    expect(formatCustomValue(field({}), null)).toBe("—");
  });
});
