import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IssueItem } from "../src/components/IssueItem.js";
import { ProjectListView } from "../src/components/ProjectList.js";
import type { Issue, Project } from "../src/lib/api.js";

const project: Project = {
  id: "p1",
  name: "Apollo",
  githubRepoFullName: null,
  forgeRepoFullName: null,
  keyPrefix: "APL",
  archivedAt: null,
  terminology: "issue",
  workspaceId: null,
  visibility: "private",
  workspaceDefaultRole: "member",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe("ProjectListView states", () => {
  it("shows a loading state", () => {
    render(<ProjectListView projects={[]} isLoading={true} error={null} />);
    expect(screen.getByRole("status")).toHaveTextContent(/loading/i);
  });

  it("shows an empty state with a call to action", () => {
    render(<ProjectListView projects={[]} isLoading={false} error={null} />);
    expect(screen.getByText(/no projects yet/i)).toBeInTheDocument();
  });

  it("shows an error state", () => {
    render(<ProjectListView projects={[]} isLoading={false} error={new Error("boom")} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/boom/);
  });

  it("renders project links", () => {
    render(<ProjectListView projects={[project]} isLoading={false} error={null} />);
    expect(screen.getByRole("link", { name: /Apollo/ })).toHaveAttribute("href", "/projects/p1");
  });
});

describe("IssueItem escaping", () => {
  it("renders a hostile title as inert text, never markup", () => {
    const issue: Issue = {
      id: "i1",
      projectId: "p1",
      number: 7,
      key: "APL-7",
      componentId: null,
      versionId: null,
      affectedVersionIds: [],
      voteCount: 0,
      votedByMe: false,
      title: "<script>alert('xss')</script>",
      description: "",
      status: "open",
      priority: "none",
      dueDate: null,
      estimate: null,
      issueTypeId: null,
      customValues: {},
      cycleId: null,
      milestoneId: null,
      parentId: null,
      reviewers: [],
      labels: [],
      assigneeId: null,
      reporterId: null,
      externalSource: "github",
      externalId: "abc",
      externalNumber: 42,
      externalUrl: "https://github.com/devpulse/demo/issues/42",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const { container } = render(<IssueItem issue={issue} />);
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText(/<script>/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /GitHub #42/ })).toHaveAttribute(
      "href",
      "https://github.com/devpulse/demo/issues/42",
    );
  });
});
