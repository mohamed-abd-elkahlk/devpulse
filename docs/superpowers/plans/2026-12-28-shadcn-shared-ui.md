# shadcn Shared UI Package Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop reinventing UI primitives — install shadcn/ui officially in web and admin via the CLI (`init --base radix --preset nova`, then `add button input table label checkbox badge skeleton dialog alert-dialog command`), and replace the three `window.confirm()` dialogs and the hand-rolled ⌘K palette with Radix `AlertDialog`/`Dialog` + cmdk. (Supersedes the earlier shared-`@devpulse/ui`-package approach: the official CLI installs owned components per app.)

**Architecture:** Per-app official shadcn installation: `components.json` (style `radix-nova`, neutral base color, CSS variables) + generated `src/components/ui/*` + token CSS in each app's `globals.css` (existing `@custom-variant dark` and body styles preserved by the CLI merge). Existing Button/Input/Table call sites keep working (same variant/size API). Admin login is the first admin consumer (`Label`/`Input`/`Button`).

**Tech Stack:** React 19, Next 15, Radix (dialog, alert-dialog, label, checkbox, slot), cmdk, class-variance-authority, clsx, tailwind-merge, lucide-react, vitest + Testing Library.

## Global Constraints

- Existing web `ui/button.tsx` public API is frozen: `Button`, `buttonVariants`, variants `default|secondary|outline|ghost|destructive`, sizes `default|sm|lg|icon`, `asChild` via Radix `Slot`. The shared package must reproduce it exactly.
- Stone palette classes only (no CSS-variable theme tokens — the apps don't define any); dark variants via `dark:` as in current files.
- No `tailwindcss-animate` dependency: dialog/alert-dialog content uses plain transition classes, not `animate-in` utilities.
- Browser code never receives secrets (apps/web CLAUDE.md) — all new deps are client UI primitives, no env reads.
- Local commits only; do not push unless the user says so.
- Tests run exactly as CI: `pnpm --filter @devpulse/web run test`, `... run typecheck`, `... run lint` (same for admin).

---

### Task 1: `@devpulse/ui` package with Button/Input/Table/Label/Checkbox/Badge/Skeleton

**Files:**
- Create: `packages/ui/package.json`, `packages/ui/tsconfig.json`, `packages/ui/src/utils.ts`, `packages/ui/src/button.tsx`, `packages/ui/src/input.tsx`, `packages/ui/src/table.tsx`, `packages/ui/src/label.tsx`, `packages/ui/src/checkbox.tsx`, `packages/ui/src/badge.tsx`, `packages/ui/src/skeleton.tsx`, `packages/ui/src/index.ts`
- Modify: `apps/web/src/components/ui/button.tsx`, `input.tsx`, `table.tsx` (become re-export shims), `apps/web/src/lib/utils.ts` (re-export `cn` from package), `apps/web/package.json`, `apps/admin/package.json`, `apps/web/next.config.ts`, `apps/admin/next.config.ts` (add `"@devpulse/ui"` to `transpilePackages`), `apps/admin/src/app/login/page.tsx` (use `Input`/`Button`/`Label`), `apps/web/Dockerfile`, `apps/admin/Dockerfile` (add `COPY packages/ui/package.json ./packages/ui/package.json` before install), `.github/workflows/ci.yml` + root `package.json` `check` script (add `@devpulse/ui` to typecheck filters only)

**Interfaces:**
- Consumes: current `apps/web/src/components/ui/*.tsx` and `apps/web/src/lib/utils.ts` bodies (copied, `cn` import becomes `./utils`).
- Produces: `@devpulse/ui/button` → `{ Button, buttonVariants, type ButtonProps }`; `@devpulse/ui/input` → `{ Input }`; `@devpulse/ui/table` → `{ Table, TableHeader, TableBody, TableRow, TableHead, TableCell }`; `@devpulse/ui/label` → `{ Label }`; `@devpulse/ui/checkbox` → `{ Checkbox }`; `@devpulse/ui/badge` → `{ Badge, badgeVariants }`; `@devpulse/ui/skeleton` → `{ Skeleton }`; `@devpulse/ui/utils` → `{ cn }`.

- [ ] **Step 1: Scaffold package + install deps**

`packages/ui/package.json`: name `@devpulse/ui`, `type: module`, exports map per file above (`types`+`default` → `./src/<file>.tsx`, utils → `./src/utils.ts`), `scripts.typecheck = tsc --noEmit`, peerDependencies `react ^19.1.0`, `react-dom ^19.1.0`; dependencies `@radix-ui/react-slot`, `@radix-ui/react-label`, `@radix-ui/react-checkbox`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`; devDependencies `react`, `react-dom`, `@types/react`, `@types/react-dom`, `typescript`. `tsconfig.json`: `jsx: react-jsx`, `module: esnext`, `moduleResolution: bundler`, `lib: dom,dom.iterable,ES2022`, strict, `noEmit`.
Run: `pnpm install` (workspace link). Expected: succeeds; `node_modules/@devpulse/ui` linked from both apps after adding `"@devpulse/ui": "workspace:*"` to web+admin deps and re-running `pnpm install`.

- [ ] **Step 2: Copy components, adjust `cn` import to `./utils`; write Label/Checkbox/Badge/Skeleton (standard shadcn templates, stone palette).**

- [ ] **Step 3: Web shims + admin wiring.** `apps/web/src/components/ui/button.tsx` → `export * from "@devpulse/ui/button";` (same for input/table); `lib/utils.ts` → `export { cn } from "@devpulse/ui/utils";`. Admin login page: replace `inputClass` string and raw `<input>/<button>` with `<Label>`, `<Input>`, `<Button type="submit" className="w-full">`.
- [ ] **Step 4: Dockerfile COPY lines + CI/root typecheck filter** (`@devpulse/ui` added only to typecheck commands).
- [ ] **Step 5: Verify.** Run: `pnpm --filter @devpulse/ui run typecheck && pnpm --filter @devpulse/web run typecheck && pnpm --filter @devpulse/admin run typecheck && pnpm --filter @devpulse/web run test`. Expected: all exit 0.
- [ ] **Step 6: Commit** `feat(ui): shared @devpulse/ui package (button/input/table/label/checkbox/badge/skeleton)`.

### Task 2: Dialog / AlertDialog / Command primitives + tests

**Files:**
- Create: `packages/ui/src/dialog.tsx`, `packages/ui/src/alert-dialog.tsx`, `packages/ui/src/command.tsx`
- Modify: `packages/ui/package.json` (add `@radix-ui/react-dialog`, `@radix-ui/react-alert-dialog`, `cmdk`; exports `./dialog`, `./alert-dialog`, `./command`)
- Test: `apps/web/test/ui-primitives.test.tsx`

**Interfaces:**
- Consumes: Task 1 package; `Button`/`buttonVariants` for alert-dialog action/cancel styling.
- Produces: `@devpulse/ui/dialog` → full Radix Dialog set; `@devpulse/ui/alert-dialog` → full set plus `AlertDialogAction` styled `bg-red-600 text-white hover:bg-red-500` by default via `buttonVariants({variant:"destructive"})` merge — callers pass `variant`? No: shadcn AlertDialogAction accepts className; we style it destructive-red directly in the primitive. `@devpulse/ui/command` → `{ Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem, CommandSeparator, CommandDialog }`; `CommandDialog` props = Dialog props + children, renders `Dialog` + `DialogContent className="overflow-hidden p-0"` + `Command`, includes `DialogTitle className="sr-only"` (required a11y, overridable via `title` prop defaulting to "Command menu").

- [ ] **Step 1: Write failing tests**

```tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@devpulse/ui/alert-dialog";
import { CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList } from "@devpulse/ui/command";

function ConfirmHarness({ onConfirm }: { onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild><button type="button">Delete</button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this project?</AlertDialogTitle>
          <AlertDialogDescription>All issues will be deleted.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

describe("AlertDialog", () => {
  it("cancel closes without confirming", () => {
    const onConfirm = vi.fn();
    render(<ConfirmHarness onConfirm={onConfirm} />);
    fireEvent.click(screen.getByText("Delete"));
    fireEvent.click(screen.getByText("Cancel"));
    expect(onConfirm).not.toHaveBeenCalled();
  });
  it("action confirms", () => {
    const onConfirm = vi.fn();
    render(<ConfirmHarness onConfirm={onConfirm} />);
    fireEvent.click(screen.getByText("Delete"));
    fireEvent.click(screen.getAllByText("Delete").at(-1)!);
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});

describe("CommandDialog", () => {
  it("filters items by input and selects via keyboard", () => {
    const onSelect = vi.fn();
    render(
      <CommandDialog open onOpenChange={() => undefined}>
        <CommandInput placeholder="Go to…" />
        <CommandList>
          <CommandEmpty>No matches</CommandEmpty>
          <CommandItem value="Apollo" onSelect={onSelect}>Apollo</CommandItem>
          <CommandItem value="Zephyr" onSelect={onSelect}>Zephyr</CommandItem>
        </CommandList>
      </CommandDialog>,
    );
    fireEvent.change(screen.getByPlaceholderText("Go to…"), { target: { value: "apo" } });
    expect(screen.getByText("Apollo")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Apollo"));
    expect(onSelect).toHaveBeenCalledWith("Apollo");
  });
});
```

- [ ] **Step 2: Run test, verify FAIL** (`pnpm --filter @devpulse/web exec vitest run test/ui-primitives.test.tsx` — modules missing).
- [ ] **Step 3: Implement the three primitives** (standard shadcn templates, stone palette, no `animate-in` classes).
- [ ] **Step 4: Run test, verify PASS** (same command; also `@devpulse/ui` typecheck).
- [ ] **Step 5: Commit** `feat(ui): dialog, alert-dialog, command primitives (radix + cmdk)`.

### Task 3: Replace `window.confirm()` sites and the hand-rolled palette

**Files:**
- Modify: `apps/web/src/app/issues/[id]/page.tsx` (delete-issue button `:1145-1155`), `apps/web/src/app/projects/[id]/settings/page.tsx` (delete-project `:1299-1310`), `apps/web/src/app/projects/[id]/docs/[pageId]/page.tsx` (delete-page `:195-203`), `apps/web/src/components/providers.tsx` (palette `:215-262`, remove `paletteQuery` state + manual filter `:150`)

**Interfaces:** Consumes Task 2 `AlertDialog*` and `CommandDialog`/`CommandInput`/`CommandList`/`CommandItem`/`CommandEmpty`. Each confirm site becomes trigger button (same classes/labels as today) + `AlertDialogContent` with Title (`Delete this issue?` / `Delete this project?` / `Delete this page?`), Description naming the consequence (project: "This permanently deletes the project and all its issues."), Cancel, destructive Action calling the existing mutation. Palette: `CommandDialog open={paletteOpen} onOpenChange={setPaletteOpen}`, `CommandInput autoFocus placeholder="Go to project, action… (⌘K)"`, items `value={label}` `onSelect={() => { run(); setPaletteOpen(false); }}` with hint rendered right-aligned; `CommandEmpty` text `No matches`.

- [ ] **Step 1:** Replace the three confirm sites.
- [ ] **Step 2:** Replace palette markup; delete now-unused state/filter code; keep ⌘K/`g`-sequence handler unchanged.
- [ ] **Step 3: Verify.** Run: `pnpm --filter @devpulse/web run typecheck && pnpm --filter @devpulse/web run lint && pnpm --filter @devpulse/web run test && grep -rn "window.confirm" apps/web/src apps/admin/src` — grep expected: no matches.
- [ ] **Step 4: Commit** `feat(web): alert-dialog for destructive confirms, cmdk command palette`.

### Task 4: Full verification (CI parity, no DB-shared parallel suites)

**Files:** none (fixes only if verification fails).

- [ ] **Step 1:** `pnpm --filter @devpulse/web --filter @devpulse/admin run typecheck` and `@devpulse/ui` typecheck — exit 0.
- [ ] **Step 2:** `pnpm --filter @devpulse/web run test && pnpm --filter @devpulse/admin run test` (sequential, not parallel).
- [ ] **Step 3:** Docker builds for web + admin (`docker build --network=host -f apps/web/Dockerfile .` and admin equivalent) — standalone output must include the ui package; boot-smoke is covered by existing e2e if run.
- [ ] **Step 4:** `git status` clean except intended files; commit any fixups locally. **Do not push.**

## Self-Review

- Spec coverage: shared package (T1), AlertDialog (T2+T3), Command palette (T2+T3), Docker/CI wiring (T1+T4). Deferred per review: `@dnd-kit` board, TanStack Table, web-wide Button/Input sweep, charts — explicitly out of scope here.
- Placeholder scan: no TBD; every component is a named standard template with fixed palette/API; tests are concrete.
- Type consistency: `Button`/`buttonVariants` signatures copied verbatim from current web file; CommandDialog props defined in T2 and consumed identically in T3.
