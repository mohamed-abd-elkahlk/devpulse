import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ActivityList } from "../src/components/ActivityList.js";
import { TooltipProvider } from "../src/components/ui/tooltip.js";
import type { ActivityItem } from "../src/lib/api.js";

const base: ActivityItem = {
  id: "a1",
  type: "issue.created",
  actorId: "u1",
  subjectType: "issue",
  subjectId: "i1",
  metadata: { issueNumber: 3 },
  createdAt: new Date().toISOString(),
  actor: { id: "u1", email: "owner@example.com", name: "Owner" },
};

function renderList(items: ActivityItem[]) {
  return render(
    <TooltipProvider delayDuration={0}>
      <ActivityList items={items} />
    </TooltipProvider>,
  );
}

describe("ActivityList", () => {
  it("renders the actor and a human-readable description with the issue number", () => {
    renderList([base]);
    expect(screen.getByText("Owner")).toBeInTheDocument();
    expect(screen.getByText(/created issue #3/)).toBeInTheDocument();
  });

  it("renders system (GitHub sync) activity with a null actor", () => {
    renderList([{ ...base, id: "a2", type: "issue.updated", actorId: null, actor: null }]);
    expect(screen.getByText(/System \(GitHub sync\)/)).toBeInTheDocument();
    expect(screen.getByText(/updated issue #3/)).toBeInTheDocument();
  });

  it("renders an empty state when there is no activity", () => {
    render(<ActivityList items={[]} />);
    expect(screen.getByText(/No activity yet/)).toBeInTheDocument();
  });
});
