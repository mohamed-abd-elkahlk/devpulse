import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// dnd-kit's PointerSensor refuses to activate when window.PointerEvent is
// absent (jsdom) — polyfill from MouseEvent.
if (typeof globalThis.PointerEvent === "undefined") {
  globalThis.PointerEvent = class PointerEvent extends MouseEvent {
    pointerId: number;
    pointerType: string;
    isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "mouse";
      this.isPrimary = init.isPrimary ?? false;
    }
  } as typeof PointerEvent;
}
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

  // dnd-kit measures droppable rects at mount (all zero in jsdom) and caches
  // them, so install a prototype-level rect mock BEFORE render: sections by
  // aria-label (open x=0-180, in-progress x=200-380, done x=400-580), cards
  // at x=10-160.
  function installRectMocks() {
    const rect = (x: number, w: number): DOMRect =>
      ({ x, y: 0, width: w, height: 100, top: 0, left: x, right: x + w, bottom: 100, toJSON: () => ({}) }) as DOMRect;
    const orig = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.tagName === "SECTION") {
        const titles = ["Open", "In progress", "Done"];
        const i = titles.indexOf(this.getAttribute("aria-label") ?? "");
        if (i >= 0) return rect(i * 200, 180);
      }
      if (this.tagName === "LI") return rect(10, 150);
      return orig.call(this);
    });
    (HTMLElement.prototype as { setPointerCapture?: unknown }).setPointerCapture ??= () => undefined;
    (HTMLElement.prototype as { releasePointerCapture?: unknown }).releasePointerCapture ??= () => undefined;
  }

  function mockLayout() {
    return screen.getByText(/Fix the thing/).closest("li")!;
  }

  function dragCardTo(card: HTMLElement, toX: number) {
    fireEvent.pointerDown(card, { pointerId: 1, button: 0, isPrimary: true, clientX: 20, clientY: 10 });
    fireEvent.pointerMove(document, { pointerId: 1, isPrimary: true, clientX: toX, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 1, isPrimary: true, clientX: toX, clientY: 10 });
    fireEvent.pointerUp(document, { pointerId: 1, isPrimary: true, clientX: toX, clientY: 10 });
    fireEvent.pointerUp(window, { pointerId: 1, isPrimary: true, clientX: toX, clientY: 10 });
  }

  // Full drag-and-drop is covered by the Playwright journey (real layout);
  // jsdom cannot measure drag rects or drive dnd-kit end-of-drag reliably.
  // Here we verify the keyboard sensor lifts a card (overlay appears).
  it("keyboard sensor lifts a card (drag overlay appears)", () => {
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
    const card = screen.getByText(/Fix the thing/).closest("li")!;
    card.focus();
    fireEvent.keyDown(card, { key: " ", code: "Space" });
    // Lifted: original card (faded) + DragOverlay copy.
    expect(screen.getAllByText(/Fix the thing/)).toHaveLength(2);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("does not move cards when canMove is false (viewer role)", () => {
    installRectMocks();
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
    dragCardTo(mockLayout(), 220);
    expect(onMove).not.toHaveBeenCalled();
  });
});
