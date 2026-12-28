import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Avatar, avatarColorClass, avatarInitials } from "../src/components/Avatar.js";

describe("avatar helpers", () => {
  it("derives initials from names and email local-parts", () => {
    expect(avatarInitials("Demo User")).toBe("DU");
    expect(avatarInitials("mate@devpulse.local")).toBe("MA");
    expect(avatarInitials("Teammate (mate@devpulse.local)")).toBe("TE");
    expect(avatarInitials("a@b.co")).toBe("A");
  });

  it("color is deterministic per label", () => {
    expect(avatarColorClass("Demo User")).toBe(avatarColorClass("Demo User"));
  });

  it("renders a presence dot only when online is passed", () => {
    const { container, rerender } = render(<Avatar label="Demo User" online={true} />);
    expect(container.querySelector("[data-online='true']")).not.toBeNull();
    expect(container.querySelector(".bg-emerald-500")).not.toBeNull();
    rerender(<Avatar label="Demo User" online={false} />);
    expect(container.querySelector("[data-online='false']")).not.toBeNull();
    expect(container.querySelector(".bg-stone-400")).not.toBeNull();
    rerender(<Avatar label="Demo User" />);
    expect(container.querySelector("[data-online]")).toBeNull();
    expect(container.querySelector(".bg-emerald-500")).toBeNull();
  });

  it("renders initials with the label as a tooltip, hidden from AT", () => {
    render(<Avatar label="Demo User" />);
    const el = screen.getByText("DU");
    expect(el).toHaveAttribute("title", "Demo User");
    expect(el).toHaveAttribute("aria-hidden", "true");
  });
});
