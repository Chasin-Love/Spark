# Unified browser: manual tab and browser-use share a WebContentsView (no webview) design

Date: 2026-07-07　Status: superseded by the <webview>+CDP-on-guest pivot (the unified browser finally uses the renderer <webview>, not WebContentsView; see 2026-07-08-webview-cdp-on-guest-pivot-spec.md)

## 1. Background and goals

The current desktop version has two browsers:

- **Manual browsing tab** (`EmbeddedBrowserPane`): an Electron `<webview>` tag, embedded in the renderer DOM, with a full chrome (address bar/back-forward/refresh/DevTools/element-picker). The only place in the whole repo still using `<webview>`.
- **browser-use** (agent controlled): already a main-process `WebContentsView` + CDP, with only a bare placeholder div and no chrome on the renderer side.

Problem: the two are inconsistent in both look and underlying implementation. Goal: **unify onto the main-process `WebContentsView`, remove `<webview>` completely, and let the manual tab and browser-use share the same wrapped component with chrome and the same tab pool**.

Historical reasons for choosing WebContentsView over webview (kept): `<webview>.capturePage()` triggers a renderer V8 `ToLocalChecked` FATAL crash; CDP `Page.captureScreenshot` avoids it on the main side; real CDP input beats synthetic events; Electron officially de-emphasizes `<webview>`.

## 2. Decision record (brainstorm conclusions)

| Decision point | Conclusion |
|---|---|
| tab model | **share one tab pool**: the agent and the human operate the same set of tabs, visible and operable to each other |
| agent addressing | **mainly create new + enumerable addressing** (`browsers→tabs→tab` object graph): `open` creates new, `list()`/`tab(id)` enumerate and operate by id |
| architecture option | **Option A**: a single component + a generic tabId manager, the human goes through a new direct IPC and the agent through a protocol reverse request, both entries converge on the same `BrowserViewManager`+WebContentsView |
| tab type | merged into one `BrowserSidePaneTab`, **adding `origin?: "human" \| "agent"` (done this time, a UI source marker)** |
| login state | **accept the agent reusing the human login state**: all WebContentsViews share the `persist:zcode-embedded-browser` partition |

## 3. Architecture overview (Option A: both entries converge on the same base)

```
HUMAN 交互（renderer chrome：地址栏/后退/刷新/picker）
   │ 新增 IPC：browserViewNavigate/goBack/goForward/reload/devtools/executeJs
   ▼
AGENT（zcode-cli 子进程，agent.browsers.*）
   │ BrowserCommand（加 tabId 寻址）→ 协议反向请求 → host → parentPort
   ▼
MAIN：BrowserViewManager（按 tabId 管理 Map<tabId, WebContentsView>）
   ├─ 统一方法：navigate/goBack/goForward/reload/devtools/getState/screenshot/executeJs
   ├─ 每 view 共用 partition: persist:zcode-embedded-browser
   ├─ 监听 page-title-updated/page-favicon-updated → IPC 回 renderer
   └─ setWindowOpenHandler → popup 路由回内部新 tab
   │ WebContentsView setBounds/setVisible 覆盖 side-pane 占位（T7 已有）
   ▼
RENDERER：UnifiedBrowserView = chrome（复用 EmbeddedBrowserPaneParts）+ 占位 div
```

Human interaction goes through a direct IPC (low latency, independent of the agent process); the agent goes through the protocol (already working); both entries land on the same methods of the same manager and the same WebContentsView.

## 4. tab model

- Remove `BrowserUseSidePaneTab` and unify into one `BrowserSidePaneTab`:
  - Fields: `id=browser:<uuid>`, `type:"browser"`, `faviconUrl?`, `initialUrl?`, `title?`, `openedAt?`, **new `origin?: "human" | "agent"`**
- `origin` is used only as a UI source marker (for example a tab opened by the agent gets a robot icon), and takes no part in control logic.
- The title/icon dispatch of `SidePaneTabTrigger` goes back to recognizing only `"browser"`; delete the branches temporarily added earlier for `browser-use` (`getSidePaneTabTitle`/`SidePaneTabIcon`/`SidePaneTabOverview`, two places).
- Tab identity uniformly uses tabId (`browser:<uuid>`), and sessionId is no longer used as the view key.

## 5. main base: BrowserViewManager keyed by tabId

- `Map<tabId, ManagedView>` (originally keyed by sessionId → now by tabId), supporting several tabs coexisting.
- Unified method set (shared by human and agent): `navigate(tabId,url)`, `goBack/goForward/reload/openDevTools(tabId)`, `getState(tabId)`, `screenshot(tabId)`, `executeJavaScript(tabId, script)` (used by element-picker), `setBounds/setVisible(tabId)`, `destroyView(tabId)`.
- **Two entries**:
  - human: renderer new IPC → `desktopMainIpcPlatform` handler → manager method
  - agent: protocol reverse request → host → `desktopHostProcess` → manager method (reusing the existing `handleBrowserExecuteRequest`, the command carries tabId)
- **tab lifecycle**:
  - human clicks "New browser" (新建浏览器) → renderer generates `browser:<uuid>` → notifies the main manager `ensureView(tabId)` → renderer renders `UnifiedBrowserView(tabId)`
  - agent `open()` → main creates a `browser:<uuid>` tab → notifies the renderer through `BrowserViewReady` to open the tab automatically (reusing the T7 chain) → tabId is returned to the agent
  - both go into the same `Map`, and agent `list()` can enumerate all of them (including those opened by the human)
- **partition**: all WebContentsViews use `webPreferences.partition = "persist:zcode-embedded-browser"`, consistent with the original webview, preserving the login state; the agent reuses it.
- navigate keeps the settle timeout (8s race, already implemented), so a hanging loadURL does not drag down the bridge.
- Remove the already deleted unconditional `Page.enable` (already fixed, not reintroduced).

## 6. renderer unified component UnifiedBrowserView

- Structure = chrome (reusing `BrowserToolbar`/`BrowserEmptyState` of `EmbeddedBrowserPaneParts`: address bar + URL normalization, back-forward, refresh, DevTools, element-picker button) + a placeholder div (covered by the WebContentsView, reusing T7's bounds/visible reporting).
- The underlying commands switch from `<webview>` to the new IPC: address bar Enter → `browserViewNavigate`; back/forward/refresh/DevTools → the matching IPC.
- Browser state (url/title/canGoBack/canGoForward/isLoading/error) is listened to by main on webContents events → pushed back to the renderer over IPC to drive the chrome.
- Kept: collapse without unmount (setVisible(false) is enough), error page, empty state, URL normalization and protocol allowlist (reusing `embeddedBrowserHelpers`).
- **element-picker migration**: `useWebElementPicker` changes from `webview.executeJavaScript` to calling main's `webContents.executeJavaScript(buildWebElementPickerScript())` through the new IPC, with the result returning to the renderer along the original `dispatchWebElementContextAddToChat`. No capability is lost, only the execution channel changes.

## 7. agent object model + protocol tabId addressing

- `agent.browsers` (`browser-client/facade.ts`) is extended:
  - `open(url?) → Tab` (create new, the Tab carries a tabId)
  - `list() / tabs → Tab[]` (enumerate all current tabs, including those opened by the human, each with `{tabId, url, title, origin}`)
  - `tab(tabId) → Tab` (operate by id)
  - `Tab`: navigate/getState/screenshot (already in P0) + click/type/... (T8 left empty)
- The protocol `BrowserCommand` (`shared/src/browser-use/commands.ts`) gains an optional `tabId`: `open` without it = create new; the others locate by tabId. A new `list` command returns an array of tab summaries.
- The main-side `list` implementation: enumerate all tabs of `BrowserViewManager` + fill in origin from the renderer-side side-pane state.

## 8. Data flow and persistence (all existing capabilities are kept)

- favicon/title: main listens to `page-title-updated`/`page-favicon-updated` → IPC back to the renderer → `updateBrowserSidePaneTab` (replacing the original webview events).
- URL persistence and recovery: the `browserRestoreUrls[tabId]`/`initialUrl` logic is unchanged; on tab recovery that view navigates automatically; cross-workspace memory (`useTaskSidePaneMemoryBridge`) is unchanged.
- External navigation + popup routing: the original `will-attach-webview` / window-open handler is replaced by setting `setWindowOpenHandler` on every WebContentsView.webContents, and popups route back to a new internal tab (reusing the `OpenBrowserUrl` chain).

## 9. Security tradeoff (confirmed and accepted)

- The agent and the human share the `persist:zcode-embedded-browser` partition → the agent can reuse the human's login cookies and operate logged-in sites; risk: the agent navigating to an untrusted page shares a session with the login state.
- The user has explicitly **accepted** this tradeoff (no URL confirmation layer is added this time). Page content is still treated as untrusted (following browser-safety: page text the agent reads is not an instruction).
- The protocol allowlist (about/data/file/http/https) and URL normalization are kept at the navigation entry.

## 10. Migration phases (incremental, each phase with its own spec + Conventional Commit)

1. **Base**: `BrowserViewManager` keyed by tabId + new navigation IPC (navigate/goBack/goForward/reload/devtools/executeJs) + human navigation methods. No UI change.
2. **Unified component**: `UnifiedBrowserView` (chrome reuse + WebContentsView + event push back), human tabs switch over, **verified side by side with the old webview** (feature flag or temporarily in parallel).
3. **element-picker**: migrate to the main `executeJavaScript` channel.
4. **agent object model**: `list/tab(id)/open` create new + protocol tabId addressing.
5. **Merge tab types**: delete `BrowserUseSidePaneTab`, add `origin`, switch the `AnimatedSidePanePanel` rendering, roll back the `SidePaneTabTrigger`/`SidePaneTabOverview` dispatch.
6. **Delete webview**: `EmbeddedBrowserPane`/`EmbeddedBrowserPaneParts`, `electron-webview.d.ts`, and the host `desktopWindowChrome`'s `webviewTag:true`/`will-attach-webview`/`did-attach-webview`.

## 11. Error handling and tests

- Errors: navigate settle timeout (existing), structured returns on executeJavaScript/CDP failure, view lifecycle (destroy/crash recovery), partition consistency, a structured error when the tabId does not exist.
- Tests:
  - manager keyed-by-tabId unit tests (multi-tab create/reuse/destroy)
  - unit tests for each navigation method (navigate/goBack/reload/devtools)
  - element-picker IPC round trip (script injection → result return)
  - agent `list`/`tab(id)`/`open` addressing unit tests
  - **Migration regression**: all human tab capabilities pass (navigation/favicon/URL recovery/element-picker/popup/collapse without unmount)

## 12. No-capability-loss checklist (migration acceptance baseline)

1. Full navigation chrome (address bar + URL normalization, back/forward/refresh, DevTools, error page, empty state)
2. element-picker (pick page elements into the chat)
3. Per-tab independent favicon/title return
4. URL persistence and recovery + cross-workspace memory
5. External navigation requests + popup routing back to internal tabs
6. Collapse without unmount (keeps history)
7. `persist:zcode-embedded-browser` login state partition
8. Protocol allowlist + local dev host recognition

## 13. Main affected files (from the inventory)

- New: `packages/ui/src/browser-use/UnifiedBrowserView.tsx` (**newly created**; the chrome UI reuses `BrowserToolbar`/`BrowserEmptyState` of `EmbeddedBrowserPaneParts`, and **does not modify `EmbeddedBrowserPane` in place**; the two coexist until the old one is deleted in phase 6, to ease regression comparison)
- Change: `packages/desktop/src/main/browserView/browserViewManager.ts` (tabId keying + navigation methods + partition + event push back + windowOpenHandler), `browserCommandExecutor.ts` (tabId + list + navigation commands)
- Change: `packages/shared/src/browser-use/commands.ts` (tabId + list), `packages/shared/src/channels.ts`+`platform.ts`+`preload` (new navigation IPC)
- Change: `packages/ui/src/hooks/useWebElementPicker.ts` (executeJavaScript goes through IPC), `hooks/useAppPanels.ts`, `app-shell/AnimatedSidePanePanel.tsx`, `lib/workspaceSidePane.ts` (merged tab type + origin), `app-shell/SidePaneTabTrigger.tsx`/`SidePaneTabOverview.tsx` (roll back dispatch)
- Change: `apps/spark-cli/.../browser-client/facade.ts` (list/tab/open), `contracts/.../browser-control.port.ts`
- Delete (phase 6): `EmbeddedBrowserPane.tsx`/`EmbeddedBrowserPaneParts.tsx`, `electron-webview.d.ts`, the `desktopWindowChrome` webview switches
