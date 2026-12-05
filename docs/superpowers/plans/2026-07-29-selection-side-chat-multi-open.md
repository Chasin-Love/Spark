# Auxiliary Conversation Multi-Open Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Support multiple side chats under the same parent session, and append main-timeline selection quotes to the currently active side chat; create a new one when no side chat is active.

**Architecture:** The CLI's `createSelectionSideSession` already allows multiple children; this change only adjusts the renderer. A Side Pane tab uniquely identifies an instance by `childSessionId`; the runtime only manages concurrency dedup of "explicit new" and child blocked state; the current target is resolved from the Side Pane's `activeTabId` and passed through to the main `SessionPane`.

**Tech Stack:** React 19、TypeScript、Zustand/renderer registry、Vitest、WebdriverIO Electron E2E。

## Global Constraints

- Update `docs/ui/conversation-selection-side-chat.md`, the case catalog, and the coverage matrix before changing code.
- Workspace isolation uniformly uses `workspaceIdentity?.trim() || workspacePath`; file and command paths keep using `workspacePath`.
- Desktop Electron and desktop Web share semantics; mobile `/remote` gains no entry and the replayable restore chain is unchanged.
- UI copy is internationalized; multi-tab titles use the existing "辅助对话" (Side chat) copy plus a stable sequence number.
- Closing one/other/all tabs only closes the corresponding child runtimes.
- Run focused tests, the coverage audit, `pnpm typecheck`, and `pnpm lint` before finishing.

---

### Task 1: Freeze product semantics in specs

**Files:**

- Modify: `docs/ui/conversation-selection-side-chat.md`
- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`

**Interfaces:**

- Produces: acceptance definitions for SSC25 (multi-open), SSC26 (current-active routing), and SSC27 (create when no active target).

- [ ] **Step 1:** Change the single parent→child binding into a parent→children tab registry.
- [ ] **Step 2:** Record that the pinned entry always creates new, selection quote prefers the currently active side tab, and a new one is created when none is active.
- [ ] **Step 3:** Update E2E pruning and coverage state.

### Task 2: Add failing registry and tab tests

**Files:**

- Modify: `packages/ui/test/selectionSideChatRuntime.test.ts`
- Modify: `packages/ui/test/workspaceSidePane.test.ts`

**Interfaces:**

- Consumes: `buildSelectionSideChatKey(workspaceKey, parentSessionId)` as the opener scope.
- Produces: the concurrent-creation contract of `createSelectionSideChatInstance()`, the child's unique tab id, sequence-number titles, and the active tab resolver contract.

- [ ] **Step 1:** Add a failing test that two explicit creations under the same parent produce two children.
- [ ] **Step 2:** Add a failing test that concurrent calls of the same creation gesture create only once.
- [ ] **Step 3:** Add a failing test that two children generate two tabs titled `辅助对话 1/2` (Side chat 1/2).
- [ ] **Step 4:** Add a failing test that when the active tab is a side chat the target is returned, otherwise null.
- [ ] **Step 5:** Run focused Vitest and confirm the new assertions fail on the old implementation.

### Task 3: Implement multi-instance renderer state

**Files:**

- Modify: `packages/ui/src/lib/selectionSideChatRuntime.ts`
- Modify: `packages/ui/src/lib/workspaceSidePane.ts`
- Modify: `packages/ui/src/app-shell/SidePaneTabTrigger.tsx`
- Modify: `packages/ui/src/app-shell/sidePaneTabPresentation.ts`

**Interfaces:**

- Produces: child-scoped blocked lookup；tab `title`；`getActiveSelectionSideChatTab(state, workspaceKey, parentSessionId)`。
- Produces: selection tab id `selection-side-chat:<workspace>:<parent>:<child>`。

- [ ] **Step 1:** Separate pending creation from child blocked state; the explicit launcher may create a new child per completed gesture.
- [ ] **Step 2:** Include the tab id in `childSessionId`, no longer overwriting existing same-parent tabs.
- [ ] **Step 3:** Assign the smallest available title sequence number based on the numbers used by existing same-parent tabs.
- [ ] **Step 4:** Tab display and search use the instance title.
- [ ] **Step 5:** Run focused tests until they pass.

### Task 4: Route selection to the active auxiliary tab

**Files:**

- Modify: `packages/ui/src/v4/SessionPane.tsx`
- Modify: `packages/ui/src/v4/V4WorkspaceChatArea.tsx`
- Modify: `packages/ui/src/v4/WorkbenchPane.tsx`
- Modify: `packages/ui/src/app-shell/WorkspaceShellLayout.tsx`
- Modify: `packages/ui/src/hooks/useAppPanels.ts`
- Modify: `packages/ui/src/app-shell/SelectionSideChatPane.tsx`

**Interfaces:**

- Consumes: active selection tab's `childSessionId`.
- Produces: `activeSelectionSideChatSessionId?: string | null` down to the focused main `SessionPane`。
- Produces: opener request mode `"new"` for fixed launcher and `"selection"` for selection tooltip。

- [ ] **Step 1:** Resolve the current parent session's active selection tab from `sidePaneState.activeTabId`.
- [ ] **Step 2:** Pass the child id down to the main `SessionPane` along shell props, writing no global business state.
- [ ] **Step 3:** The selection-quote action validates the active child exists, then appends the quote and activates it; when absent or sessionNotFound, create a new child.
- [ ] **Step 4:** The pinned launcher always triggers creation; duplicate gestures are ignored while pending.
- [ ] **Step 5:** On close, clean up blocked/reference/runtime by `childSessionId` without affecting sibling tabs.

### Task 5: Expand E2E coverage

**Files:**

- Modify: `packages/desktop/test/e2e/conversation-session/branching/conversation-session-selection-side-chat.test.ts`

**Interfaces:**

- Produces: SSC25/26/27 desktop-continuous manual-review evidence。

- [ ] **Step 1:** Create two side tabs in a row via the pinned entry and assert their childSessionIds differ.
- [ ] **Step 2:** With the first tab active, select text on the main timeline and assert the quote only enters the first composer.
- [ ] **Step 3:** Activate a non-side tab, select text, and assert a third side child is created.
- [ ] **Step 4:** Close one tab and assert the other children's drafts and quotes are kept.

### Task 6: Verify all boundaries

**Files:**

- Verify only.

- [ ] **Step 1:** Run selection runtime/workspace side pane focused Vitest.
- [ ] **Step 2:** Run conversation selection and related component tests.
- [ ] **Step 3:** Run `pnpm audit:conversation-session-coverage`.
- [ ] **Step 4:** Run `pnpm typecheck`.
- [ ] **Step 5:** Run `pnpm lint`.
- [ ] **Step 6:** Run the SSC25/26/27 interaction checks in a desktop dev environment; if the current Node/Electron environment blocks this, explicitly record the unverified items.
