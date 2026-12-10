# Browser Use Phase 1 Spec

> Status: historical phase spec. The runtime start/stop boundary follows `browser-use-plugin-runtime-boundary.md`, and the Node REPL
> carrier follows `2026-07-13-node-repl-mcp-runtime-spec.md`; the Phase 1 scope below is kept, but examples are updated to the current
> `globalThis.browser + list → match → get` guidance to avoid being mistaken for current operating instructions.

## Background

Phase 1 treated browser use as a capability wholly controlled by the official `browser` plugin. The current implementation has decoupled host
`node_repl` registration from the `agent.browsers` bridge: disabling the plugin only turns off the skill/browser runtime feature, and when the package is still discovered the
host REPL keeps existing. The phase-one goal is, without changing the plugin manifest schema, to converge API self-description, REPL
metadata, Browser facade semantics and the backend/tab object model into a unified SDK shape.

## Scope

1. Documentation manifest-ization: the official `browser` plugin provides `docs/api.json`, `docs/documents.json` and companion markdown. Core no longer maintains large hardcoded API docs, instead generating `agent.browsers.documentation()` from the enabled official plugin asset.
2. REPL metadata completion: the `js` input accepts `timeout_ms` and `title`; the REPL exposes `nodeRepl.requestMeta` and `nodeRepl.setResponseMeta(meta)`, and passes `responseMeta` back to the tool output.
3. Direct-return facade wrapper: the underlying layer keeps using `BrowserCommandResult` and `BrowserCommand`; the outer SDK returns the payload directly on success and throws `BrowserCommandError` on failure; `tab.raw.*` keeps the raw result channel.
4. Explicit backend and tabs model: `agent.browsers.get("iab")`, `getDefault()` and `getForUrl(url)` return a `Browser`; `Browser.tabs` provides the basic `list()`, `selected()`, `get(id)`, `new()` capabilities. Phase one only supports `iab`, with no Chrome backend.

## Non-goals

- Do not change the `.zcode-plugin/plugin.json` schema.
- Do not add Chrome / external browser support.
- Do not change the core `BrowserCommandResult` structure of the desktop browser command protocol.
- Do not finish the UI's display consumption of `responseMeta` in phase one; only provide the metadata chain.

## Design

### Plugin Documentation Assets

The official browser-use plugin adds:

- `docs/api.json`: declares backends, objects, methods, return semantics and error semantics.
- `docs/documents.json`: declares the markdown documents the documentation needs to concatenate.
- `docs/*.md`: workflows, security rules, screenshot/image return notes.

When bootstrap resolves the official `browser-use@zcode-plugins-official` plugin, it passes `rootPath/docs` through to core as an internal runtime feature. This field is Spark-internal runtime config, not part of the plugin schema.

### REPL Metadata

`js` input:

- `code: string`
- `timeout_ms?: number`: call timeout field; the executor also accepts the legacy `timeout`.
- `title?: string`: short title for this call, going into `nodeRepl.requestMeta.title`.

REPL globals:

- `nodeRepl.requestMeta`: contains `toolCallId`, `traceId`, `turnId`, `sessionId`, `workingDirectory`, `workspaceRoot`, `title`.
- `nodeRepl.setResponseMeta(meta)`: shallow-merges a JSON-like object, surfaced in the tool output as `responseMeta`.
- `nodeRepl.cwd/homeDir/tmpDir`: fills in common REPL environment metadata.

### SDK Semantics

`Tab`'s public methods use direct return:

- action kind: `goto/navigate/back/forward/reload/click/type/press/scroll/hover/select/check/drag/close/handleDialog` return `void` on success.
- observation kind: `snapshot()` returns `BrowserSnapshot`, `getState()` returns `BrowserPageState`, `screenshot()` returns `Uint8Array`, `evaluate()` returns `unknown`, `elementInfo()` returns the element or `undefined`, `getDialog()` returns the dialog or `null`.
- On failure they throw `BrowserCommandError`, whose error object carries `code`, `command`, `result`.

`tab.raw.*` keeps the old `BrowserCommandResult` return values for troubleshooting and low-level integration.

### Backend / Tabs Model

Phase-one object model:

```ts
globalThis.browser = await agent.browsers.getDefault();
globalThis.controlledTabs = await browser.tabs.list();
controlledTabs;
```

After the model inspects the full list, it binds the target in the next cell with the verified stable id:

```ts
const matching = controlledTabs.filter((info) => info.url === "https://example.com/");
if (matching.length !== 1) throw new Error("Expected exactly one matching tab");
globalThis.tab = await browser.tabs.get(matching[0].id);
await tab.playwright.domSnapshot();
```

Compatibility entries:

- `agent.browsers.open(url?)` is kept as a convenience entry.
- `agent.browsers.current()` is kept as the current visible tab convenience entry.
- `agent.browsers.tab(tabId)` is kept as the bind-tab convenience entry.
- `agent.browsers.list()` is adjusted to the backend list; the tab list uses `browser.tabs.list()` or `agent.browsers.listTabs()`.

## Verification

- Unit test coverage:
  - the runtime feature carries out `browserDocumentationRoot`.
  - documentation is generated from the plugin docs manifest, returning the built-in minimal fallback when missing.
  - facade direct return / throw / raw result。
  - the `Browser.tabs` basic model.
  - `nodeRepl.requestMeta`、`setResponseMeta`、`timeout_ms` schema。
- Must run `pnpm typecheck` and `pnpm lint`.
