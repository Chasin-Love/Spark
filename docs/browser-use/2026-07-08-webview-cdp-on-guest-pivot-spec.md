# Design: Switch the Built-in Browser to `<webview>` + CDP-on-guest (Abandon WebContentsView)

Date: 2026-07-08 Status: implemented (P1-P5 all landed, real-device end-to-end verification passed: both the human tab and the agent handshake got attachGuest cdp=true, navigate/snapshot ok)

## 1. Background

Earlier the built-in browser was migrated from `<webview>` to main's `WebContentsView`, on the grounds of "avoiding the V8 crash of `webview.capturePage()`". On review the premise does not hold:

- **`<webview>` + CDP-on-guest is entirely feasible**: main manages the guest through `webviewTag` + `will|did-attach-webview`, gets the guest webContents with `webContents.fromId`, then runs CDP commands such as `Page.captureScreenshot` through `webContents.debugger.attach`, with no need for `WebContentsView`/`BrowserView` (see the Spike evidence below).
- WebContentsView is a **window native layer that always composites above the renderer DOM** → menus/dropdowns/tooltips are covered when they hit the pane, and z-index cannot fix it (an inherent flaw). It also brings a pile of positioning bugs: manual setBounds/setVisible positioning, DPR/zoom conversion, "the second tab cannot open", etc.
- The crash of `webview.capturePage()` is a problem of **that method** only; taking screenshots with **CDP `Page.captureScreenshot`** avoids it. So the webview itself is fine, and we had confused "webview" with "the capturePage crash".

**Spike evidence** (`/tmp/webview-cdp-spike`, host.png as proof): renderer `<webview>` guest → main `debugger.attach("1.3")` → `Page.navigate`/`Page.captureScreenshot` all work; and a high z-index DOM menu **successfully covers** the webview content (it would be covered under WebContentsView).

**Goal**: switch the built-in browser back to `<webview>` rendering (composited in the DOM, coverable by the DOM), with control still through CDP (attached to the guest's `webContents.debugger`). This solves menu occlusion in one go and removes the manual positioning/zoom machinery.

## 2. Architecture

```
RENDERER (React UI)
  UnifiedBrowserView: chrome (address bar/back-forward/refresh/DevTools/picker) + <webview partition="persist:forge-embedded-browser">
    - the webview is positioned by DOM layout (no more setBounds/setVisible overlay)
    - on dom-ready getWebContentsId() → IPC reports { key, webContentsId } to main
    - webview events (did-navigate/page-title-updated/did-fail-load) drive local chrome state
        │ IPC: browserViewAttachGuest({ key, webContentsId })
        ▼
MAIN
  BrowserGuestManager (replaces BrowserViewManager): Map<key, { guest: WebContents, cdpAttached }>
    - attachGuest(key, webContentsId): guest = webContents.fromId(id); guest.debugger.attach("1.3"); store in the table
    - execute(key, command): toControlledView(guest) → executeBrowserCommandOnView (reused, zero change)
    - guest provides loadURL/getURL/getTitle/navigationHistory/reload/executeJavaScript/debugger — naturally matching the ControlledView interface
    - guest 'destroyed' / tab closed → detach + clear the table
  Host desktopWindowChrome: re-enable webviewTag + will/did-attach-webview (URL allow-list, popups routed back to internal tabs)
```

**Key insight**: the executor (`executeBrowserCommandOnView` + SNAPSHOT/RESOLVE scripts + CDP Input) acts on a `ControlledView` (`{ webContents:{loadURL/getURL/...executeJavaScript}, cdp:{send} }`). The webContents of WebContentsView and the webContents of a webview guest have **the same interface**, so the **executor is fully reused with zero change**, and only the data source of `toControlledView` changes from `WebContentsView.webContents` to the guest webContents.

## 3. Lifecycle of the Two Tab Sources

### human tab (opened actively by the renderer)

1. The user opens a tab → the renderer renders `<webview src=about:blank or initialUrl>`.
2. webview `dom-ready` → `getWebContentsId()` → IPC `browserViewAttachGuest({key=tab.id, webContentsId})`。
3. main `webContents.fromId` + `debugger.attach`, stored in the table.
4. Address bar navigation: the renderer directly `platform.browserViewNavigate({key,url})` → main → execute (CDP/loadURL on the guest). Or the human can also use renderer-side `webview.loadURL` (pick one; going uniformly through main execute is more consistent).

### agent tab (opened actively by the agent, the renderer has no webview yet) — needs a handshake

1. The agent `agent.browsers.open(url)` → protocol → host → main. main's table has no guest for that session.
2. main sends `BrowserViewReady({sessionId})` to have the renderer **open a browser-use tab + attach a webview** (reusing the existing auto-open-tab chain).
3. The renderer webview dom-ready → reports the guest id → main attachGuest.
4. Only then can main execute commands on that guest. **Handling during the handshake**: if there is no attached guest for that key yet, main's execute waits for its attach (pending, with a timeout, such as 10s) and then executes; on timeout it returns a structured error. (The webview attach lifecycle is itself asynchronous.)

## 4. Reuse / Change / Delete List

**Reuse (control plane, almost untouched)**

- `browserCommandExecutor.ts` (executeBrowserCommandOnView + SNAPSHOT_SCRIPT + RESOLVE + CDP Input + Page.captureScreenshot + settleNavigation) — zero change.
- Protocol `BrowserCommand`/`tabId`/`list`/result, agent object model/facade/documentation, node_repl top-level persistence, element-picker (executeJs goes through the guest).
- New chrome: the chrome part of `UnifiedBrowserView` (BrowserToolbar/BrowserEmptyState), `embeddedBrowserHelpers`.

**Change**

- `UnifiedBrowserView.tsx`: placeholder div → `<webview>`; remove the bounds/visible reporting; add dom-ready→report guestId, webview events driving chrome, address bar/buttons going through navigation.
- main: `BrowserViewManager` → `BrowserGuestManager` (attachGuest / execute (reusing executeBrowserCommandOnView) / detach / list / handshake pending). The `toControlledView` data source changes to the guest webContents.
- New IPC `browserViewAttachGuest({key, webContentsId})` (renderer→main).
- `desktopWindowChrome`: re-enable `webviewTag` + `will/did-attach-webview` (URL allow-list + popups routed back to internal tabs).
- AnimatedSidePanePanel: both human/agent branches render the new webview version of UnifiedBrowserView.

**Delete (the WebContentsView positioning machinery)**

- `browserViewSetBounds`/`browserViewSetVisible` IPC + renderer reporting + manager setBounds/setVisible/ensureView(addChildView) + `browserViewBounds.ts` (rectToViewBounds/sameBounds).
- The zoom conversion of preload setBounds (the `webFrame.getZoomFactor()` part).
- The diff-effect reclaim of `browserViewLifecycle.ts` (now reclaimed naturally by webview unmount + guest 'destroyed').
- `browserViewManager.ts` (replaced by BrowserGuestManager).

## 5. Migration Phases (each phase gets its own spec/commit, spec first then code)

- **P1 main guest foundation**: `BrowserGuestManager` (attachGuest + execute reusing the executor + detach + handshake pending) + `browserViewAttachGuest` IPC + restoring the host webviewTag/will|did-attach-webview. Unit tests: after attach, execute goes through the guest; when not attached, pending/timeout.
- **P2 renderer webview component**: `UnifiedBrowserView` changes to `<webview>` + dom-ready reports guestId + webview events drive chrome + navigation buttons. Switch the human tab over, and verify on a real device that menus are no longer covered + navigation/screenshot/element-picker.
- **P3 agent handshake**: agent open → BrowserViewReady → the renderer opens a webview tab → reports guestId → main attach → completes pending commands. Verify agent open→snapshot→click on a real device.
- **P4 delete the WebContentsView positioning assets**: clean up setBounds/setVisible/bounds/zoom conversion/diff-effect/browserViewManager.
- **P5 regression**: run menu occlusion, multiple tabs, zoom, resize, element-picker and the full agent chain on a real device.

## 6. Risks

- **Async nature of the agent handshake**: main must wait for the renderer to build the webview and report the guestId before executing the first command. Mitigation: pending + timeout + clear error; the human tab has no such problem (the webview is there first).
- **guestId timing**: getWebContentsId before dom-ready may be invalid; use the dom-ready event as the reference. After a webview crash/reload the guestId changes → re-attach is needed (listen to destroyed/did-attach).
- **CDP attach conflict**: only one debugger is allowed per guest; opening DevTools occupies it → attach failure needs structured handling.
- **`<webview>` is officially discouraged long term**: but Electron 41 still supports it, and it is the approach that lets page content take part in DOM compositing and be covered by menus; accepted.
- **partition login state**: the webview explicitly uses `partition="persist:forge-embedded-browser"`, same as before.

## 7. Popup / New Tab Creation-Time Contract (2026-07-20 addendum)

When a web page requests a new page via `<a target="_blank">`, `window.open()` or `form target="_blank"`, it must be intercepted by main's `setWindowOpenHandler`, protocol-checked, and routed to a Spark internal Browser tab; it must not be silently swallowed, and Electron must not be allowed to create a `BrowserWindow` detached from Spark.

`allowpopups` is a **creation-time capability** of an Electron guest and must be output as an attribute when React creates the `<webview>` DOM node. Adding it afterward in a ref, effect, `dom-ready` or `did-attach-webview` is forbidden: at those stages the guest is already attached, and although the host DOM eventually shows the attribute, Chromium still swallows the new-window request at an earlier popup permission boundary, and main's `setWindowOpenHandler` never receives the event. `will-attach-webview` continues to handle security hardening and re-fixing parameters, but cannot replace the renderer's creation-time declaration.

The timing is as follows:

```text
React creates the <webview allowpopups=""> node
  -> Electron creates/attaches the guest (the popup capability is frozen at this point)
  -> main did-attach-webview installs setWindowOpenHandler
  -> the page clicks target=_blank
  -> the handler validates http/https and sends OpenBrowserUrl
  -> the renderer creates and activates a Browser tab in the currently visible workspace
```

Regression baseline:

- The renderer static creation marker must include `allowpopups`, not only assert the final DOM after mount;
- The main handler unit tests continue to cover internal tab, system browser modifier and illegal protocol;
- Electron real device/CDP clicks `target="_blank"` with a real guest, verifying the webview target count goes from 1 to 2, and the new target URL equals the requested URL.
