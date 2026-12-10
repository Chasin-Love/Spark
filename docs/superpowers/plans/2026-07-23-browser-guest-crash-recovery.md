# Browser Guest Crash Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After an Electron guest of Browser and browser-use tabs is terminated abnormally, keep a stable tab identity and conversation ownership, recover in place with the most recent valid URL, and reattach CDP.

**Architecture:** Normal conversation switching keeps the original `<webview>`. `UnifiedBrowserView` listens to the guest `render-process-gone`, and only for recoverable reasons such as killed/crashed/oom/memory-eviction increments the guest generation so that `BrowserViewportSurface` replaces the failed node; the most recent non-`about:blank` URL is saved in renderer workspaceKey-isolated memory, and after the new guest `dom-ready` it reports the new webContentsId with the same browserKey/tabId and restores the URL. Cleanup of the old guest listeners in main becomes best-effort, so an already destroyed session does not block the replacement guest attach; relay and the Spark session protocol gain no new state.

**Tech Stack:** React 19、Electron `<webview>`、TypeScript、Vitest + Testing Library。

## Global Constraints

- A normal A → B → A switch must not rebuild, refresh or unmount a still-alive `<webview>`.
- A user explicitly closing a tab/window and the Spark process exiting must not auto-recover.
- Desktop `desktop-continuous` only uses the existing renderer/main attach chain; the phone `web-remote-replayable` adds no snapshot or runtime.
- The URL isolation key uses `workspaceIdentity?.trim() || workspacePath`, and the actual tab URL is then bucketed by the stable side-pane tab id.
- UI logging uniformly uses `packages/ui/src/logger.ts`; an abnormal exit is a low-frequency lifecycle `warn`, and ordinary events add no production info traffic.
- Before modifying UI follow the root `DESIGN.md`; this fix adds no visual style or copy.
- For each production behavior write a failing test first and observe the expected failure; after completion run `pnpm typecheck` and `pnpm lint`.

---

### Task 1: Electron webview Abnormal Exit Types and Failing Regression

**Files:**
- Modify: `packages/ui/src/electron-webview.d.ts`
- Modify: `packages/ui/test/UnifiedBrowserView.test.ts`

**Interfaces:**
- Produces: `ElectronWebviewRenderProcessGoneEvent`, including `details.reason` and `details.exitCode`.
- Consumes: the local Electron docs `docs/electron/docs/api/webview-tag.md` and `structures/render-process-gone-details.md`.

- [x] **Step 1: Write the failing test for a recoverable exit**

In `UnifiedBrowserView.test.ts` create a hidden tab that has navigated to `https://example.com/restorable`, and dispatch to the original webview
a `{ reason: "killed", exitCode: 1 }` `render-process-gone`; assert the node is replaced, and that after the new node's
`dom-ready` it attaches with the same browserKey, sessionId and a new webContentsId, and loads the most recent URL.

- [x] **Step 2: Write the failing test for an unrecoverable reason**

Dispatch `launch-failed`; assert the node is not replaced, avoiding an infinite recovery loop.

- [x] **Step 3: Run the tests to confirm RED**

Run: `.\node_modules\.bin\vitest.CMD run packages/ui/test/UnifiedBrowserView.test.ts`

Expected: the new cases FAIL, because the Electron webview types and `UnifiedBrowserView` do not handle it yet
`render-process-gone`。

### Task 2: Minimal Guest Replacement and URL Recovery

**Files:**
- Modify: `packages/ui/src/browser-use/UnifiedBrowserView.tsx`
- Modify: `packages/ui/src/browser-use/BrowserViewportSurface.tsx`
- Modify: `packages/ui/src/embeddedBrowserHelpers.ts`

**Interfaces:**
- Produces: `isRecoverableBrowserGuestExitReason(reason: string): boolean`。
- Produces: the `webviewGeneration: number` parameter of `BrowserViewportSurface`, used as the `<webview>` React key.
- Consumes: the existing `browserKey`, `initialUrl`, `onUrlChange`, `browserViewAttachGuest` of `UnifiedBrowserView`.

- [x] **Step 1: Implement the exit-reason gate**

Only `abnormal-exit`, `killed`, `crashed`, `oom` and `memory-eviction` enter recovery;
`clean-exit`, `launch-failed` and `integrity-failure` do not auto-rebuild. When such a guest never successfully drew a frame, the renderer
must show a failure state with `reason/exitCode` and a user-triggered single retry entry; it must not only write an error
field with no rendering consumer, leaving the user with a silent grey screen. A manual retry may increment the guest generation and restore the most recent URL, but must not become a background automatic
rebuild loop. The failure state still allows editing the address bar; submitting a valid new URL must be equivalent to one user-triggered rebuild: immediately leave the failure state,
increment the guest generation, and navigate to the just-submitted URL after the new guest's `dom-ready`, not merely queue the URL and keep staying
in the failure state. An invalid URL must keep the failure state and must not trigger a rebuild.

An external `navigationRequest` is also a trusted explicit navigation intent: when the guest is already in the failure state above, it must rebuild the guest and consume the target URL, just like address-bar
navigation. The request receipt must not be sent after only writing `pendingUrlRef`; it must wait until the new guest's
`dom-ready` takes over the queued URL and `loadURL` succeeds or clearly fails before acknowledging, so the upper layer does not clear a not-yet-executed navigation intent early.

- [x] **Step 2: Implement the most recent URL and guest generation**

During normal navigation/state sync, record the most recent non-`about:blank` URL. On a recoverable exit, queue that URL into
`pendingUrlRef`, clear the guest attach/load de-duplication state, increment the generation and keep the tab metadata.

- [x] **Step 3: Make the surface replace only the failed webview**

Use the generation as the `<webview>` key; ordinary prop/render/conversation switches keep the generation unchanged.

- [x] **Step 4: New guest reattaches and navigates**

After the new node's `dom-ready`, keep calling the existing `browserViewAttachGuest({ key: browserKey, ... })`,
then consume the pending URL. Add a Chinese comment recording the root cause that the old implementation kept only the DOM and did not cover a terminated Chromium guest.

- [x] **Step 5: Run the tests to confirm GREEN**

Run: `.\node_modules\.bin\vitest.CMD run packages/ui/test/UnifiedBrowserView.test.ts`

Expected: all pass, with assertions on both the recoverable and unrecoverable branches.

### Task 3: browser-use URL Enters Workspace-Isolated Memory

**Files:**
- Modify: `packages/ui/src/app-shell/AnimatedSidePanePanel.tsx`
- Modify: `packages/ui/test/UnifiedBrowserView.test.ts`

**Interfaces:**
- Consumes: `browserRestoreUrls: Record<sidePaneTabId, string>` and
  `onBrowserUrlChange(sidePaneTabId, url)`。
- Produces: the `initialUrl` / `onUrlChange` wiring of the browser-use `UnifiedBrowserView`.

- [x] **Step 1: Add browser-use URL pass-back assertions**

When a component navigation event updates the URL, assert `onUrlChange` receives a non-empty URL; when restoring a new guest, use the same URL.

- [x] **Step 2: Wire up the browser-use tab**

For `tab.type === "browser-use"` read and write `browserRestoreUrls` with `tab.id`, keeping the same isolation layer as the human Browser,
without changing main/protocol.

- [x] **Step 3: Run the related UI regression**

Run:
`.\node_modules\.bin\vitest.CMD run packages/ui/test/UnifiedBrowserView.test.ts packages/ui/test/workspaceSidePane.test.ts packages/ui/test/taskSidePaneMemory.test.ts`

Expected: all three files pass.

### Task 3.5: Main-Process Replacement Guest Binding Race

**Files:**
- Modify: `packages/desktop/src/main/browserView/browserGuestManager.ts`
- Modify: `packages/desktop/test/browserGuestManager.test.ts`

- [x] **Step 1: Locate the IPC attach interruption with a real crash log**

The first `Page.crash` smoke round proved that the page and URL were restored, but `tab.downloadCleanup` threw when calling
`removeListener` on the destroyed session with `Object has been destroyed`, making the new guest's CDP attach fail early.

- [x] **Step 2: Add the failing test first, then degrade the old listener cleanup**

The test simulates the old session cleanup throwing and asserts that the replacement guest of the same tab key can still attach; the implementation uses `try/finally` to ensure
cleanup references are released and subsequent unbind/rebind continues.

- [x] **Step 3: Rerun the real Electron crash**

In the second smoke round guest 2 → 3, the original URL was restored; after main recorded the cleanup degradation it continued with
`attachGuest ... cdp=true`, and the IPC handler error no longer appeared.

### Task 4: Evidence, Matrix and Repo Gates

**Files:**
- Modify: `docs/testing/browser-use-coverage-matrix.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`

**Interfaces:**
- Consumes: BCP-207/208, J07 and actual test results.

- [x] **Step 1: Update coverage status**

Change the parts already proven by component/main unit tests from planned to automated paths, and record the real Electron
`Page.crash` and same-workspace A → B → A smoke results.

- [x] **Step 2: Run the type and lint gates**

Run: `pnpm typecheck`

Expected: exit 0。

Run: `pnpm lint`

Expected: exit 0; the repo's existing warnings are recorded separately.

- [x] **Step 3: Check the diff and commit**

Stage only the files listed in this plan, excluding the `packages/desktop/.codex-*` user reproduction artifacts.

Run: `git diff --check`

Expected: exit 0。

Commit: `fix(ui): recover crashed browser guests`
