# main WebContentsView + CDP execution spec (T5)

> Status: superseded by the <webview>+CDP-on-guest pivot (executor reused, WebContentsView positioning/manager deleted; see 2026-07-08-webview-cdp-on-guest-pivot-spec.md).
> Parent: `2026-07-07-browser-use-cdp-node-repl-spec.md`; replaces T4's placeholder executor (`handleBrowserExecuteRequest`).
> Scope: the main process really executes browser commands with `WebContentsView` + CDP (`webContents.debugger`). P0 core subset: navigate / getState / screenshot (Page.captureScreenshot, avoiding the renderer capturePage V8 FATAL). click/type/snapshot are left to T8.

## 1. Landing point (new directory `packages/desktop/src/main/browserView/`)

- `browserViewManager.ts`: manages `WebContentsView` lifecycle by key (`sessionId`, single tab in P0).
  - `ensureView(key)`: creates `new WebContentsView({ webPreferences:{ sandbox:true, contextIsolation:true, nodeIntegration:false }})` when absent; lazily built, cached in `Map<key,{view,cdp}>`. P0 does not attach it to a window (headless: view not addChildView'd, or addChildView'd then setBounds to 0 size/offscreen) — UI display is T7.
  - `destroyView(key)`: CDP detach + `webContents.close()` + remove from the map.
  - `disposeAll()`: cleanup on app/host exit.
- `cdpSession.ts`: wraps one `WebContents`' debugger.
  - `attach()`: `wc.debugger.attach("1.3")` + `sendCommand("Page.enable")` (DOM/Runtime on demand). Idempotent when already attached.
  - `send(method, params)`：`wc.debugger.sendCommand(...)`。
  - `detach()`：`wc.debugger.detach()`。
- `browserCommandExecutor.ts`: `execute(win, sessionId, command)` switches on `command.method`, returning `BrowserCommandResult` (shared contract).
  - navigate: `view.webContents.loadURL(url)` (after the about/http/https allowlist; out-of-bounds is `navigation_blocked`) → read state.
  - getState: read `webContents.getURL()/getTitle()/canGoBack()/canGoForward()` + CDP `Page.getLayoutMetrics` for scroll/viewport (or omit).
  - screenshot: CDP `Page.captureScreenshot({format:"png"})` → `{base64, mimeType:"image/png"}`. **Do not use** `webContents.capturePage` (renderer side hits a V8 FATAL; the main side works, but going through CDP uniformly shares one channel with other control commands and captures the full page).
  - Other methods (click/type/snapshot/...): P0 returns `capability_unsupported` (implemented in T8).
  - Exceptions → structured `execution_error`, never thrown.

## 2. Wiring (replacing the T4 placeholder)

- `packages/desktop/src/main/index.ts` (or wherever spawnHostProcess is called): construct a `BrowserViewManager` singleton and implement the `handleBrowserExecuteRequest` dependency as
  `({win, sessionId, command}) => browserCommandExecutor.execute(win, sessionId, command)`, passed into `spawnHostProcess`'s dependencies.
- win reuses the current window's `BrowserWindow` (spawnHostProcess already takes a `win` param). The P0 view belongs to that win.

## 3. headless-first（P0）

- P0 does not wire UI display (T7 does the side-pane bounds overlay). Once created, the view can be CDP-driven for navigation/screenshot without being visible.
- If the view must attach to a window to render/screenshot: `win.contentView.addChildView(view)` + `view.setBounds({x:0,y:0,width:1280,height:800})`, but covering the UI is ugly — P0 can setBounds offscreen or tiny first, just to verify the CDP chain; T7 positions it properly. Confirm in real testing whether headless (no window attach) can captureScreenshot; if not, attach + offscreen bounds.

## 4. CDP vs DevTools conflict

- A single webContents allows only one debugger. Controlled views do not open DevTools by default. An attach failure (already occupied) → structured `execution_error`, no crash.

## 5. Verification points (T5)

- Unit tests (`browserView/*` pure logic, fake webContents/debugger stubs):
  - `browserCommandExecutor` navigate → calls loadURL (allowlist pass); javascript:/file: → navigation_blocked without calling loadURL.
  - screenshot → calls CDP `Page.captureScreenshot`, returns a base64 image.
  - getState → reads getters and assembles state.
  - Unimplemented method → capability_unsupported.
  - CDP exception → execution_error.
  - `browserViewManager` ensureView idempotent (same key reuses), destroyView detach+close.
- typecheck：main tsconfig（WebContentsView/Debugger API）。
- Real device (verified together with T6 P0): desktop starts, agent triggers navigate+screenshot, main logs show CDP attach + captureScreenshot, and a non-empty PNG returns.

## 6. Boundaries
- The executor lives only in main (exclusive WebContentsView+CDP). host/agent do not touch Electron.
- P0 is single tab (key=sessionId); multi-tab lifecycle is T9.
