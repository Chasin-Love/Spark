# Issue Report Auto Screenshot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the help menu's "问题上报" ("Report issue") is clicked, first capture the current window's task view and place the screenshot in the "提交反馈" ("Submit feedback") dialog's screenshot area.

**Architecture:** Add a small UI-layer helper converting the optional platform screenshot capability into `FeedbackAttachmentDraft[]`; `WorkspaceHelpMenuButton` calls the helper before opening feedback. The feedback dialog, upload chain and Electron IPC screenshot implementation stay unchanged.

**Tech Stack:** React 19, Zustand, Vitest, TypeScript, existing `IPlatformService.captureWindowScreenshot`.

## Global Constraints

- Land the spec before the code; the spec is committed at `docs/superpowers/specs/2026-06-17-issue-report-auto-screenshot-design.md`.
- Changes to `packages/ui` have read and follow the root `DESIGN.md`; this plan adds no visible UI styles.
- New UI logging must go through `packages/ui/src/logger.ts`; this plan adds no logging.
- Import paths use `@/` or package-name absolute paths.
- On Web/mobile, when `captureWindowScreenshot` is missing, returns `null` or fails, degrade silently and still open the feedback dialog.
- Do not change the remote relay, main process, session/task stream, snapshot, queue or replayable restore semantics.
- Run `pnpm typecheck` and `pnpm lint` when done.

---

### Task 1: Feedback Screenshot Draft Helper

**Files:**
- Create: `packages/ui/src/feedback/feedbackScreenshotDraft.ts`
- Test: `packages/ui/test/feedbackScreenshotDraft.test.ts`

**Interfaces:**
- Consumes: `IPlatformService.captureWindowScreenshot?(): Promise<WindowScreenshotResult | null>`
- Produces: `captureFeedbackScreenshotDraft(platform): Promise<FeedbackAttachmentDraft[]>`

- [x] **Step 1: Write the failing test**

```ts
import { describe, expect, it, vi } from "vitest";
import type { IPlatformService, WindowScreenshotResult } from "@spark/shared";
import { captureFeedbackScreenshotDraft } from "@/feedback/feedbackScreenshotDraft.js";

const screenshot: WindowScreenshotResult = {
  dataBase64: "base64-image",
  filename: "forge-error-2026-06-17.png",
  contentType: "image/png",
  size: 12,
};

describe("captureFeedbackScreenshotDraft", () => {
  it("returns a feedback attachment draft when platform screenshot succeeds", async () => {
    const platform = {
      captureWindowScreenshot: vi.fn(async () => screenshot),
    } as Pick<IPlatformService, "captureWindowScreenshot">;

    await expect(captureFeedbackScreenshotDraft(platform)).resolves.toEqual([screenshot]);
    expect(platform.captureWindowScreenshot).toHaveBeenCalledTimes(1);
  });

  it("returns an empty draft when platform screenshot is unavailable", async () => {
    const platform = {} as Pick<IPlatformService, "captureWindowScreenshot">;

    await expect(captureFeedbackScreenshotDraft(platform)).resolves.toEqual([]);
  });

  it("returns an empty draft when platform screenshot fails", async () => {
    const platform = {
      captureWindowScreenshot: vi.fn(async () => {
        throw new Error("capture failed");
      }),
    } as Pick<IPlatformService, "captureWindowScreenshot">;

    await expect(captureFeedbackScreenshotDraft(platform)).resolves.toEqual([]);
  });
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run packages/ui/test/feedbackScreenshotDraft.test.ts`

Expected: FAIL because `@/feedback/feedbackScreenshotDraft.js` does not exist.

- [x] **Step 3: Write minimal implementation**

```ts
import type { IPlatformService } from "@spark/shared";
import type { FeedbackAttachmentDraft } from "@/feedback/feedbackStore.js";

export async function captureFeedbackScreenshotDraft(
  platform: Pick<IPlatformService, "captureWindowScreenshot">,
): Promise<FeedbackAttachmentDraft[]> {
  const screenshot = await platform.captureWindowScreenshot?.().catch(() => null);
  return screenshot ? [screenshot] : [];
}
```

- [x] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run packages/ui/test/feedbackScreenshotDraft.test.ts`

Expected: PASS.

---

### Task 2: Workspace Help Menu Uses Screenshot Draft

**Files:**
- Modify: `packages/ui/src/WorkspaceHelpMenuButton.tsx`
- Modify: `packages/ui/test/workspaceHeaderActionSection.test.ts`

**Interfaces:**
- Consumes: `captureFeedbackScreenshotDraft(platform)`
- Produces: help menu issue report draft with `screenshots: FeedbackAttachmentDraft[]`

- [x] **Step 1: Write the failing test**

Update `packages/ui/test/workspaceHeaderActionSection.test.ts`:

```ts
const screenshot = {
  dataBase64: "base64-image",
  filename: "forge-error-2026-06-17.png",
  contentType: "image/png",
  size: 12,
};

const capturedHeaderHelp = vi.hoisted(() => ({
  openCommunity: vi.fn(),
  openExternal: vi.fn(),
  exportLogs: vi.fn(async () => ({ success: true })),
  captureWindowScreenshot: vi.fn(async () => screenshot),
  openSubmit: vi.fn(),
  openFeatureRequest: vi.fn(),
  menuItems: [] as Array<{
    onSelect: (() => void | Promise<void>) | undefined;
  }>,
}));
```

Mock `usePlatform` with `captureWindowScreenshot`, then update the routing test:

```ts
capturedHeaderHelp.captureWindowScreenshot.mockClear();
capturedHeaderHelp.captureWindowScreenshot.mockResolvedValue(screenshot);

await capturedHeaderHelp.menuItems[0]?.onSelect?.();
capturedHeaderHelp.menuItems[1]?.onSelect?.();
capturedHeaderHelp.menuItems[2]?.onSelect?.();
capturedHeaderHelp.menuItems[3]?.onSelect?.();
capturedHeaderHelp.menuItems[4]?.onSelect?.();

expect(capturedHeaderHelp.captureWindowScreenshot).toHaveBeenCalledTimes(1);
expect(capturedHeaderHelp.openSubmit).toHaveBeenNthCalledWith(
  1,
  expect.objectContaining({
    type: "bug",
    includeLogs: true,
    screenshots: [screenshot],
  }),
);
```

Add a second failure-path assertion:

```ts
it("opens issue report without screenshots when window screenshot fails", async () => {
  capturedHeaderHelp.menuItems = [];
  capturedHeaderHelp.openSubmit.mockClear();
  capturedHeaderHelp.captureWindowScreenshot.mockReset();
  capturedHeaderHelp.captureWindowScreenshot.mockRejectedValue(new Error("capture failed"));
  const { WorkspaceHeaderActionSection } =
    await import("@/WorkspaceHeaderSections/WorkspaceHeaderActionSection.js");

  renderToStaticMarkup(
    createElement(WorkspaceHeaderActionSection, {
      workspaceAbsPath: "/workspace",
      isTerminalOpen: false,
      isSidePaneOpen: false,
      onToggleTerminal: vi.fn(),
      onToggleSidePane: vi.fn(),
    }),
  );

  await capturedHeaderHelp.menuItems[0]?.onSelect?.();

  expect(capturedHeaderHelp.openSubmit).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "bug",
      includeLogs: true,
      screenshots: [],
    }),
  );
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run packages/ui/test/workspaceHeaderActionSection.test.ts`

Expected: FAIL because the current issue report handler does not call `captureWindowScreenshot` and does not pass `screenshots`.

- [x] **Step 3: Write minimal implementation**

Update `packages/ui/src/WorkspaceHelpMenuButton.tsx`:

```ts
import { captureFeedbackScreenshotDraft } from "@/feedback/feedbackScreenshotDraft.js";
```

Replace `handleOpenIssueReport`:

```ts
const handleOpenIssueReport = async () => {
  const screenshots = await captureFeedbackScreenshotDraft(platform);
  openFeedbackSubmit({
    type: "bug",
    module: "其它",
    severity: "P2-中",
    includeLogs: true,
    screenshots,
  });
};
```

Keep menu binding as `onSelect={handleOpenIssueReport}`.

- [x] **Step 4: Run focused tests to verify they pass**

Run:

```bash
pnpm exec vitest run packages/ui/test/feedbackScreenshotDraft.test.ts packages/ui/test/workspaceHeaderActionSection.test.ts
```

Expected: PASS.

---

### Task 3: Full Verification And Commit

**Files:**
- Verify all files changed by Tasks 1-2.

**Interfaces:**
- Consumes: implementation from Tasks 1-2.
- Produces: committed feature implementation.

- [x] **Step 1: Run required typecheck**

Run: `pnpm typecheck`

Expected: PASS.

- [x] **Step 2: Run required lint**

Run: `pnpm lint`

Expected: PASS.

- [x] **Step 3: Inspect git diff**

Run: `git diff --stat && git diff -- packages/ui/src/feedback/feedbackScreenshotDraft.ts packages/ui/src/WorkspaceHelpMenuButton.tsx packages/ui/test/feedbackScreenshotDraft.test.ts packages/ui/test/workspaceHeaderActionSection.test.ts`

Expected: only helper, help menu, focused tests, and this implementation plan are changed.

- [x] **Step 4: Commit**

```bash
git add docs/superpowers/plans/2026-06-17-issue-report-auto-screenshot.md packages/ui/src/feedback/feedbackScreenshotDraft.ts packages/ui/src/WorkspaceHelpMenuButton.tsx packages/ui/test/feedbackScreenshotDraft.test.ts packages/ui/test/workspaceHeaderActionSection.test.ts
git commit -m "feat: attach screenshot to issue reports"
```
