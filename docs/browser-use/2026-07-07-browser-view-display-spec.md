# WebContentsView overlay side-pane display spec (T7, P1)

> Status: superseded by the <webview>+CDP-on-guest pivot (executor reused, WebContentsView positioning/manager deleted; see 2026-07-08-webview-cdp-on-guest-pivot-spec.md).
> Parent: `2026-07-07-browser-use-cdp-node-repl-spec.md`; depends on T5's `BrowserViewManager` (which already setBounds the view off-screen).
> Scope: make main's controlled WebContentsView actually display, overlaid on a rectangular region of the renderer side-pane. The renderer reports bounds, main positions with setBounds. P0 is headless (view off-screen); T7 moves it into the visible area.

## 1. Architecture (renderer only reports bounds, never touches commands)

Under the CDP design, browser commands all go agent→host→main (interaction/browserExecute); **the renderer is not on the command path**. T7's renderer has exactly one responsibility:
1. Render an empty placeholder `<div>` (the browser pixels are overlaid on it by main's WebContentsView).
2. `ResizeObserver` + scroll/layout changes → report that div's `getBoundingClientRect()` (CSS px, relative to the viewport = content area) to main over IPC.
3. Show/hide: notify main to show/hide when the pane appears/disappears (hiding = move the view off-screen or removeChildView).

main receives the bounds → `browserViewManager.setBounds(key, rect)` (WebContentsView.setBounds uses CSS px relative to the window content area, the same coordinate system as the DOM rect, no DPR conversion needed).

## 2. When it appears (P0 minimal)

A controlled view belongs to a spark session (key=sessionId). T7 P0: add a side-pane tab type `browser-use`; when it is visible, render the placeholder and report bounds; main overlays the corresponding session's view on it. When the tab is created (auto-opened on the agent's first browser command / opened manually) is left to later; T7 first supports "displaying correctly when that tab exists".

> Simplification: P0 does not auto-open the tab. First let `BrowserViewManager` record when the view is created, provide a `BrowserUseViewPane` component on the renderer side, and hook into the side-pane render branch. For manual verification it can be triggered from the UI temporarily. Auto-opening the tab (agent command → expand pane) is tracked as T7.1/later.

## 3. Landing spots

### Contract / IPC (`packages/shared/src/channels.ts`)
- Add to `PlatformChannels`:
  - `BrowserViewSetBounds: "zcode:browser-view-set-bounds"`（renderer→main，invoke/send，payload `{key, rect:{x,y,width,height}}`）。
  - `BrowserViewSetVisible: "zcode:browser-view-set-visible"`（payload `{key, visible}`）。
- Add request/response to the channel type table (response void).

### main
- `desktopMainIpcPlatform.ts`：`ipcMain.handle(BrowserViewSetBounds)` → `browserViewManager.setBounds(key, rect, senderWindow)`；`BrowserViewSetVisible` → `browserViewManager.setVisible(key, visible, senderWindow)`。
- `browserViewManager.ts`: add
  - `setBounds(win, key, rect)`：ensureAttached(win, key) + `view.setBounds(rect)`。
  - `setVisible(win, key, visible)`: visible=false → `view.setVisible(false)` or move off-screen; true → restore and setBounds the latest rect.
  - Cache the latest bounds per key, applied when the view is created/shown.
  - Change T5's "off-screen setBounds" to: hidden by default (`setVisible(false)`), shown only once the renderer reports bounds + show.

### renderer（`packages/ui`）
- New `packages/ui/src/browser-use/BrowserUseViewPane.tsx`:
  - Render a `<div ref>` placeholder (`bg-surface` etc., per DESIGN.md).
  - `ResizeObserver` watching the div + listening for window resize/side-pane animation end → `platform.browserViewSetBounds({key, rect})` (rect = getBoundingClientRect, taking x/y/width/height, rounded to integers).
  - On mount, setVisible(true) + report bounds the first time; on unmount, setVisible(false).
- `platform.ts` (IPlatformService) + preload + renderer platform implementation: add `browserViewSetBounds?`/`browserViewSetVisible?` (modeled on captureWindowScreenshot). Web fallback no-op.
- Side-pane type `workspaceSidePane.ts` gains `BrowserUseSidePaneTab { type:"browser-use"; sessionId }`; the `AnimatedSidePanePanel.tsx` tab branch renders `BrowserUseViewPane`.

## 4. Coordinates and timing

- WebContentsView.setBounds uses CSS px relative to the window content area's top-left; the DOM `getBoundingClientRect` is also CSS px relative to the content-area viewport → they correspond directly, with no DPR/title-bar offset conversion (Electron's content area excludes the native title bar).
- Timing: the view may be created before the renderer reports bounds (the agent sends a command first) → main defaults to hidden and waits for the first setBounds+show. The renderer pane may exist before the view → main caches the bounds and applies them as soon as the view is created. ensure is idempotent.
- The side-pane has an expand animation: the rect changes during the animation → ResizeObserver reports continuously (possibly high-frequency, so throttle with rAF).

## 5. Verification points (T7)
- Unit tests (browserViewManager, stub WebContentsView): setBounds caches + calls view.setBounds; setVisible(false) calls view.setVisible(false); ensure idempotent; setBounds before the view exists is cached and applied after creation.
- BrowserUseViewPane (no jsdom: verify the bounds computation/throttle as pure functions - extract rect extraction + rounding into a pure function and unit-test it).
- typecheck：channels/platform/preload/main/ui。
- Real machine (manual): start desktop, the browser-use pane appears, after the agent navigates the web page is visible in the pane area; resizing the window/pane, the page follows.

## 6. Boundaries
- Desktop only (Web/mobile have no WebContentsView; the platform methods no-op).
- Multi-tab (multi-view positioning) is left to T9; T7 is a single view (key=sessionId).
- P0 does not auto-open the pane; first guarantee "correct overlay display when a pane exists".

## 7. Auto-opening the tab (T7 loop-closure addition)

On top of P0, add the main→renderer reverse notification so the web page appears automatically after the agent's first browser command:

- When `BrowserViewManager` first creates a view for a key, it fires the `onViewCreated(win, sessionId)` callback.
- In the callback, `win.webContents.send(PlatformChannels.BrowserViewReady, { sessionId })` (main→renderer).
- Add `PlatformChannels.BrowserViewReady` (main→renderer, payload `{sessionId}`).
- preload `onBrowserViewReady(cb)` subscription (modeled on onOpenBrowserUrl); platform.ts gains `onBrowserViewReady?`.
- renderer `useAppPanels` subscribes → `openBrowserUseSidePane(current, {sessionId})` opens the tab + expands the side-pane.
- `workspaceSidePane.ts` gains `openBrowserUseSidePane` (reuses the tab with the same sessionId, never duplicates).
- Boundary: desktop only; tab id = `browser-use:<sessionId>`, deduped and reused.
