import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { JobsTableView } from "../src/components/JobsTable.js";
import { TooltipProvider } from "../src/components/ui/tooltip.js";

function renderView(ui: React.ReactElement) {
  return render(<TooltipProvider delayDuration={0}>{ui}</TooltipProvider>);
}
import type { JobView } from "../src/lib/admin-api.js";

function job(overrides: Partial<JobView> = {}): JobView {
  return {
    id: "job-1",
    type: "notify_user",
    payload: { to: "mate@example.com", kind: "assigned" },
    status: "queued",
    attempts: 0,
    max_attempts: 5,
    run_at: new Date().toISOString(),
    locked_at: null,
    locked_by: null,
    last_error: null,
    dedupe_key: null,
    completed_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

const noop = () => {};
const base = {
  onRetry: noop,
  expandedIds: new Set<string>(),
  onTogglePayload: noop,
};

describe("JobsTableView", () => {
  it("shows loading, error and empty states", () => {
    const { container, rerender } = renderView(<JobsTableView {...base} jobs={[]} isLoading={true} error={null} />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    rerender(<TooltipProvider delayDuration={0}><JobsTableView {...base} jobs={[]} isLoading={false} error={new Error("upstream down")} /></TooltipProvider>);
    expect(screen.getByRole("alert")).toHaveTextContent("upstream down");
    rerender(<TooltipProvider delayDuration={0}><JobsTableView {...base} jobs={[]} isLoading={false} error={null} /></TooltipProvider>);
    expect(screen.getByText(/No jobs match/)).toBeInTheDocument();
  });

  it("offers Retry only for dead jobs and reports the click", () => {
    const onRetry = vi.fn();
    renderView(<JobsTableView
        {...base}
        onRetry={onRetry}
        jobs={[job(), job({ id: "job-2", status: "dead", attempts: 5, last_error: "smtp boom" })]}
        isLoading={false}
        error={null}
      />,
    );
    const buttons = screen.getAllByRole("button", { name: "Retry" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(onRetry).toHaveBeenCalledWith("job-2");
    expect(screen.getByText("smtp boom")).toBeInTheDocument();
  });

  it("expands the payload on demand", () => {
    renderView(<JobsTableView
        {...base}
        expandedIds={new Set(["job-1"])}
        jobs={[job()]}
        isLoading={false}
        error={null}
      />,
    );
    expect(screen.getByText(/mate@example\.com/)).toBeInTheDocument();
  });
});
