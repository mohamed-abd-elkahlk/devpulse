import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IssueBoard } from "../src/components/IssueBoard.js";
import type { Issue } from "../src/lib/api.js";

const issue = (over: Partial<Issue>): Issue => ({
  id: "i1",
  projectId: "p1",
  number: 7,
  key: "PRJ-7",
  componentId: null,
  versionId: null,
  affectedVersionIds: [],
  voteCount: 0,
  votedByMe: false,
  title: "Fix the thing",
  description: "",
  status: "open",
  priority: "high",
  dueDate: null,
  estimate: null,
  issueTypeId: null,
  customValues: {},
  cycleId: null,
  milestoneId: null,
  parentId: null,
  reviewers: [],
  labels: [{ id: "l1", name: "bug", color: "#dc2626" }],
  assigneeId: null,
  reporterId: null,
  externalSource: null,
  externalId: null,
  externalNumber: null,
  externalUrl: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...over,
});

describe("IssueBoard (Step 7a)", () => {
  it("renders one column per status with counts and cards", () => {
    render(
      <IssueBoard
        columns={[
          { status: "open", issues: [issue({})] },
          { status: "in_progress", issues: [] },
          { status: "done", issues: [issue({ id: "i2", number: 8, title: "Shipped", status: "done", priority: "none", labels: [] })] },
        ]}
        canMove={true}
        onMove={vi.fn()}
      />,
    );
    expect(screen.getByText(/Open \(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/In progress \(0\)/)).toBeInTheDocument();
    expect(screen.getByText(/Done \(1\)/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Fix the thing/ })).toHaveAttribute("href", "/issues/i1");
    expect(screen.getByText("high")).toBeInTheDocument();
    expect(screen.getByText("bug")).toBeInTheDocument();
  });

  it("dropping a card on a column calls onMove with that status", () => {
    const onMove = vi.fn();
    render(
      <IssueBoard
        columns={[
          { status: "open", issues: [issue({})] },
          { status: "in_progress", issues: [] },
          { status: "done", issues: [] },
        ]}
        canMove={true}
        onMove={onMove}
      />,
    );
    const dataTransfer = { getData: vi.fn(() => "i1"), setData: vi.fn() };
    fireEvent.dragOver(screen.getByText(/In progress/), { dataTransfer });
    fireEvent.drop(screen.getByText(/In progress/), { dataTransfer });
    expect(onMove).toHaveBeenCalledWith("i1", "in_progress");
  });

  it("does not move cards when canMove is false (viewer role)", () => {
    const onMove = vi.fn();
    render(
      <IssueBoard
        columns={[
          { status: "open", issues: [issue({})] },
          { status: "in_progress", issues: [] },
          { status: "done", issues: [] },
        ]}
        canMove={false}
        onMove={onMove}
      />,
    );
    const dataTransfer = { getData: vi.fn(() => "i1"), setData: vi.fn() };
    fireEvent.drop(screen.getByText(/In progress/), { dataTransfer });
    expect(onMove).not.toHaveBeenCalled();
  });
});
