# Builtin document plugin viewer panels spec: documents / pdf / presentations / spreadsheets 0.2.0

> Date: 2026-10-15
> Status: implemented; real-device desktop verification still pending
> Related: the plugin repo's test marketplace has published the same-named plugins at 0.2.0 (with viewer panels); this change folds the panels into the builtin plugins shipped with the app.

## 1. Background and decisions

The four document plugins are builtin plugins shipped with the app (`spark-plugins-official`), with plugin IDs `<name>@spark-plugins-official`. If the plugin repo's CDN catalog publishes same-named entries, the merged catalog shows the CDN entry, but at runtime discovery the builtin copy loads first, a marketplace install with the same ID is ignored as a duplicate, and builtin plugins do not participate in marketplace updates. So the viewer panels cannot be published separately from the plugin repo; they must ship with a builtin plugin upgrade.

Decisions:

- All four plugins move to 0.2.0 together, adding one viewer skill (`docx-viewer`, `pdf-viewer`, `pptx-viewer`, `xlsx-viewer`), one stdio MCP server, and one `availability: "session"` UI surface on top of the existing production skills.
- The panel implementation lives in the shared package `@spark/office-runtime` (`apps/spark-cli/packages/office-runtime`). Each plugin declares its panel title and formats in the `office` field of package.json; its `build` script calls `../office-runtime/scripts/build.mjs`, which bundles only that format's parser and viewer.
- `read_document` and `search_document` serve the discussion in the panel: the positions they return are the anchors the panel uses and can be handed straight to `show_in_viewer`; PDF text and the panel text layer go through the same normalization (§6.3) and can be highlighted as a `quote`. Excel is the exception: a formula with no cached result has no value in the server text, while the panel computes and displays it (see the `xlsx-viewer` skill). Tool descriptions state this purpose, require `open_document` first, and point extraction and processing outside the panel to the same format's production skill (`docx` / `xlsx` / `pptx` / `pdf`). The server does not check whether a file is already open in a panel: unopened workspace files are readable as usual, and environments without a panel (see each viewer skill) rely on this.
- The production skills, the visual-review Agent, and the license (Apache-2.0) are unchanged; the panel and server code is written into `dist/LICENSE` under office-runtime's MIT license.

## 2. Build and artifacts

```text
apps/spark-cli/packages/<name>-plugin/package.json  -- office.title / office.kinds
                | pnpm --filter @spark/<name>-plugin build
                v
office-runtime/scripts/build.mjs (plugin name taken from .forge-plugin/plugin.json)
                v
<name>-plugin/dist/
  server.mjs                 MCP server, fully bundled by esbuild, reads no node_modules at runtime
  ui/panel.html, assets.json panel entry and the chunked script manifest
  ui/bundle-*.txt ...        panel scripts, pdf.js / xlsx resources
  LICENSE, THIRD_PARTY_NOTICES.txt
```

- The plugin name must come from the manifest: it is the MCP server name, the surface id, and the `ui://<name>/` prefix, while the builtin package directory names carry a `-plugin` suffix.
- `dist/` is not committed (`apps/spark-cli/.gitignore`). Turbo's plugin `build` depends on office-runtime's `build` (type-check only), so office-runtime source changes invalidate all four plugins' build caches.
- Viewer dependencies (pdfjs-dist, docx-preview, pptx-renderer, react-xlsx, exceljs, etc.) are declared as office-runtime devDependencies: they are bundled only at build time and not distributed as runtime npm dependencies; the licenses of the bundled parts are written into `dist/THIRD_PARTY_NOTICES.txt`. exceljs's streaming read/write dependencies (archiver, unzipper, tmp, fast-csv) are replaced with stub modules at build time and do not enter the artifact.

## 3. Required assets and version sources of truth

The single definition of artifact paths is office-runtime `contract.ts`'s `OFFICE_RUNTIME_OUTPUTS`: `dist/server.mjs`, `dist/ui/assets.json`, `dist/ui/panel.html`. The following lists must stay in sync:

| Location                                              | Content                                                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `bootstrap/src/app/official-plugin-definitions.ts`    | Version 0.2.1 (pdf 0.2.2, per each plugin's own declaration); `requiredSeedPaths` gains the viewer skill and `OFFICIAL_OFFICE_VIEWER_RUNTIME_PATHS` |
| `cli/scripts/sea-official-plugin-assets.mjs`          | Version 0.2.1 (pdf 0.2.2); `requiresRuntime: true`, `requiredRuntimePaths` are the panel artifacts                       |
| `desktop/scripts/prepare-agent-node-bundle.mjs`       | `requiresRuntime: true`, `runtimeBuildScript` points at the office-runtime build script                                  |
| `scripts/build-desktop-agent-cli.mjs`                 | The dev pipeline builds the four plugins and verifies `dist/server.mjs`                                                  |
| `server/src/remote/forgeAgentOfficialPluginAssets.ts` | The remote required assets gain the viewer skill and the panel artifacts                                                 |
| `docker/plugin-eval/Dockerfile`                       | The evaluation image builds the four plugins before staging                                                              |
| Each plugin's `package.json` / `.forge-plugin/plugin.json` | Version 0.2.1 (pdf 0.2.2); the MCP server declares `"isolation": "workspace"` (§8)                                   |

When a `requiredSeedPaths` entry is missing, seed only rejects that plugin and falls back to a usable old cache, without affecting other plugins; so a dev environment that has not built these will see the four plugins stuck on an old cache or missing, rather than all plugins failing.

The desktop bootstrap build path used to run `tsc` and then the build script for every runtime plugin; the document plugins have no tsconfig of their own, so `tsc` now runs only when a `tsconfig.json` exists in the plugin root.

## 4. Acceptance

- office-runtime: `typecheck`, `lint`, unit tests (parser, anchors, text, i18n, alignment, contract).
- The four plugins: after `build`, `smoke` (real stdio MCP: open, read, search, locate, out-of-bounds path rejection) and `test:e2e` (panel loaded in Chrome under the MCP Apps sandbox CSP, covering selection quoting, Agent locate, find, drawer, screenshot, dark-mode Chinese inline cards).
- Version and asset consistency: bootstrap `plugins.test.ts`, `build-sea.test.mjs`, desktop `runtime-asset-scripts.test.ts`, server `remoteDeploy.test.ts`.
- Pending: actually opening the four panels in Spark desktop (including remote workspaces); e2e does not cover the Electron sandbox itself.

## 5. Local files and window restore (2026-10-16)

- The empty state is a title, a description, an open-file button, and a format note. The button calls the system file picker and supports files outside the workspace; canceling does not change the page.
- Files are imported in 4 MiB chunks to `.spark/document-imports/<uuid>/<filename>`, keeping the 100 MiB cap. Preview and the Agent reference the copy; the original file is not modified, and arbitrary path reads are not opened up. Same-named files are stored independently.
- A manually created document window gets an instanceId, persisted with the tab. Ordinary plugin and tool-driven surfaces keep their original routing.
- The SHA-256 of the full workspace/session/plugin/server/resource/surface instance forms an opaque stateKey; the panel's localStorage saves the last successfully loaded path for that window, and does not restore from the server's global last document. Preview still works when storage is unavailable, but restore is not guaranteed.

```mermaid
flowchart LR
  A[New tab] --> B[New instanceId / empty state]
  B --> C[Pick a file and load it successfully]
  C --> D[Save the path under the stateKey]
  E[Return to the original session] --> F[Restore the original tab's instanceId]
  F --> D
  D --> G[Load the window's last file]
```

Official plugin entries are rebuilt from the builtin raw manifest, keeping the real entry and its parameters and repairing bad caches; HTTP/SSE is not validated as stdio. The service exports main and starts itself only when executed directly. The confirm-send dialog and the selection-question popover use compact spacing, an input area, and a unified border, keeping send, cancel, and keyboard behavior.

### Scenario and coverage matrix

| Scenario                                                    | Coverage location                                 | Boundary                                           |
| ----------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------- |
| Cache entry repair, parameter retention, HTTP config        | bootstrap/tests/official-plugin-runtime.test.ts   | Unit test                                          |
| Chunk ordering, rejection of incomplete, same-name isolation, cancel cleanup | office-runtime/src/adapters/files.test.ts | Unit test                               |
| New-window isolation, serialization scope stability, session isolation | packages/ui/src/plugin-ui/contract.test.ts | Unit test                              |
| Local import, reload restore, new-window empty state        | The documents branch of office-runtime/scripts/e2e.mjs | Browser AppBridge + real MCP, not Electron E2E |
| PDF/PPT native file picking, two PDF windows in one session | Manual acceptance on a macOS dev instance         | Verified; cross-session, remote workspace, Windows/Linux pending |
| Compact popover and confirm dialog                          | Existing interaction regression and manual check  | Dual-theme and phone-remote visual acceptance pending |

## 6. CJK text in PDF

Conventions of the PDF panel (`office-runtime/ui/viewers/PdfView.tsx`, pdf.js 5.4.296) for Chinese/Japanese/Korean (CJK) text. Ships with pdf plugin 0.2.1: the version bump moves installed users to a new cache directory instead of reusing 0.2.0's old panel artifacts (the other three document plugins stay on 0.2.0). Embedded fonts are loaded directly by pdf.js and do not go through the font chain below; this section only handles **unembedded fonts** and **text extraction**.

### 6.1 Font chain for unembedded fonts

For unembedded fonts, pdf.js only looks for a same-named system font by font name, and falls back to generic `serif` / `sans-serif` when not found, so SimSun is often drawn as a hei-style face; when the font name is a multi-byte encoding like GBK (e.g. `/#CB#CE#CC#E5` = SimSun) pdf.js gives up substitution entirely. The panel takes over the font chain where pdf.js sets the canvas font:

```text
PDF font (unembedded) -- name (decoded from GBK / Big5 / Shift-JIS / EUC-KR) + pdf.js's Serif flag
        | classified by ui/cjkFonts.ts
        v
Script sc | tc | jp | kr (default sc) x typeface serif | sans | kai | fang (the Serif flag when the name is unrecognized)
        v
canvas font = <pdf.js's original font chain (minus the trailing generic family)>, "forge-cjk-<script>-<typeface>",
              ["forge-cjk-<script>-serif" (for kai / fang)], ["forge-cjk-fallback"], <generic family>
```

- `forge-cjk-*` entries are `FontFace`s registered by the panel: their sources are `local()` lists of common same-class fonts on the three platforms (macOS Songti SC / PingFang / Kaiti SC…, Windows SimSun / Microsoft YaHei / KaiTi…, Linux Noto / Source Han / WenQuanYi…), and `unicode-range` covers only CJK characters and full-width punctuation, so Latin fallback is unchanged.
- The panel loads all `forge-cjk-*` before opening a document (`local()` lookups, no downloads). pdf.js's original font chain goes first: when the system really has the same-named font (such as SimSun on Windows), it is still used.
- This only affects fonts pdf.js marks as missing a font file (`missingFile`); Type 3 and embedded fonts are unchanged.
- Implementation: at build time an esbuild plugin rewrites the one line in pdf.js's canvas `setFont` that computes the font chain (the build fails if the source line is not found), calling `pdfTypeface` from `ui/cjkFonts.ts`.

### 6.2 Builtin fallback font

When the system has no CJK font at all (every `forge-cjk-*` fails to load, common on minimal Linux), the panel loads the Noto Sans SC 400 shipped with the plugin (Fontsource 5.3.1, OFL-1.1, split by unicode-range into 97 slices, about 2.4 MiB, covering 99.5% of GB2312) before opening the first PDF, registered as `forge-cjk-fallback`, placed before the generic family in the font chain. Canvas drawing does not wait for fonts, so the fallback font must be ready before the first draw, rather than loaded afterwards and redrawn. It loads at most once per panel lifetime; a machine with any system CJK font never loads it. Font files are read as `ui://pdf/assets/fonts/*.woff2` resources, with the manifest `ui://pdf/assets/cjk-fallback.json`; only the pdf plugin's build produces them.

### 6.3 Text extraction normalization

PDFs printed by Chrome / Skia often write some han characters' ToUnicode as radical compatibility characters (文→⽂ U+2F42, 黄→⻩ U+2EE9): the picture is correct but copy, find, and quoting are all wrong. Server parsing (`read_document`, `search_document`), the panel text layer, and find all go through `normalizeCjkCompat` in `src/domain/cjk.ts`: Kangxi radicals (U+2F00–2FD5) by NFKC, radical supplement (U+2E80–2EF3) by Unicode 16.0 `EquivalentUnifiedIdeograph.txt`, keeping only the 100 entries whose equivalent is in the BMP (the other 14 are component characters in extension planes and are not replaced). No blanket NFKC (it would turn full-width punctuation half-width). Both before and after replacement the character is one UTF-16 unit.

### 6.4 pdf.js resources

The panel resource whitelist now allows `pdfjs/wasm/*.wasm` (openjpeg decodes JPEG 2000 images, qcms handles ICC colors); these were previously rejected, which made those two kinds of content undecodable.

### 6.5 Acceptance

- Unit tests: font classification and font chain (`ui/cjkFonts.test.ts`), radical normalization (`src/domain/cjk.test.ts`), extraction and search on `fixtures/cjk.pdf` (`parse.test.ts`), resource whitelist (`src/adapters/assets.test.ts`).
- pdf plugin `test:e2e`: open `docs/cjk.pdf`, assert the `forge-cjk-*` fonts are loaded before drawing and that locating and find hit the normalized quote; on a separate page make every `local()` lookup fail, assert only `forge-cjk-fallback` was registered, and keep a screenshot; `smoke` reads the wasm and fallback font resources.
- Pending: manual verification on real Windows / Linux machines and in an environment with no CJK fonts.

## 7. Review closeout: privacy, views, and the import lifecycle

- The host only hands down the SHA-256 restore key of the full scope, never a path or sessionId. Window restore and recent files share a window-level cache keeping at most 128 recently used windows; beyond that the oldest window returns to the empty state.
- report_view carries a viewId, saved per window by DocumentOwner. get_view may name a viewId; with multiple windows and none named, it returns the window list with an ambiguity hint, never picking the last reporter. Views are released when a page leaves normally; a stale view from an abnormal exit causes at most a conservative ambiguity hint, never a crossed answer. Agent locate keeps opening a dedicated surface, and the tool text says so.
- Imports are managed serially by the server; before admitting a new import, stale unfinished imports with no data for over 10 minutes are cleaned up. Server startup only sweeps expired `.partial` files, keeping finished products and recent imports from other processes. Concurrent begins do not break the 4-slot per-session cap (§8.2); failure and exit cleanup produce no unhandled rejections. Resource expiry is only for reclamation, not for deciding page sync order.
- Coverage: restore-key privacy, window cache cap and isolation, multi-view ambiguity, concurrency cap, timeout reclamation, startup sweep, and finished-copy retention.

## 8. Workspace-shared server

Each document plugin runs only one MCP server process per workspace, shared by all sessions of that workspace (four plugins means four processes per workspace); previously each session started its own. Panels, tools, and interactions are unchanged.

### 8.1 Host

- A plugin manifest's stdio / http MCP server may declare `"isolation": "workspace"`. Plugin MCP resolution (`adapters/src/plugins/mcp.ts`) passes this field through only for official marketplace (`spark-plugins-official`) plugins; declarations from other plugins are ignored and keep session isolation (`docs/mcp-platform-boundary.md`).
- The connection pool follows node_repl's sharing rules: keyed by server name + workspaceKey + resolved config (`adapters/src/mcp/pool.ts`); each session holds one lease, and after the last lease is released the server closes under the existing grace. Sessions with a different `${SPARK_PROJECT_DIR}` have different configs and still start their own.
- Official plugin runtime manifest rewriting (`official-plugin-runtime.ts`) preserves `isolation`.
- The four plugins bump version (0.2.1, pdf 0.2.2): the old `dist/server.mjs` in the same-version cache directory does not distinguish sessions and must not be shared under the new manifest.

### 8.2 Server state partitioned by session

The host writes `_meta.session_id` on every `tools/call`: an Agent call comes from the session executing the tool, a panel call (`mcp/uiCallTool`) from the session the panel belongs to (`mcpRequestMeta` in `adapters/src/mcp/index.ts`). Calls from subagents and workflow sub-agents additionally carry `_meta.root_session_id`, the top-level session that spawned them (the trace context's `rootSessionId`, written at spawn and inherited down the child trace). The server partitions state by `root_session_id ?? session_id`, so a subagent and its parent session's panels share the same viewing state, consistent with the pre-change same-process behavior. Session is only used to partition viewing state, never as an authorization basis: the host is the only caller, and a panel cannot fill in `_meta` itself.

```text
session 1 Agent -- open_document(a) --+  _meta.session_id = s1
session 1 panel -- load / report_view -+
                                     +--> shared server -- DocumentOwner
session 2 Agent -- open_document(b) --+                    +- parse cache (shared, by path + size/mtime)
session 2 panel -- load / report_view -+  session_id = s2  +- s1: current, views, revealSeq, file handles
                                                           +- s2: current, views, revealSeq, file handles
File chunks (resources/read) carry no session: looked up by the unguessable token issued by load_document
```

| State                                        | Ownership                                                                                                |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Parse cache                                  | Shared across the whole server, capped at 6 documents                                                    |
| `current` (get_viewer), reveal sequence      | Per session                                                                                              |
| View reporting (report_view / get_view / release) | Per session; get_view lists only this session's windows                                               |
| File handles                                 | At most 4 per session; beyond that this session's oldest is evicted; the panel releases on reading the last chunk; tokens are globally unique, chunks looked up by token |
| Imports                                      | 4 slots per session (§7's cap and reclamation rules are now counted per session)                          |

- Without a `session_id` (old host, smoke / e2e started directly over stdio), calls fall into one default session, behaving like the pre-change single-session process.
- The server never hears about session shutdown: session state keeps at most 32 entries by recency, evicting the least recently used session and its handles; no timeout reclamation. An evicted session that calls again starts from empty state, and the panel reloads per §5's window restore.
- File handles exist only to hand bytes to the panel: the panel reads all chunks in order right after `load_document` and keeps the bytes itself; the server deletes the handle as soon as it hands out the last chunk. Resident bytes therefore depend only on in-flight loads, not on the number of historical sessions; if a panel vanishes mid-read, the handle is reclaimed by this session's 4-handle cap or by session eviction.
- If the owning session is evicted while `load_document` is parsing, no handle is registered and the call returns `invalid_token`; the panel shows its existing reload entry.
- Import slots are counted per session: an import abandoned by one session takes no other session's slot; the 10-minute idle reclamation is unchanged.

### 8.3 Behavior changes

- A server crash affects the same panel of every session in that workspace; the next call reconnects via the connection pool, and the panel shows its existing error state and reload entry.
- The process lifetime extends with any session's lease in the workspace.

### 8.4 Coverage

| Scenario                                                        | Coverage location                                                                                                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Official plugins pass isolation through, non-official ignored   | adapters/tests/plugin-mcp-isolation.test.ts                                                                                                             |
| current / views / handle isolation across sessions, cache sharing, LRU eviction | office-runtime/src/app/sessions.test.ts                                                                                      |
| Tools take the session from `_meta.session_id`                  | office-runtime/src/adapters/server.test.ts (in-memory transport)                                                                                        |
| Two sessions sharing a real stdio server                        | office-runtime/scripts/smoke.mjs                                                                                                                        |
| Subagent calls carry root_session_id, server partitions by it   | adapters/tests/mcp.test.ts; office-runtime/src/adapters/server.test.ts                                                                                  |
| Handle released on reading the last chunk; a load mid-eviction registers no handle | office-runtime/src/app/sessions.test.ts                                                                                |
| Import slots counted per session                                | office-runtime/src/adapters/files.test.ts                                                                                                               |
| Real desktop with multiple sessions                             | Manual acceptance passed on a macOS dev instance (multiple sessions' `mcp.pool.lease.acquired` in the agent log point at the same `mcpTransportPid`); desktop E2E, Windows/Linux, remote workspace pending |

## 9. File-tree and file-link entries (host opens documents on the panel's behalf)

When desktop opens a `.xlsx` from the file tree, a file link, or another entry, the UI opens the
spreadsheets panel directly and has it load the target file, without the model. The product
boundary (entry scope, `.xlsm` / `.xls` keeping the Preview Pane, fallback semantics) is defined in
the entry-routing section of `docs/ui/office-file-preview.md`; this section only describes the
wiring between the host and the panel.

- The routing table is a UI-layer constant (extension -> `pluginId` + `surfaceId`), not a
  plugin-declared file-format registry; upgrade it to a manifest declaration when a second
  consumer appears, replacing only the data source then.
- Opening the panel reuses `openPluginUiSidePane`: one panel instance tab per file
  (`instanceId = file:<relative path>`); the same file dedupes by its deterministic tab id, and the
  tab title shows the file name. Each instance's position and selection are recorded separately by
  the server per `viewId` (§8.2); the session-level "current document" still follows the last
  `open_document`, and the host creates no new state.
- The host-driven load path reuses the panel's existing mechanisms throughout, with zero
  office-runtime changes:

```text
UI open entry (.xlsx, capability gate passed)
  | openPluginUiSidePane(surface tab) + record the pending path
  v
Subscribe to pluginUiPageRegistry and wait for the surface page's phase=running (fallback on timeout)
  v
Page.callPanelTool("open_document", { path })          <- via mcp/uiCallTool as the panel instance
  | success: structuredContent = ViewerSnapshot
  v
controller.notifyToolResult(result)                     <- the panel's existing toolresult notification channel
  v
Panel office:toolresult -> applySnapshot -> load(path) -> chunked read and render (§8.2)
```

- `Page.callPanelTool` is a new general capability of the plugin-ui host layer: it calls one of
  the server's tools with the panel sandbox instance's identity
  (workspace + session + plugin + server + instance) and delivers the result back through the
  panel notification channel. open_document itself is `visibility: ["model", "app"]`,
  `panel: true`, and the panel's result-consuming logic is exactly the same as for an Agent call.
- `open_document`'s `path` is a workspace-relative posix path; the server-side `resolvePath`
  boundary and type checks (`unsupported_type` / `path_outside_workspace` / `not_found`) stay
  authoritative.
- Failure semantics: when panel readiness times out or `open_document` returns an error, the host
  falls back to opening a Preview Pane `code-viewer` tab and leaves a `logger.warn` trace; an
  already-open panel tab is not force-closed (the panel keeps its own empty / error state and
  retry entry). An `isError` result is not delivered to the panel, to avoid a half-open state.
- Acceptance: real desktop opening (both the file-tree click and file-link entries, multiple files
  coexisting with same-file dedupe, remote / web fallback); engineering regression covers the pure
  function parts of route-table matching, the capability gate, and timeout fallback.
