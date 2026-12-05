# Browser-Use CDP + node_repl master spec (rework)

> Status: implemented (node_repl/protocol/interaction surface all landed; the browser base was replaced by the <webview>+CDP-on-guest pivot instead of WebContentsView).
> Current sources of truth: `2026-07-13-node-repl-mcp-runtime-spec.md` and `browser-use-plugin-runtime-boundary.md`. This document is kept as the master spec of the rework phase; historical statements involving `WebContentsView` defer to the current-facts docs.
> Branch: `feat/browser-use-cdp` (created from staging).
> Supersedes: the "single MCP tool + renderer webview + executeJavaScript" plan of the `feat/in-app-browser-use` branch (archived as reference/rollback point).
> Component-level specs (written before each task lands): `2026-07-07-node-repl-engine-spec.md`, `-node-repl-tools-spec.md`, `-browser-control-protocol-spec.md`, `-browser-cdp-view-spec.md`, `-browser-client-lib-spec.md`.

## 1. Target shape

Three dimensions:

1. **Tool surface = node_repl (Code-Act)**: the model calls no discrete tools, but writes JS in a **persistent Node REPL** to execute; the REPL injects the `agent.browsers.*` object graph, with variables kept across calls. The tools are three: `js`/`js_reset`/`js_add_node_module_dir` (currently exposed via the node_repl MCP as `mcp__node_repl__js*`).
2. **Browser base = renderer `<webview>` guest + main-process CDP attach**. The early target was a main-process `WebContentsView`; the current implementation pivoted to a `<webview>` guest, with main only managing the guest webContents and CDP.
3. **Control means = CDP** (`webContents.debugger`): real input `Input.dispatchMouseEvent`/`dispatchKeyEvent`, `Page.captureScreenshot`, page-script snapshots, and state reads.

Non-goals (not in P0): real browsers (extension backend), multi-tab concurrency, the full cua/dom_cua/playwright escape hatches (skeletons keep throwing), UI visibility (headless first).

## 2. Why this way (key design rationale)

- **node_repl is a runtime core primitive, not part of the browser-use plugin**. The browser-use plugin only provides the `browser-client.mjs` library, relying on the SKILL to instruct the model to use the existing REPL `import setupBrowserRuntime` to inject `agent.browsers`. So build the **general persistent REPL tool** first, then layer the **browser-client library** on top. The two are decoupled: node_repl works without a browser.
- **The old plan's renderer `capturePage` triggers a V8 `Empty MaybeLocal (ToLocalChecked)` native FATAL** (measured crash). CDP `Page.captureScreenshot` executes on the main side, avoiding it at the root. This is one of the direct motivations for switching to CDP.
- **Current Electron base**: the renderer `<webview>` owns display and lifecycle, main attaches the guest via `webContents.fromId(webContentsId)`, and executes CDP commands with `WebContents.debugger.sendCommand`.

## 3. Layered architecture (4 process boundaries)

```
AGENT (zcode-cli child process, stdio NDJSON Spark Protocol)
  node_repl: one persistent vm.Context per session (sandbox === globalThis, kept across calls)
             + nodeRepl.write sink + dynamic import() + require
  browser-client library: setupBrowserRuntime({globals,execute}) → agent.browsers.*
                     each async method → build a BrowserCommand → BrowserControlPort.execute(cmd)
  BrowserControlPort = ProtocolBrowserControlBroker
                     → context.requestClient("interaction/browserExecute", {command})
        │ stdio JSON-RPC reverse request (server→client request)
HOST (utilityProcess, business services)
  sparkAgentService.client.onRequest: case "interaction/browserExecute"
        validate → BrowserControlMainBridge.execute() → respondResult/respondError
        (pure RPC relay: no emitSessionEvent, no UI, unlike permission requests)
        │ parentPort (MessagePortMain, correlated by requestId)
MAIN (Electron main process)
  desktopHostProcess child.on("message"): case BrowserExecuteRequest
  BrowserGuestManager: manages renderer <webview> guest webContents by sessionId/tabId
  browserCommandExecutor: dispatches by command.method
  CDP: guest.webContents.debugger attach/sendCommand
        navigate→loadURL / screenshot→Page.captureScreenshot / snapshot→page-script snapshot
        click/type/press/scroll/hover/drag→Input.* / page-script assisted locating
        │ renderer reports webContentsId on dom-ready
RENDERER (UI)
  side-pane browser tab renders the <webview>; unloading the tab releases the guest
```

**Responsibility discipline**: the agent only expresses intent and never touches the base; the host is a pure RPC relay; main exclusively owns guest attach and CDP; the renderer only handles `<webview>` display and guest-id reporting.

## 4. Core chain (P0 headless)

The model executes in the REPL:
```js
nodeRepl.write(await agent.browsers.documentation());
const tab = await agent.browsers.open("https://example.com");
const shot = await tab.screenshot();
await nodeRepl.emitImage({ base64: shot.image.base64, mimeType: shot.image.mimeType });
```
Chain: `js` tool → NodeReplSession.run → `agent.browsers.open` → BrowserCommand{navigate} → BrowserControlPort → requestClient → host router → parentPort → main BrowserGuestManager(loadURL) → back; a screenshot then takes the same trip to the guest CDP `Page.captureScreenshot`.

## 5. Single-source contracts (drift prevention)

`BrowserCommand` (a discriminated union) is the single truth in three places: the agent browser-client constructs it, protocol params carry it, and the main executor consumes it. The migration reuses the old branch's `browserCommandSchema` from `shared/src/browser-use/commands.ts` (the P0 core subset: navigate/snapshot/click/type/screenshot/getState). Drift is prevented with bidirectional round-trip unit tests plus keep-in-sync comments.

## 6. Tasks and verification

See the plan (T0-T6 are P0, T7-T11 are P1). Each task writes its component spec first, then codes, with its own Conventional Commit.

- **T1/T2 verification**: `pnpm --filter @spark/core test` + `@spark/contracts`; pure REPL semantics (globalThis persistence / reset clearing / top-level await / dynamic import / write collection / AbortSignal) unit tests all green.
- **P0 end-to-end**: with desktop up (feature flag on) → the agent session model writes the js above → assert the main WebContentsView actually navigates and returns a non-empty PNG base64; capture main logs confirming CDP attach + `Page.captureScreenshot`.
- **Closeout**: `pnpm typecheck` (including desktop renderer/main/preload standalone tsc) + `pnpm lint`.

## 7. Risks (see the plan)

vm is not a security sandbox (same privileges as bash, kept from crashing the process by the permission gate + try/catch structure); latency across 4 processes (coarse-grained commands + snapshots carrying refs for batched decisions); CDP attach conflicting with DevTools; renderer `<webview>` guest handshake timing (execute waits for attach, returning `backend_unavailable` on timeout); contract drift (single zod + round-trip tests); pure CLI/remote-control with no main (port/bridge default reports "browser unavailable" structurally without crashing the REPL).
