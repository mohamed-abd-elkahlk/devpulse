import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../src/components/ui/alert-dialog.js";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "../src/components/ui/command.js";

// cmdk measures list items (ResizeObserver) and scrolls the active item
// into view — jsdom provides neither.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView ??= () => undefined;

function ConfirmHarness({ onConfirm }: { onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button type="button">Delete project</button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this project?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes the project and all its issues.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

describe("AlertDialog (shadcn)", () => {
  it("cancel closes without confirming", async () => {
    const onConfirm = vi.fn();
    render(<ConfirmHarness onConfirm={onConfirm} />);
    fireEvent.click(screen.getByText("Delete project"));
    fireEvent.click(await screen.findByText("Cancel"));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("action confirms", async () => {
    const onConfirm = vi.fn();
    render(<ConfirmHarness onConfirm={onConfirm} />);
    fireEvent.click(screen.getByText("Delete project"));
    fireEvent.click(await screen.findByText("Delete"));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});

describe("CommandDialog (shadcn/cmdk)", () => {
  it("filters items by input and fires onSelect with the item value", () => {
    const onSelect = vi.fn();
    render(
      <CommandDialog open onOpenChange={() => undefined} title="Quick navigation">
        <Command>
          <CommandInput placeholder="Go to…" />
          <CommandList>
            <CommandEmpty>No matches</CommandEmpty>
            <CommandItem value="Apollo" onSelect={onSelect}>
              Apollo
            </CommandItem>
            <CommandItem value="Zephyr" onSelect={onSelect}>
              Zephyr
            </CommandItem>
          </CommandList>
        </Command>
      </CommandDialog>,
    );
    fireEvent.change(screen.getByPlaceholderText("Go to…"), { target: { value: "apo" } });
    expect(screen.getByText("Apollo")).toBeInTheDocument();
    expect(screen.queryByText("Zephyr")).toBeNull();
    fireEvent.click(screen.getByText("Apollo"));
    expect(onSelect).toHaveBeenCalledWith("Apollo");
  });
});
