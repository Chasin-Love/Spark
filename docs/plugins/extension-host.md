# Extension Host

> Status: P1 and P2 implemented. P1: stages 2a (process infrastructure, contribution table, two slots, reload), 2b (six capabilities, data pumps, Renderer reports, extension views), 2c (example plugin context-inspector, §11). P2: P2a (static declarations moved to Window Host, manifest top-level `slots`, three API fixes in §16.11), P2b (view facade split, `nav.primary`, `file.viewer`), P2c (`composer.mention`), P2d (plugin settings and the `settings.*` capability), P2e (log console). P3 implemented (§17): P3a (grants skeleton and facade reads, §17.10 step 1), P3b (read connections and the activation confirmation after store install, step 2), P3c-1 (eight write actions, source marking, write audit) and P3c-2 (plugin items, step 3), P3d (types package `@forge-dev/plugin-api`, step 4); P4's host capabilities H1-H12 (§18.1) are implemented, H13 is not done; the example plugin Jarvis (§18.3, §18.4 Jarvis steps 1-8) is implemented; the GitLab plugin proper (§18.4 GitLab steps 4-9) and the developer docs are not done; P5 only lists the points, with the corresponding sections to be filled in before work starts.
> Baseline: staging `2015563fc3`. Code locations in this document are verified against that baseline.

## 1. Background and goals

Today plugins can only run inside a session: an MCP App plugin's MCP server is started by the CLI inside a session, and its page must hang off a session. A plugin cannot show data when there is no session, and cannot run resident code.

This design adds **Extensions** to plugins: a plugin can carry a piece of runtime code that runs in the App-wide single extension host process. An extension feeds data to **slots** reserved by the shell, can open its own **extension views**, and calls App functions through **capabilities**.

| Requirement                                       | Sections   | Stage |
| ------------------------------------------------- | ---------- | ----- |
| A Single extension host, VS Code-style registration, static slots | §3-§8 | P1 |
| B context-inspector: TPS and context composition  | §9-§11    | P1   |
| C Plugin entries: main nav, file viewer, `@` entries, plugin settings | §14 | P2 |
| D Plugin log console                              | §14       | P2   |
| E Plugins operating sessions                      | §3.5, §14 | P3   |
| F More capability exposure                        | §3.5, §14 | P5   |
| G Types package `@forge-dev/plugin-api`           | §7.4, §14 | P3   |
| H Developer docs                                  | §14       | P4   |
| I Example plugins Jarvis, GitLab                  | §14       | P4   |

Terms:

- **Plugin**: the install unit, with one `plugin.json`.
- **Extension**: the component declared by the `extension` key in the plugin manifest. A plugin has at most one extension.
- **Slot**: a UI position reserved by the shell. Extensions only provide data; styling is decided by the shell components.
- **Extension View**: a page provided by an extension, shown as a sidebar tab, independent of sessions.
- **Capability**: one App function an extension can call. The capability table (§7.2) lists every capability; what is not in the table does not exist.

## 2. What this does not do

- No per-plugin process isolation. All extensions run in one process (user decision). Consequences in §7.3.
- No multi-window support. The product has one window, and the extension host connects to only one Window Host (user decision).
- The CLI does not connect to the extension host. CLI data an extension needs is relayed by the Window Host (user decision).
- The Renderer does not connect to the extension host. The Renderer only reaches extensions through the Window Host's services.
- Business services do not know plugins exist. All plugin access to the App goes through the Window Host's `extensions-service` alone (§3.5).
- No extension code runs for plugins on remote workspaces. The extension host is local; a remote workspace's plugin packages live on the remote host.
- Extensions have no workspace level. Workspace-level enablement does not activate extension code (see §13).
- Slots do not accept plugin-provided HTML, SVG, or styles. For free-form drawing, use an extension view.
- Web and phone remote control show no slots and have no extension views.

## 3. Process topology and data ownership

### 3.1 Processes

```text
Electron Main
 ├── Window Host            utilityProcess, one per window (the product has one window) --stdio--> CLI agent
 ├── cron scheduler         utilityProcess, one per App (existing)
 └── extension host         utilityProcess, one per App (new)
```

Facts:

- Main only manages windows, processes, broadcast relay, logging, and remote-control scheduling; it holds no business state (`docs/agents/runtime-boundaries.md` "Process ownership"). Business services all live in the Window Host.
- Main starts the Window Host with `utilityProcess.fork` (`packages/desktop/src/main/desktopHostProcess.ts:267`), keyed by webContents id (`desktopWindowLifecycle.ts:145,218`).
- The cron scheduler is the existing sole App-level resident utilityProcess (`main/desktopCronScheduler.ts:62`), started once after the database is ready (`main/index.ts:2275-2287`). When it needs to run a task, Main relays to the Window Host (`main/index.ts:724-727`); with no Window Host it returns transient and the scheduler backs off and retries (`desktopCronScheduler.ts:119-130`). **The extension host copies its process management, log forwarding, exit closeout, and build target verbatim.**
- None of the existing utilityProcesses auto-restarts after a crash (`desktopHostProcess.ts:710-728`, `desktopCronScheduler.ts:202-205`). Crash recovery for the extension host is a new mechanism, see §12.

### 3.2 Connections

```text
                     Main
          +-----------+-------------+
   parentPort control |              | parentPort control
          v           | introduction: v
     Window Host <----+ MessageChannelMain --> extension host
          ^             one pair, direct afterwards ^
          |                                      |
          +--------- @spark/rpc two-way ---------+
          ^
          | @spark/rpc (existing service channel)
       Renderer
```

- **L0 control plane**: Main <-> extension host and Main <-> Window Host use ordinary parentPort messages, only for lifecycle (init, introduction, exit, logging, liveness probes, extension host state, reload).
- **L1 business plane**: Main creates one `MessageChannelMain` pair and sends the two ends to the Window Host and the extension host. Afterwards the two talk directly; Main is not on the data path. The port runs two-way `@spark/rpc` with two channels:
  - `extension-host`: Window Host calls the extension host (manifests, commands, views, contribution-table subscriptions).
  - `extension-window`: the extension host calls the Window Host. Only the capability table's two generic entries `call` and `subscribe` (§7.2), plus lifecycle methods. **No per-capability methods are added.**
- Main introduces only one Window Host at a time. When no Window Host is currently connected, the next ready Window Host gets the introduction. Window Host restarts and window close-and-reopen both follow this path.
- The introduction code copies the existing service ports verbatim (`desktopHostProcess.ts:675-688`, `host/index.ts:2700-2736`).

### 3.3 Cross-process constraints (facts)

- `@spark/rpc` is not JSON-RPC; it is a custom binary format with event subscription support (`packages/rpc/src/proxy-channel.ts:41-44`).
- Functions, `AbortSignal`s, and class instances cannot cross processes (JSON serialization, `serialization.ts:152-186`).
- ProxyChannel does not pass cancellation tokens (`proxy-channel.ts:85-95`). **Calls that need cancellation get an explicit cancel method**, following the existing `voice-input/contract.ts:38-39`. No `AbortSignal` parameters appear in contracts.

### 3.4 Data ownership (single source of truth)

| Data                                                            | Sole owner                                                                          | How others get it                                                                                 |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Plugin manifests, enable state, `userConfig` values             | CLI (`plugins/list`; plain values in `~/.spark/cli/config.json`, sensitive values in the private file, §16.7) | Manifests and enable state: read out by the Window Host and pushed to the extension host; settings values: read on demand by extensions through the `settings.*` capability (§16.7) |
| Plugin manifests "changed"                                      | The Window Host's plugin management service (install, uninstall, enable/disable, config all go through it) | The Window Host re-pushes after a successful operation |
| Static declarations: `slots`, commands, views, manifest state (invalid, incompatible) | The Window Host's `extensions-service` (§16.1)                      | A full static table with `rev`, pushed to the Renderer; declarations of valid compatible extensions pushed to the extension host |
| Extension run state (activating, active, failed)                | The extension host                                                                  | A full snapshot with `gen`/`rev`, pushed to the Window Host, then to the Renderer                |
| Slot dynamic values (`text`, `tooltip`, `visible`)              | The extension host                                                                  | Pushed as increments by "entry + scope", sharing `rev` with the snapshot (§6)                    |
| Context composition                                             | CLI (`buildContextUsageSnapshot`)                                                   | The Window Host forwards change notifications (revision number only); extensions pull on demand  |
| Generation rate                                                 | CLI telemetry facts -> Window Host aggregation (only here)                          | When an extension subscribes, the Window Host pushes to the extension host                        |
| Sessions on screen (panes, draft or not, focus)                 | Renderer                                                                            | The Renderer reports to the Window Host; extensions read through the `workbench` capability      |
| App environment (UI language)                                   | Renderer                                                                            | The Renderer reports to the Window Host; extensions read through the `env` capability (§16.11)   |
| The draft's selected model                                      | Renderer (not handed to the CLI before send, `v4/SessionPane.tsx:4895-4897`)        | The Renderer reports to the Window Host; used only for context preview queries (§9)              |
| A formal session's model                                        | CLI                                                                                 | Returned together with context composition and generation rate                                    |
| Sidebar tabs (including extension-view tabs)                    | Renderer (`hooks/useAppPanels.ts:285`, in memory only)                              | Extensions ask the Renderer to open them through the `views.open` capability                     |
| Extension host state (running, restarting, stopped)             | Main's supervisor (it decides whether to restart)                                   | Main pushes to the Window Host over parentPort                                                    |
| Extension log buffer (last 2000 entries)                        | Main's supervisor (§16.8)                                                           | Main pushes appended batches; snapshots are relayed via the Window Host                           |

Rules:

- Besides the owner, each party holds only the most recent snapshot. Snapshots replace wholesale by `gen`/`rev`; increments only update this snapshot, never a second copy of business state.
- State sync uses events plus revision numbers, never timeout polling.

Fact: plugin change notifications are emitted in the Renderer today (`packages/ui/src/store/pluginManagementStoreLoading.ts:45`), triggered by the Renderer itself after its calls return. What extensions need is a Window Host-side signal, so it is produced where the Window Host's plugin management service returns success, without the Renderer notifying back.

### 3.5 Where capabilities live

Almost all App capabilities live in the Window Host. The only two exceptions: UI state unique to the Renderer, and logging plus system notifications unique to Main. So the plugin-facing App implementation **lives in exactly one place: the Window Host's `extensions-service`**.

| Capability            | Current owner                                                                       | Plugin backend                                 | Stage |
| --------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------- | ----- |
| Context composition   | CLI                                                                                 | (2) forge-agent service `getContextComposition` | P1   |
| Generation rate       | CLI telemetry -> Window Host                                                        | (2) Window Host aggregation                    | P1    |
| Sessions on screen    | Renderer                                                                            | (3) Renderer reports                           | P1    |
| Open extension views  | Renderer (`useAppPanels.ts:285`)                                                    | (3) Renderer executes                          | P1    |
| Open a prefilled draft | Renderer (Root's new task, same path as the plugin marketplace's "Try it")          | (3) Renderer executes                          | P4    |
| Logging               | Main writes to disk (`main/logger.ts:93-117`)                                       | The extension host sends to Main directly over parentPort | P1/P2 |
| Plugin settings `userConfig` | CLI config `plugins.options[pluginId]`                                       | (1) `IPluginManagementService`                 | P2/P4 |
| Session list          | Window Host `TaskIndexRepo` + syncer (`forge-agent/forgeTaskIndexSyncer.ts:445-459`) | (2) The plugin's own connection scope        | P3    |
| Session bodies        | CLI                                                                                 | (2) The plugin's own connection scope          | P3    |
| Session writes        | Window Host `AppControlService` -> CLI (`app-control/execution.ts:131-145`)          | (1) `AppControlService` gains a plugin binding | P3   |
| Open a given session  | Window Host -> Main -> Renderer (`packages/desktop/src/app-control-navigation/`)     | (1) The existing navigation port (`open_session` already in use) | P3 |
| Plugin management     | Window Host thin service -> CLI management surface (`plugins/pluginManagementService.ts:39-211`) | (1) `IPluginManagementService` | P5 |
| Scheduled tasks       | Window Host `AutomationService` (`session/automationService.ts:71`)                 | (1) The same service                           | P5    |
| MCP config            | Main and Window Host each hold an equivalent implementation                          | (1) Only the Window Host's `IMcpSyncService`   | P5    |
| Models and providers  | Window Host `IProviderSettingsService` / `IModelSelectionService`                   | (1) The same services, read-only               | P5    |
| System notifications  | Main pops them, text generated by the Renderer                                      | No existing Window Host path; P4 design        | P4    |

There are only three kinds of plugin backend. Inside `extensions-service` they are exactly these three blocks:

```text
extension host --extension-window--> Window Host / extensions-service
                                 |  capability gateway: table lookup -> input validation -> authorization -> audit -> dispatch
                                 |
                                 +- (1) call existing services   request/response. plugin management, scheduled tasks, MCP, models, session writes
                                 +- (2) data pumps       subscription + revision numbers; large content pushes only revision numbers, pulled on demand.
                                 |                 context composition, generation rate, session list and bodies
                                 +- (3) ask the Renderer  snapshots reported by the Renderer + change events; ask the Renderer to execute and wait for the receipt.
                                                   sessions on screen, opening views. Uses the existing IExtensionsService and IExtensionViewsService channels

extension host --parentPort--> Main       lifecycle and logging only
Window Host --static table---> Renderer    slot entries, commands, view declarations, manifest state (§16.1)
extension host --contribution table--> Renderer    run state and slot dynamic values. Opposite direction, not through the capability gateway
```

- Which block a capability belongs to is decided by its owner, not by caller convenience.
- Only P3's session writes change a business module (adding a plugin binding to `AppControlService`). Every other capability is a selection of existing service methods; business services are unchanged.
- Opening extension views does not borrow app-control's navigation bridge. Borrowing would scatter extension code into the app-control module.

## 4. Module boundaries

New code lands in only the following six modules (`plugin-api` is added by P3d, §17.9). Each module is registered as a managed module in `architecture-policy.yaml`, with the four-piece set `module.ts`, `contract.ts`, `contract.example.ts`, `CONTRACT.md`. Register with `pnpm architecture:adopt <id> --root <dir>`.

| Module id                 | Root                                                                                                                                                                                                                                 | Responsibility                                                                                                                                                          | Layer                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `extension-host-protocol` | `packages/shared/src/extension-host/`                                                                                                                                                                                                | Manifest schema, slot catalog, contribution-table schema, capability table, `ExtensionContext` interface, cross-process interfaces, control messages, error codes. Schemas, types, and pure functions only | domain |
| `extension-host`          | `packages/desktop/src/extension-host/`, `packages/desktop/src/main/extensionHostSupervisor.ts`                                                                                                                                       | Extension host entry, registry, `ctx` runtime; Main-side supervision (crash budget, liveness probes, environment variable whitelist, reload)                             | adapters                     |
| `extensions-service`      | `packages/services/src/extensions/`                                                                                                                                                                                                  | The Window Host facades `IExtensionsService` and `IExtensionViewsService` (§8); the only adaptation layer for plugins accessing the App: the capability gateway and the three backends (§3.5); connects to the extension host by generation; sandbox registration for extension views | app |
| `extension-slots`         | `packages/ui/src/extension-slots/`                                                                                                                                                                                                   | Renderer: contribution-table snapshot, slot components, extension-view tabs, `workbench` reports, executing `views.open`                                                  | domain / app / adapters / ui |
| `context-composition`     | `packages/shared/src/forge-protocol-v4/context-composition/`, the CLI's `core/src/runtime/context-composition/` and `bootstrap/src/forge-protocol/context-composition/`, `packages/services/src/spark-agent/contextCompositionClient.ts` | The wire format of context composition, CLI generation and preview, revision numbers and protocol handling, App-side queries and notifications. See the CLI spec | app |
| `plugin-api`              | `packages/plugin-api/src/`, `packages/plugin-api/tsup.config.ts`                                                                                                                                                                     | The types package `@forge-dev/plugin-api` for plugin authors: only re-exports types from extension-host-protocol and the v4 protocol, no runtime code (§17.9)             | contract                     |

Why this split:

- Process boundaries are module boundaries. Each process's code lives in one module, and the cross-process shapes are defined once in `extension-host-protocol`.
- `extension-host-protocol` is pure schema; all three processes depend on it and it depends on no process.
- Extension-view pages reuse the MCP App page layer. `extension-slots` depends on `plugin-ui`'s page primitives, never the other way around.

**Forbidden patterns:**

| Not allowed                                                    | Reason                                                                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Renderer connecting directly to the extension host; the extension host connecting to the CLI | Violates §2; bypasses the Window Host's scope completion and validation                                                      |
| Taking plugin calls anywhere but `extensions-service`; plugin branches appearing in business services | Plugin adaptation lives in exactly one place (§3.5)                                                                         |
| Adding per-capability methods to the `extension-window` channel | Capabilities go only through the capability table's `call` / `subscribe` (§7.2). Adding methods bypasses lookup, validation, authorization, and audit |
| Window Host or Renderer maintaining a second contribution table; parsing manifests anywhere else | Only the extension host writes the contribution table, only the Window Host writes the static table; other parties hold the latest snapshot only. The extension host never reads `plugin.json` (§16.1) |
| Syncing state with timeouts or polling                          | Use events plus revision numbers. Liveness probes (§12.1) judge whether a process is stuck; they do not sync state                         |
| Passing `AbortSignal` or functions across processes             | They cannot cross, see §3.3. This class of defect is invisible to in-process unit tests and only shows up across RPC                       |
| Calling `createServiceLogger` at the top level of a Renderer-reachable module | It reads `process.pid` at creation; a sandboxed Renderer has no `process`, so the main window goes white (incident recorded at `plugin-ui-bridge/pluginUiBridgeService.ts:109-111`) |
| Extension code written into `plugin-ui` / `plugin-ui-bridge` / app-control | Those are the MCP App and session-control modules. Shared entry shapes go into `extension-host-protocol`                                   |
| Hardcoding a slot id in multiple places when adding a slot      | The slot catalog `EXTENSION_SLOTS` is the single definition; manifest validation, rendering, and docs all read it                          |
| Forging a session id when registering an extension-view sandbox | Use `contentKind: "extension"` with no `sessionId`, see §8                                                                                 |
| The extension host inheriting the Window Host's full environment | The Window Host's environment carries telemetry credentials and OAuth config (`main/desktopRuntimeEnv.ts:160-172`), see §12.1              |

## 5. Manifest

A plugin adds an `extension` key at the top level of `plugin.json`. Entry items are declared in the manifest top-level `slots`, each item pointing at its open target with `target`; plugins with extensions are written the same way as plugins with only an MCP App (§16.2). P1's `extension.contributes.slots` has been removed.

Fact: when the CLI parses a manifest it spreads `{...parsed}` (`apps/spark-cli/packages/adapters/src/plugins/index.ts:826-833`); unknown top-level keys are kept as-is without an error. So adding `extension` does not affect the plugin's other components, and an old CLI will not reject the plugin.

```jsonc
{
  "name": "context-inspector",
  "version": "0.1.0",
  "extension": {
    "engines": { "spark": "^1.0.0" },
    "main": "./dist/extension.js",
    "activationEvents": ["onAvailable"],
    "contributes": {
      "commands": [
        {
          "id": "open-context",
          "title": { "zh-CN": "查看上下文组成", "en-US": "Open context breakdown" },
        },
      ],
      "views": [
        {
          "id": "context",
          "title": { "zh-CN": "上下文组成", "en-US": "Context breakdown" },
          "icon": "pie-chart",
        },
      ],
    },
  },
  "slots": {
    "composer.status": [{ "id": "tps", "icon": "gauge", "target": { "command": "open-context" } }],
    "sidePane.launcher": [{ "id": "open-view", "target": { "view": "context" } }],
  },
}
```

| Field                  | Required | Rules                                                                                          |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `engines.forge`        | Yes      | Extension API version range. Only `^x.y.z` and exact versions; the major must match the host's `EXTENSION_API_VERSION` |
| `main`                 | No       | Relative to the plugin root, must not escape with `../`. Without it there are only static declarations |
| `activationEvents`     | No       | `onAvailable`, `onCommand:<id>`, `onView:<id>`; the latter two are derived from the manifest automatically |
| `contributes.commands` | No       | `{ id, title }`                                                                                |
| `contributes.views`    | No       | `{ id, title, icon? }`. The page resource URI is fixed as `ui://<pluginId>/<viewId>` and is not written in the manifest |
| Top-level `slots`      | No       | Entries grouped by slot id, see §6, §16.2. Not inside `extension`                              |

- `EXTENSION_API_VERSION` is defined in `extension-host-protocol` and is the version of the extension API, not the App version. P1 is `1.0.0`.
- `id` uses lowercase letters, digits, `.`, `_`, `-`. The global id is `<pluginId>/<id>`.
- `title` is a string, or a per-language map.
- `icon` is a Lucide icon name. The shell only renders icons on the whitelist; the rest show a generic plugin icon.
- **Validation happens in the Window Host** (§16.1), all with `extension-host-protocol`'s zod schemas. The `extension` key is checked in two steps:
  1. Only `engines.forge` is read. Missing or malformed is judged `invalid`; an incompatible version is judged `incompatible`, and the remaining fields are not looked at. A new-version plugin installed on an old host gets "version incompatible", not "manifest illegal".
  2. Once the version is compatible, the whole `extension` is validated as a strict object. Unknown fields are judged `invalid`, with the field path reported.
- Both states affect only the extension, never the plugin's other components. Slot entries referencing this extension's views or commands become unavailable (§16.2).

## 6. Slot catalog

Slots are defined once in `EXTENSION_SLOTS` in `extension-host-protocol`; each slot declares the target kinds it accepts and the per-plugin cap (the full P2 table is in §16.3). P2a has two:

| Slot                | Location                                 | Entry                                  | Accepted target | Scope                 | Per-plugin cap |
| ------------------- | ---------------------------------------- | -------------------------------------- | --------------- | --------------------- | -------------- |
| `composer.status`   | Composer toolbar, left of the context-usage ring | Icon + short text + hover note, click runs a command | command | Session (a draft is its prewarm session) | 1 |
| `sidePane.launcher` | The "Extensions" section of the right panel's "new tab" launch page | View entry: click opens the extension view | view | Workspace | 5 |

- Shell components render the entries. An extension only provides title, icon, order, and dynamic values (`text`, `tooltip`, `visible`).
- Entries in the manifest top-level `slots`: `{ id, target, icon?, title?, order? }`, where `target` has exactly one key (§16.2). An entry `id` is unique within the plugin across slots.
- Dynamic value length caps: `text` 40 characters, `tooltip` 200 characters; beyond that `slots.update` throws `invalid-input`.
- Dynamic values are stored per scope: `app`, `ws:<workspaceKey>`, `session:<sessionId>`. At render time fields merge field by field, with precedence session > workspace > App.
- Dynamic values live only in the extension host's memory. They are cleared when the extension host restarts and set again by the extension.
- `composer.status` only shows when `text` is set.

**Dynamic values and snapshots are pushed separately.** The generation rate updates at most twice a second. If every update pushed the whole contribution table, the entire table would cross two hops and every slot component would re-render. Entries themselves are static declarations, living in the Window Host's static table (§16.1), not in the contribution table.

```text
extension host                     Window Host                    Renderer
Run state changed (activate, failed, deactivated)
  +- snapshot {gen, rev, run state, all current dynamic values} --> replace --> replace
slots.update(...)
  +- increment {gen, rev, entry global id, scope key, value|null} --> merge --> merge, re-rendering only that entry
                                static table {rev, plugins[...]} -----> replace
                                                    Renderer: static table + run state + dynamic values -> slots
```

- Snapshot and increments share the same `rev`, monotonically increasing within each generation. A receiver drops messages whose `gen` differs or whose `rev` is not greater than what it has.
- A newly connected party first receives a snapshot, then increments.

**The launch page's "Extensions" section also shows extension problems** (manifest problems are in the static table, `failed` is in the snapshot):

- Each plugin with a problem takes one row, showing the plugin name and a state label, with the reason on hover (and the field path when one exists). Priority: illegal `extension` (`invalid`) or version incompatible (`incompatible`) -> activation failed (`failed`) -> has unavailable slot entries (label "manifest illegal", showing the first entry's field path). Problem rows are read-only with no click action.
- When the extension host has stopped (§12.1), the section top shows a row "Extensions stopped" with a "Reload" action. View entries still show, labelled "Extensions stopped", with the action changed to "Reload" (§16.1). Problem rows show as usual.
- When there is no row to show, the section does not render.

Facts (`packages/ui/src/...`):

- The usage ring `ChatContextUsage` lives in `V4ComposerModelControls`, left of the model selector (`v4/composer/V4ComposerToolbar.tsx:1291-1346`). `composer.status` goes right before it.
  - Implementation: the slot renders inside `ConversationComposer`, immediately before `V4ComposerModelControls`, visually left of the ring. The session scope takes the effective session `pluginUiSessionId` (formal session, or a draft's prewarm session), the same source as plugin UI; the model controls group only gets the formal session id, empty for drafts.
- When toolbar space runs out, entries collapse in the hardcoded order `["0","1","2","3"]` (`prompt-editor/useComposerToolbarFit.ts:37`). Plugin entries must **collapse first**, so a new tier ahead of `"0"` is added. The layout contract in `composer-toolbar-layout/CONTRACT.md` is updated in sync.
- The launch page is rendered by `openTabLauncher` (`app-shell/AnimatedSidePanePanel.tsx:824-891`); each row is a `SidePaneLauncherRow`. The Extensions section reuses the same row component. The existing "UI plugins" section only shows when there is a session; the Extensions section is not bound by that.

Style rules are written into the "Extension slots" section of `DESIGN.md` (added in P1).

## 7. Runtime API

### 7.1 `ExtensionContext`

The plugin entry exports `activate(ctx)`, optionally `deactivate()`. `ctx` has two parts: the local part completes inside the extension host; the capability part is generated from the capability table and executed via the Window Host.

```ts
export function activate(ctx: ExtensionContext): void | Promise<void>;
export function deactivate(): void | Promise<void>;

interface ExtensionContext {
  // -- local part --
  extension: { id: string; version: string; path: string; dataPath: string }; // dataPath: §18.1 H6
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void; error(...a: unknown[]): void };
  commands: { register(id: string, run: (call: CommandCall) => unknown): Disposable };
  slots: { update(itemId: string, patch: SlotItemPatch, scope?: ScopeInput): void };
  views: {
    register(id: string, view: ViewDefinition | ViewServerFactory): Disposable; // §8
    open(id: string, scope?: ScopeInput): Promise<void>; // capability views.open, id validated locally first
  };

  // -- capability part (P1) --
  workbench: {
    visibleSessions(): Promise<WorkbenchSession[]>;
    onDidChange(listener: (e: { sessions: WorkbenchSession[] }) => void): Disposable;
  };
  env: {
    get(): Promise<{ locale: string }>; // §16.11
    onDidChange(listener: (e: { locale: string }) => void): Disposable;
  };
  models: { onDidGenerate(listener: (m: GenerationMetrics) => void): Disposable }; // §10
  context: {
    get(input: { sessionId: string }): Promise<ContextComposition | null>; // §9
    onDidChange(listener: (e: { sessionId: string; revision: number }) => void): Disposable;
  };
}

// The scope an extension passes in. Passing sessionId is enough; the host completes the workspace. Omitted means "app".
type ScopeInput = "app" | { workspace: WorkspaceRef } | { sessionId: string };

// The scope the host passes to extensions (command calls, view instances, events) is always the completed form.
type ResolvedScope =
  | { kind: "app" }
  | { kind: "workspace"; workspace: WorkspaceRef }
  | { kind: "session"; workspace: WorkspaceRef; sessionId: string };

interface WorkbenchSession {
  sessionId: string;
  workspace: WorkspaceRef;
  isDraft: boolean;
  focused: boolean;
}
```

Rules:

- `id` must be declared in the manifest, otherwise `register` / `update` / `open` throw `not-declared`.
- Every registration and listener returns a `Disposable`, hung on the extension lifecycle and reclaimed automatically at deactivation.
- `ctx` and its child objects are frozen. Calls after deactivation throw `disposed`.
- Cross-process calls always return Promises.
- Scopes the host passes to extensions are completed after Window Host validation; extensions and pages cannot forge them.
- A session id is `sess_<uuid>`, globally unique. So `slots.update`'s session scope needs only `sessionId`, without looking up the workspace first.
- An uncaught error in extension code is only logged, attributed to its plugin (via `AsyncLocalStorage`), and never exits the process. An extension calling `process.exit` throws.
- P1 has no session-writing capability. `ctx.sessions` is reserved for P3's session reads and writes (§14).
- A command receives `CommandCall = { scope: ResolvedScope; args? }`. A `composer.status` click gets the current session as scope (a draft's prewarm session for drafts), the workspace when there is no session, no `args`, and its return value is ignored. A `composer.mention` query carries `args = { query }`, and the command returns candidates (§16.6).
- `ctx.views.open` is a local wrapper of the `views.open` capability: it first validates inside the extension host that the view id is declared (throwing `not-declared` otherwise), then calls through the capability gateway. The capability table marks such capabilities with `LOCALLY_WRAPPED_CAPABILITIES`, and `ctx`'s generic generation skips them.

Errors are uniformly `ExtensionError` with a stable `code`. Never judge by error text:

| `code`             | Meaning                                                     |
| ------------------ | ----------------------------------------------------------- |
| `not-declared`     | The id is not declared in the manifest                      |
| `invalid-input`    | The input does not match the capability table's schema      |
| `disposed`         | The extension is deactivated                                |
| `host-unavailable` | No Window Host is currently connected (Window Host restart, window closed) |
| `internal`         | Host internal error; the original cause goes to the logs    |
| `not-granted`      | The manifest declares the tier, but the user has not granted it yet (P3, §17.7) |
| `incompatible`     | The manifest's declared protocol version does not match the host (P3, §17.6) |
| `forbidden`        | The target is outside the granted scope (P3, session-control `forbidden`) |
| `unavailable`      | The target or host capability is temporarily unavailable (P3, session-control `unavailable`) |
| `conflict`         | Conflicts with the owner's current state (P3, session-control `conflict`) |
| `cancelled`        | The call was cancelled: generation change, disconnect, or grant revocation (P3) |
| `limit-exceeded`   | Over a limit, for example too many in-flight waits (P3)     |

### 7.2 The capability table

The capability table is defined in `extension-host-protocol` and is the single definition of capabilities. Each row:

```ts
interface CapabilityDef {
  id: string; // "<namespace>.<name>", e.g. "context.get"
  kind: "call" | "subscribe";
  input: ZodType; // input schema
  output: ZodType; // a call's return, or a subscribe's event
  backend: "service" | "pump" | "renderer"; // the three blocks of §3.5
  grant: "none" | "sessions.read" | "sessions.write"; // from P3 on there are tiers needing grants; write includes read (§17.3)
  protocol?: "sessions" | "rows"; // which stable projection the return value belongs to (§17.6)
}
```

P1's capabilities (P2a added the two `env.*` rows, P2d added the two `settings.*` rows, P4 added `settings.update` and `workbench.startDraft`):

| id                          | kind      | backend  | Input                | Return / event                     |
| --------------------------- | --------- | -------- | -------------------- | ---------------------------------- |
| `context.get`               | call      | pump     | `{ sessionId }`      | `ContextComposition \| null`       |
| `context.onDidChange`       | subscribe | pump     | -                    | `{ sessionId, revision }`          |
| `models.onDidGenerate`      | subscribe | pump     | -                    | `GenerationMetrics`                |
| `workbench.visibleSessions` | call      | renderer | -                    | `WorkbenchSession[]`               |
| `workbench.onDidChange`     | subscribe | renderer | -                    | `{ sessions: WorkbenchSession[] }` |
| `workbench.startDraft`      | call      | renderer | `{text, workspace?}` | none (P4 H2, §18.1)                |
| `env.get`                   | call      | renderer | -                    | `{ locale }` (P2a, §16.11)         |
| `env.onDidChange`           | subscribe | renderer | -                    | `{ locale }` (P2a, §16.11)         |
| `views.open`                | call      | renderer | `{ viewId, scope? }` | none                               |
| `settings.get`              | call      | service  | -                    | `{ values }` (P2d, §16.7)          |
| `settings.onDidChange`      | subscribe | service  | -                    | `{ values }` (P2d, §16.7)          |
| `settings.update`           | call      | service  | `{values?, clear?}`  | none (P4 H1, §18.1)                |

- The capability table `EXTENSION_CAPABILITIES` is keyed by capability id, so rows do not repeat the `id` field. The types of `ctx`'s capability part are derived from the table (`CapabilityContext`); an empty table yields an empty object.
- The `extension-window` channel is exposed on `@spark/rpc`'s ProxyChannel as `call` and `onDynamicSubscribe` (ProxyChannel's dynamic event naming convention), with exactly the table's `call` / `subscribe` semantics.
- **Extension host side**: `ctx`'s capability part is generated by one set of generic wrappers per `kind`. A `call` wraps into `(input) => Promise<output>`; a `subscribe` wraps into `(listener) => Disposable`. The first listener subscribes to the Window Host; the last disposal unsubscribes. Each `ctx` is created per plugin, and calls automatically carry the plugin id.
- **Window Host side**: the capability gateway receives `call` / `subscribe`, then in order: table lookup, validate by `input`, check the grant, write the audit, then dispatch to the handler. The handler table is written `satisfies CapabilityHandlerMap` (i.e. `{ [K in CapabilityId]: CapabilityHandler<K> }`), so a missing handler fails compilation. Auditing logs at debug level.
- After the Window Host reconnects, the extension host side automatically re-subscribes capabilities still being listened to. `workbench.onDidChange`'s first event after a re-subscribe is the full list.
- P1's capabilities are all read-only, giving names and sizes but no bodies, so every `grant` is `none`. `settings.*` only gives the calling plugin's own settings (including sensitive values, user decision), also `none`; `settings.update` only writes the calling plugin itself, also `none` (P4, §18.1). Capabilities needing grants start at P3 (§14).
- Both `workbench.*` and `context.get` read the Renderer's most recent report (3). The Renderer only reports the main conversation panes of local workspaces (not read-only observation views, auxiliary conversations, or remote workspaces); each item is the effective session (a draft's prewarm session), workspace, draft flag, and focus, with drafts additionally carrying the selected model. A change of pane, focus, or draft model reports the full list; multiple changes within one event-loop turn merge into one report, and no report is sent when nothing changed.
- `context.get` returns `null` for a session that is not in the report: Window Host does not know its workspace, so there is no CLI to query.
- Known limitation: panes hidden by split-view solo mode stay mounted and still count in the report.
- Adding a capability only touches two places: a row in the table and a handler in the gateway. `ctx` and the type package follow automatically.

### 7.3 Per-plugin authorization is not a security boundary

All extensions run in one process (§2), and one plugin can impersonate another when calling the gateway. Therefore:

- The real boundary is **the capability table plus user authorization**: the extension process as a whole can only do what is in the table and authorized by the user.
- Per-plugin authorization and auditing exist for attribution and misuse prevention, not to stop a malicious plugin.
- Consequence: installing any plugin with an extension grants it every capability "granted to any plugin". The P3 authorization UI and the developer docs must say this.

### 7.4 Single definition of the types

The `ExtensionContext` interface, the capability table, the scopes, and the error codes are all defined in `extension-host-protocol`.

- The extension process runtime pins them with `satisfies ExtensionContext`, so interface and implementation cannot drift.
- The P3 type package `@forge-dev/plugin-api` re-exports from here; no hand-written second copy.

## 8. Extension views

An extension view's page is an MCP App page; its backend is an MCP server inside the extension process. There are two ways to write an extension, and both converge on the same path afterwards:

```ts
// Style one (default): host helper. The plugin does not depend on the MCP SDK.
ctx.views.register("context", {
  entry: "./dist/view.html", // relative to the plugin root, read each time the view opens
  tools: {
    snapshot: {
      description: "Read the current composition",
      inputSchema: { type: "object", properties: {} }, // plain JSON Schema
      run: async (input, call) => ctx.context.get({ sessionId: call.view.sessionId! }),
    },
  },
  resources: {
    "ui://context-inspector/state": { read: async (call) => JSON.stringify(state) },
  },
});
// On change: view.notify("ui://context-inspector/state")

// Style two (advanced): return your own McpServer for full control over MCP behavior.
ctx.views.register("context", (view) => createMyMcpServer(view));
```

```ts
interface ViewDefinition {
  entry: string;
  onDidOpen?(view: ViewInstance): void | Promise<void>; // called when an instance opens (P2a, §16.11)
  tools?: Record<string, ViewTool>;
  resources?: Record<string, ViewResource>;
}
interface ViewTool {
  description?: string;
  inputSchema?: JsonSchemaObject; // the host passes it to tools/list verbatim; it does not validate inputs for the plugin
  run(input: unknown, call: ViewCall): unknown | Promise<unknown>;
}
interface ViewResource {
  mimeType?: string;
  read(call: ViewCall): string | Promise<string>;
}
interface ViewCall {
  view: ViewInstance;
}
interface ViewInstance {
  id: string; // instance id, unique per open
  viewId: string; // view id declared in the manifest
  scope: ResolvedScope;
  sessionId?: string; // shorthand when the scope is a session
  input?: { kind: "file"; path: string; workspace: WorkspaceRef }; // when opened by file.viewer (§16.5)
  notify(uri: string): void; // sent only to pages subscribed to that uri
  onDidClose(listener: () => void): Disposable;
}
type ViewServerFactory = (view: ViewInstance) => McpServerLike | Promise<McpServerLike>;
```

- The host wraps a `ViewDefinition` into an MCP server internally and handles `resources/subscribe` for the plugin. Both styles then connect an MCP Client over an in-process transport and follow the same path in the diagram below.
- The page resource is fixed at `ui://<pluginId>/<viewId>`. In style one the host serves it from `entry`; in style two the plugin's McpServer registers it at that URI.
- When registering tools in style two, `inputSchema` must be a Standard Schema as required by the MCP SDK (such as a zod object). Passing a bare JSON Schema throws at registration time; the developer docs must say this. Style one does not have this problem.

```text
Renderer                Window Host                 Extension process
Extension view tab
  │ prepareView ──────►  openView ────────────────►  call the view the extension registered
  │                      │                            (style one is wrapped into an McpServer by the host)
  │                      │                            connect an MCP Client over in-process transport
  │                      │ ◄── HTML + resource meta ─ read ui://<pluginId>/<viewId>
  │                      │ register sandbox (contentKind:"extension")
  │ ◄── sandbox handle ─ │
  │
  │ page tools/call, resources/*
  │ viewRequest ───────► viewRequest ─────────────►  Client calls McpServer
  │ ◄────────────────── result ◄────────────────────
  │ ◄── viewNotification (resources/updated etc., routed by instance)
```

- **Sandbox**: reuses the existing plugin sandbox (`packages/desktop/src/main/pluginSandbox/`). Adds `contentKind: "extension"`; entries of this kind are registered without a `sessionId`.
  - Fact: the sandbox origin and partition are derived only from `appIdentity` (`pluginSandbox/registry.ts:150-162`); `sessionId` only feeds the idempotency key and records, and no isolation or cleanup logic depends on it (same file, `:60-82`). So dropping it does not weaken isolation.
  - `appIdentity` is derived per plugin: views of the same plugin share storage; different plugins are isolated.
- **Tab**: new sidebar tab type `extension-view`, workspace-scoped.
  - Fact: existing `plugin-ui` tabs must carry a `parentSessionId` and are visible per session (`plugin-ui/contract.ts:72-89`, `lib/workspaceSidePane.ts:1172-1177`), so extension views cannot reuse them.
  - Visibility follows `developer-tools`: visible per workspace, kept when a draft sends its first message and when switching sessions.
  - The same view opens at most one tab per pane.
- **`views.open`**: Window Host asks the Renderer to open via an `IExtensionViewsService` event, and the Renderer acknowledges after opening. When the scope is a session, it opens in the pane showing that session; if that session is not on screen, it opens in the focused pane.
- **Instance lifecycle**: an instance is created when the tab component mounts and closed when it unmounts. After the extension process changes generation (`gen` changes), all old instances become invalid and tabs rebuild against the new generation.
- **Page API**: the page reads and writes through the existing MCP App page layer (`window.forge`), same as an MCP App page. A page cannot call `ctx` directly.

Implementation (2b):

- **Facade** (P2b split): the six view methods (`prepareView`, `viewRequest`, `closeView`, `onDynamicViewNotifications`, `onDynamicViewOpenRequests`, `ackViewOpen`) live on `IExtensionViewsService` (`extensions-service/views/contract.ts`, channel `extension-views`), not on `IExtensionsService`. Reason: the architecture gate caps each `contract.ts` at 12 public methods, and P2 still has to add entry, settings, and log methods to `IExtensionsService`. The two facades are the same Window Host implementation and the same state, just two channels; both are registered only on the desktop local Host, not in the phone remote-control allowlist, and the Renderer creates the two proxies with the same switch. P4 added two methods to the view facade for `workbench.startDraft` requests and acknowledgements (`onDynamicDraftRequests`, `ackDraftRequest`, §18.1 H2).
- **Instance**: when the Renderer's tab mounts it calls `IExtensionViewsService.prepareView({ viewId, scope, ownerWebContentsId })`. Window Host generates the instance id, calls `openView` on the extension process (activating via `onView` when needed); the extension process builds the server and the in-process Client, reads `ui://<pluginId>/<viewId>`, and returns the raw contents; Window Host picks the HTML and resource `_meta` with the same MCP App HTML selection and limits (`pickHtmlResource`), then registers the sandbox. It returns `{ instanceId, gen, sandbox }`.
- **Requests and notifications**: the page's `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`, `resources/subscribe`, `resources/unsubscribe` (`EXTENSION_VIEW_REQUEST_METHODS`, anything outside the table is rejected) are forwarded via `viewRequest` by instance id to that instance's Client. The server's `resources/updated`, `resources/list_changed`, and `tools/list_changed` go back to the page via `onDynamicViewNotifications({ instanceId })`. Subscriptions are tracked at the request layer and shared by both styles: `view.notify(uri)` is emitted only when that instance has subscribed to the uri, and on the Renderer side `resources/updated` is delivered only to pages subscribed to it.
- **Cancellation**: no per-request cancellation method is designed. When an instance closes (`closeView`), the Client closes and in-flight requests fail with it.
- **Credentials and sandbox**: Window Host issues the instance credential `{ runtimeId: "extension-host:<gen>", generation: gen, appIdentity: sha256(["extension-view", pluginId]), token: instance id }`, registers `contentKind: "extension"` with `pluginId`, without `sessionId` or `serverName`, and it cannot declare native permissions (camera etc.). The `scopeId` is `extension-view:<instance id>`. The sandbox-injected `window.forge` compatibility layer is the same as for MCP Apps.
- **SDK**: the extension process uses `Client` and `InMemoryTransport` from `@modelcontextprotocol/client`; style one uses the low-level `Server` from `@modelcontextprotocol/server`. Client reads and lists never go through the SDK cache (`cacheMode: "bypass"`), so the page always reads the latest value. The SDK is inlined into the extension process artifact and does not depend on the installed package's node_modules layout.
- **Scope**: the product has only one sidebar. The instance scope follows the sidebar's current target: the focused pane's session (a warm-up session for drafts), or the workspace when there is no session. When the target changes to another session or workspace, the tab rebuilds the instance with the new scope; when a draft sends its first message the session id does not change, so the instance is kept.
  - During the draft first-send handoff the pane's session does not disappear (§16.11 fix), and the tab derives its scope directly from the target, so no "reuse the previous session" logic is needed.
- **`views.open`**: Window Host completes the scope (falls back to `app` when the session is not in the report), asks the Renderer to open via `onDynamicViewOpenRequests`, and the Renderer opens or focuses the view tab in the current workspace's sidebar and then calls `ackViewOpen`. When no Renderer is subscribed it returns `host-unavailable` directly; when the Renderer disconnects, in-flight requests fail without relying on timeouts. If the view is not in the Renderer's static table, the acknowledgement fails (`internal`).
- **View declaration**: in the static table since P2a (§16.1). `prepareView` looks up the view in Window Host's static table; the tab decides whether the view exists from the static table, and whether the extension process is connected from the contribution-table snapshot's `gen`.
- **Generation change**: when the extension process changes generation or Window Host disconnects, the extension process closes all instances and Window Host invalidates the instance records; tabs rebuild against the new generation after seeing the contribution-table snapshot's `gen` change. Disabling an extension closes all of its instances.

## 9. Context composition

The detailed design lives in the CLI spec: `apps/spark-cli/docs/design/v2/model/context-composition.md`. Key points:

- Extend the existing `buildContextUsageSnapshot` (`apps/spark-cli/packages/core/src/runtime/methods/context-usage.ts:119-253`), fixing its undercounting; do not build a second breakdown.
- The wire format of the composer usage ring (the 7-category enum at `forge-protocol-legacy-types.ts:499-514`) is **not changed at all**. The new fine-grained categories only appear in the new query method.
- Add a v4 query method and change notifications (carrying only a revision number). The sole owner of revision numbers is the CLI protocol layer's tracker.
- The draft state returns a rehearsal of the first request with no side effects: no history writes, no turning the draft into a persistent session, no request sent.
- App-side interface: `IForgeAgentService.getContextComposition` (existing-only; old CLIs return `null`) and `onDynamicContextCompositionChanged`. The `ContextComposition` type is imported from `@spark/shared/forge-protocol-v4`.

**The model has only one source of truth.** When Window Host queries:

- If the session is a draft (per the Renderer's `workbench` report): include the selected model the Renderer reported. A draft's model only exists in the Renderer (§3.4).
- For an established session: do not include a model. The CLI uses the session's own model.
- When a draft changes model, the CLI does not know and sends no change notification. When Window Host sees the draft's selected model change in the report, it emits a supplementary `context.onDidChange` for that draft, reusing the session's latest known CLI revision number (it never invents one). The extension re-pulls when it receives the notification and does not deduplicate by revision.
- Notification subscription: when an extension subscribes to `context.onDidChange`, Window Host subscribes to workspaces that have appeared in the report, additive only, and unsubscribes everything when no extension is subscribed; subscribing itself does not start a CLI. The reason for additive-only: a workspace that left the screen may still have in-flight requests whose notifications must still arrive. (In P1, the report gap during draft first-send was another reason; P2a fixed that at the source, §16.11.)

Data flow:

```text
CLI                         Window Host                Extension process
 on each main-turn request, compact
 completion, tool change, prefix
 rebuild, model change
   │ contextCompositionChanged {sessionId, revision}
   └─────────────────────►  capability context.onDidChange ─►  ctx.context.onDidChange
                                                        │ the extension decides whether to refresh
                             capability context.get ◄─────────┘ ctx.context.get({sessionId})
   ◄── v4/conversation/contextComposition ──┘
   (drafts carry the Renderer-reported model; established sessions do not)
```

## 10. Generation rate (TPS)

- **Streaming estimate**: Window Host subscribes to `stream.chunk` telemetry facts, estimates tokens by character count (reusing the divisor constant at `packages/shared/src/usage-stats.ts:9`), and divides by the time since this request's first chunk. Pushed at most once every 500ms.
- **Accurate value**: after the request ends, computed from the provider-reported output tokens and time to first token, reusing the existing `calculateOutputTps` (`packages/shared/src/session-debug.ts:86-101`), the same definition as the developer-tools panel: generation duration = `durationMs - timeToFirstContentMs` (when both exist and the former is larger); otherwise no accurate value is produced (`bootstrap/src/forge-protocol/session-debug.ts:103-106`). The data comes from `model.request.metrics` facts (see below).
- Only main-turn requests are counted (`querySource === "main_turn"`). Side requests such as title generation and compact are not counted.
- When no extension subscribes to `models.onDidGenerate`, Window Host does no aggregation. With a subscriber, it subscribes to workspaces that have appeared in the Renderer's report, same rule as §9 (additive only).

Implementation (2b):

- `stream.chunk` carries no `requestId`. Window Host tracks the current main-turn request per session: started by `model.request.status`'s `model_request_started` (`querySource === "main_turn"`), ended by `completed` / `failed`; `model_retry_scheduled` resets the first-chunk time and character count. Chunks with a `parentToolCallId` (subagent chunks) are not counted.
- The first-chunk time and the elapsed time both use the fact's `occurredAt` (CLI clock). When the elapsed time is not greater than 0, no rate is produced: replayed or batched streams may arrive at the same instant. The 500ms throttle uses Window Host's local clock, is only evaluated when a chunk arrives, and sets no timer.
- The accurate value is only pushed when `calculateOutputTps` returns a result (`model.request.metrics` with `querySource === "main_turn"`); without an accurate value, the extension keeps the last streaming estimate.

```ts
interface GenerationMetrics {
  sessionId: string;
  workspace: WorkspaceRef;
  requestId: string;
  model: { providerId: string; modelId: string };
  phase: "streaming" | "final";
  outputTokensPerSecond: number;
  outputTokens?: number; // provider-reported value when final
  timeToFirstTokenMs?: number; // provided when final
}
```

Facts:

- Telemetry facts are all live-only (`forge-protocol-v4/transport.ts:434-435`); the App receives them via `onDynamicConversationTelemetryFact` (`services/src/spark-agent/forgeAgent.ts:1061`).
- `stream.chunk`'s `firstChunk` is determined per part, not per request (`bootstrap/src/forge-protocol-v4/conversation-telemetry-facts.ts:424-447`). Window Host tracks the first-chunk time per `requestId` itself.
- The model completed event carries usage and `timeToFirstContentMs` (`contracts/src/model/index.ts:217-229`); the old telemetry fact dropped them.
- Request purpose is distinguishable: `model.request.status` carries `querySource` (main turn `main_turn`, title `session_title`, compact `compact`, subagent `subagent`, etc., from request trace attributes). `usage.delta` carries no `querySource` and is not used for TPS.

**P1 handling (compatibility decision)**: the precise data is not added to the existing `model.request.status`; it becomes an independent live fact `model.request.metrics` delivered over a new notification `v4/telemetry/model-request-metrics`.

- Reason: every branch of `conversationTelemetryFactSchema` is `.strict()`. When an old App parses an unknown field, the whole fact fails `safeParse`, logs a warn, and **drops the entire fact** (`services/src/spark-agent/forgeAgentService.ts:2730-2745`). A remote workspace's CLI can be newer than the App; adding fields to the completed fact would make old Apps drop all of `model.request.status` and break telemetry. Adding a new `kind` to the same notification would make old Apps log a warn per request.
- When an old App sees an unknown notification method, the notification handling chain finds no matching branch and ignores it without logging. So the new notification has no effect on old Apps; a new App with an old CLI simply never receives this notification, and Window Host only has the streaming estimate.
- For the shape and trigger rules see "Model request metrics" in the [V4 conversation telemetry compatibility spec](../monitoring/conversation-telemetry-v4.md). The App subscribes via `IForgeAgentService.onDynamicModelRequestMetrics`.

## 11. Sample plugin: context-inspector

> Migration (2026-11-07, [Plugin publishing](./plugin-publishing.md) §6): the source lives in the `forge-plugins` marketplace repository at `ui-plugins/context-inspector`, installed from the plugin store, with the plugin id carrying the marketplace id. The sample and its use case PLM-EXT-2C in z-code have been deleted; the host capabilities it asserted moved to fixture case PLM-EXT-2B (see "Sample plugin moved out" in the [coverage matrix](../testing/plugin-management-lifecycle-e2e-coverage-matrix.md)). The plugin's own page only does build, manifest validation, and manual acceptance ([Plugin publishing](./plugin-publishing.md) §6.1). The text below is its design, recording how the host capabilities are used.

It used to live at `examples/plugins/context-inspector/`, loaded via `plugins.dirs` in `~/.spark/cli/config.json` (user decision: in-repo local plugins, nothing built in), with plugin id `context-inspector@inline`.

- To the left of the composer ring, shows the current session's main-turn request `tok/s` (`composer.status`, set per session scope). Only the accurate value after the request ends is shown (`phase: "final"`, provider-reported output tokens ÷ generation duration); the streaming estimate is not shown and the slot keeps the previous request's accurate value (user decision, 2026-11-06: no estimates while output is streaming). The host's `models.onDidGenerate` still pushes streaming estimates (§10); hiding them is the plugin's choice. The hover text is the model id, rate, output token count, and time to first token, localized to the App language (`ctx.env`: Chinese 「输出 N tok · 首 token 用时 X 秒」, English "N output tok · TTFT X s"); when the language changes, the extension rewrites the latest hover text for each session via `env.onDidChange`. Clicking runs a command that opens the context view via `ctx.views.open`. When the session has not generated yet, no text is set and the slot does not appear (§6 "only shown when `text` is set").
- The "Extensions" section of the launch page opens the "Context composition" view: model, phase (rehearsal / latest request), estimated total and context window, remaining tokens, per-category proportion bars, and the category list (Chinese and English names, tokens, share). Expanding a category shows the entries with the largest footprint (tool names, skill names, instruction files), 8 by default, with a "show N more" for the rest. The draft state shows a rehearsal of the first request; after an established session changes model, it shows the rehearsal of the next request; after a request, it shows that request's composition.
- The view's numbers (user decision, 2026-11-06: the total must match the App's composer usage ring):
  - Total: use `providerContextTokens` from the latest request when present. It equals the ring's "used" (V4 state `usage.contextWindow.usedTokens`, `renderableTaskUsage.used` in `packages/ui/src/chat-input-toolbar/contextUsage.tsx`) because the CLI computes both with the same function on the same provider usage (`getModelUsageContextTokens`): input + this reply's output. The plugin does not add input and output itself.
  - With only `providerInputTokens` (old CLI), the total uses it and is short of this reply's output compared to the ring. With neither (a rehearsal, or the provider reported no usage), the total is the CLI estimate, labeled 「估算」/「Estimated」 next to it.
  - The used share, remaining tokens, and the empty segment of the proportion bars are all computed from this total: remaining = `max(0, contextWindow - total)`.
  - Category tokens: the CLI-estimated shares are apportioned onto the provider's input (`round(category estimate × providerInputTokens / estimated total)`); entries are apportioned the same way. The category column header is labeled 「估算」/「Estimated」.
  - "Latest reply": when `providerContextTokens - providerInputTokens` is greater than 0, a final row is appended to the category list (「最近一次回复」/「Latest reply」), which is the provider-reported output tokens, with no entries. It becomes part of the next request's context.
  - Share columns are all computed against the total, so the rows add up to 100% (modulo rounding).
  - When the total uses the provider number, a separate item at the bottom right shows the CLI's raw estimated total (「估算 2.7万」/「Estimated 27K」) for comparison.
  - The CLI estimate and the provider count can differ a lot: in one measured session the estimate was 27K while the provider reported 14K. Improving the estimator is out of scope here.
  - The page writes the total's source into `body`'s `data-headline` (`provider` / `estimate`), `data-total` (the total), and `data-estimated` (the raw estimate); E2E reads the DOM and compares against the ring.
- The view uses style one (host helper) and does not depend on the MCP SDK:
  - The `snapshot` tool returns `{ status, sessionId, isDraft, composition }`; the resource `ui://<pluginId>/context/state` serves only as a change signal.
  - The session the view looks at: when the instance scope is a session, that session (the sidebar follows the focused pane, and the host rebuilds the instance on session change, §8); when the scope is a workspace or the app, the focused session within it.
  - The instance registers in `onDidOpen` and is removed on `onDidClose` (§16.11).
  - Refresh is event-only: when `context.onDidChange` hits the view's session, or when the view's target (session, presence in the report, draft-ness) changes in `workbench.onDidChange`, the extension calls `view.notify`; after receiving `resources/updated`, the page calls `snapshot` again, with only one call in flight at a time and notifications during it coalesced into one call after it finishes. No polling.
  - States: `ready`; `unsupported` (the session is in the workbench report but `context.get` returns `null`: old App or old CLI, or the session has no usable model yet), the page shows "Context composition is not supported in this version"; `unavailable` (the session is not in the report, e.g. a remote workspace); `no-session`. During draft first-send the session stays in the report (§16.11), so the page does not need to keep the previous composition.
- Page styling: the language comes from hostContext's `locale` (Simplified Chinese when it starts with `zh`, English otherwise); colors, font sizes, and radii all come from hostContext style variables and update with `host-context-changed` on theme switch. Proportion bars and categories are sorted by token count descending; the color scale is generated from the host foreground color's share over the background color (higher share, darker; same ordering rule as the ring), with no hard-coded brand colors. Page state is written to `data-*` attributes on `body` and category rows, so troubleshooting and E2E read the DOM.
- Build (pre-migration, inside z-code): `node examples/plugins/context-inspector/build.mjs` uses the repo-root esbuild to bundle `src/extension.ts` into ESM `dist/extension.js`, and bundles the page script `src/view/main.ts` as an IIFE inlined into `dist/view.html` (a sandboxed page cannot load other files from the plugin directory). Every build empties `dist/` first. The source has type-only imports (`@spark/shared/extension-host`, `@spark/shared/forge-protocol-v4`), the artifact is self-contained, and the plugin directory needs no `node_modules`. The plugin root's `package.json` declares `"type": "module"` (the extension process loads `main` as ESM). `dist/` is not committed to git.
- Type checking (pre-migration): the sample's `tsconfig.json` references `packages/shared` and compiles against the real `ExtensionContext` and `ContextComposition`; the root `pnpm typecheck`'s `tsc -b` list includes it. After migration, `@forge-dev/plugin-api` is installed from npm and built in the marketplace repository; the root typecheck no longer includes it.
- The slot text is only a number and a unit, shared across Chinese and English; the hover text is localized via `ctx.env` (P2a, §16.11).

## 12. Lifecycle

### 12.1 The extension process

```text
       spawn
  ──────────────► ready ─────────────► connected to Window Host
                    │
   crash or hang ──┤
                    ▼
   within budget?── yes ──► restart after backoff (gen + 1)
        │
        no
        ▼
     stopped (no more automatic restarts; the launch page shows "Extensions stopped")
        │
   reload ──────► reset the budget, restart (gen + 1)
```

- Every start increments `gen`. Messages, connections, and view instances from the old generation are all invalidated.
- Start timing: spawned when the first Window Host reports the service ready (L0 `extension-host/window-ready`). Without a Window Host there is no plugin manifest, so spawning earlier is useless, and it stays off the first-window startup critical path.
- States Main pushes to Window Host: `starting` (starting up: reading network settings, forked, not ready yet), `running`, `restarting` (in backoff), `stopped` (budget exhausted).
- **Crash budget**: at most 3 automatic restarts within 5 minutes, with backoff of 1s, 2s, 4s; on the 4th crash it stops and does not restart automatically. The limit is derived from the length of the backoff table; the two have a single source.
- **Liveness probe**: Main sends a probe over parentPort every 5 seconds. Three consecutive misses (15 seconds) mean a hang: kill the process and count it against the crash budget. The probe is answered by the extension process's event loop, so even an extension stuck in an infinite loop is detected. All builds behave the same (P1 does not support breakpoint debugging of the extension process).
- **Environment variable allowlist**: the extension process does not inherit Window Host's environment (it contains telemetry credentials and OAuth configuration, `main/desktopRuntimeEnv.ts:160-172`). Only these are passed: `PATH`, `HOME`, `USERPROFILE`, `TMPDIR`, `TEMP`, `TMP`, `LANG`, `LC_ALL`, `LC_CTYPE`, `SystemRoot`, `windir`, `APPDATA`, `LOCALAPPDATA`, `NODE_ENV`, plus `SPARK_PROCESS_LABEL=extension-host`. The allowlist is defined in one place in the supervisor. Proxy, No Proxy, and `NODE_EXTRA_CA_CERTS` are not in the allowlist; they are injected only from the settings page (see the next item).
  - Fact: the system also injects a few keys when the child process starts; they do not come from Window Host's environment and contain no credentials. On macOS these are `MACH_PORT_RENDEZVOUS_PEER_VALDATION` (Chromium child process launcher) and `__CF_USER_TEXT_ENCODING` (CoreFoundation). The allowlist constrains the environment Main passes to the extension process; it does not scrub these system keys.
- **Network follows the settings page** (P4 H3, §18.1): before each extension process start, the supervisor reads the settings page's HTTP proxy, No Proxy, and custom certificate once via Main's settings service (the same `~/.spark/v2/setting.json` that Window Host reads). The translation is the same as what the CLI does for tool subprocesses (`apps/spark-cli/packages/adapters/src/network/subprocess-env.ts`):
  - Proxy: a bare `host:port` gets `http://` prepended, written to `HTTP_PROXY`, `HTTPS_PROXY`, and both lowercase forms. No Proxy: split on commas, drop empty entries, write `NO_PROXY` and `no_proxy`. The certificate path is written to `NODE_EXTRA_CA_CERTS`.
  - Only the settings page is authoritative (user decision, 2026-11-05): same as the CLI, the proxy, No Proxy, and certificate come only from the settings page; when the settings page is blank, connect directly and do not read same-named shell environment variables. Both cases are written (Node's env proxy prefers lowercase); Windows variable names are case-insensitive, so only one copy is written there. If reading settings fails, log a warn and treat as blank (direct connection). Logs only record whether each item is configured by the settings page, never addresses or paths.
  - At extension process start, before any extension loads, call `http.setGlobalProxyFromEnv()` once (provided by Node 24.21 in Electron 44, no alternative needed); the global `fetch` and `http(s).request` then honor the env proxy and No Proxy. This is global state, called only by the host. When the proxy address is invalid, only the error code is logged; extensions still load and requests go direct. `NODE_EXTRA_CA_CERTS` is read by Node at process start and verified to work in utilityProcess (Electron 44.7.0: an https request to a self-signed CA succeeds after setting it and fails with `UNABLE_TO_VERIFY_LEAF_SIGNATURE` without it; in PLM-EXT-H3, through an MITM proxy with a different CA in the environment, it fails with `CERT_SIGNATURE_FAILURE`).
  - Changing settings takes effect via "Reload extensions" (re-read on every start), and also on App restart. An extension plugin's MCP services are started by the CLI with networking injected by the CLI, not through this path (§18.2 "Network").
  - Logs only record each item's source: `network proxy=settings|env|none noProxy=… ca=…`; the extension process additionally logs `environment proxy: enabled|not configured`. Never log addresses or paths: a proxy address may carry credentials.
  - Reading settings is async: the `starting` state is pushed before the read begins (meaning "starting, not ready yet"); if a restart or exit happens while reading, that generation is discarded and never forked.
- **Planned restart**: when the manifest of an activated extension changes (upgrade, manifest edit), Node cannot unload the loaded modules, so the extension process asks Main to restart. Planned restarts do not count against the crash budget.
- **Reload**: the command center's `app` section gains "Reload extensions" (`packages/ui/src/quickpick/quickPickCommands.ts`); the launch page's "Extensions stopped" row offers the same action. The chain: Renderer → `IExtensionsService.reload()` → Window Host → Main over parentPort → Main performs a planned restart and resets the crash budget. It does not go through the extension process, so it works even when the extension process is hung or stopped. When developing a plugin, use this instead of restarting the whole App after changing code.
- **Window Host disconnect**: capability calls return `host-unavailable` and subscriptions pause. Extension code keeps running and dynamic values stay in the extension process's memory. When Window Host is ready again, Main re-introduces them; the extension process pushes a full snapshot and re-subscribes to the capabilities still being listened to.
- **Exit**: hooked into `prepareAppQuit`'s parallel shutdown (`main/index.ts:1287-1332`). Main sends dispose; extensions' `deactivate` shares a 1-second budget; Main force-kills after 1.5 seconds.
- **Logging**: the extension process sends logs over parentPort; Main writes them with an `[extension-host]` prefix into `~/.spark/v2/logs/<date>.log`, following `hostLogRelay.ts`. The same lines also go into the supervisor's ring buffer for the log console (§16.8).
- **Build**: following the scheduler, add a tsup target (`tsup.config.ts:378-406`), `tsconfig.extension-host.json`, the dev ready marker, the E2E artifact manifest (`scripts/ensure-e2e-desktop-build.mjs:30-66`), and the module path in `desktopRuntimeEnv.ts`.
  - Resource-role registration in `resourceManagerWindow.ts` is deferred: adding a role means changing the shared `PROCESS_RESOURCE_ROLES` (`shared/src/processResourceTelemetry.ts`), i.e. the `process_role` values in resource telemetry, which is a telemetry change that needs separate acceptance through the telemetry process. Until then, the extension process's resources count under `chromium_other`.
  - Fact: the scheduler currently has a few inconsistencies — the dev ready marker type does not include it (`tsup.config.ts:238`), `scripts/dev.mjs:14-16` only waits for three markers, and the production build's cleanup list does not include it (`run-production-build.mjs:14-25`). The extension process does not copy these omissions.

### 12.2 A single extension

- **Activation is a transaction**: registrations made during `activate` are buffered and take effect together on successful return. On throw or after 10 seconds, everything is discarded, the extension enters `failed`, and it is not activated again within this extension process. The reason is written into the snapshot and visible on the launch page (§6).
- States: `resolved` → `activating` → `active`; or `failed`, `invalid` (manifest not valid), `incompatible` (`engines.forge` incompatible).
- Activation timing:
  - `onAvailable`: activated when the extension first appears in the plugin manifest within this extension process. App start, mid-run install or enable, and planned restart or reload all satisfy this.
  - `onCommand`: activated on first command execution.
  - `onView`: activated on first view open.

## 13. Plugin manifest and changes

- Window Host reads enabled plugins with `IPluginManagementService.listPlugins({ configScope: "user" })` and hands them to the extension process: plugin id, name, version, root directory. Setting values are not delivered with the declaration; extensions read them via the `settings.*` capabilities (§16.7). Filters: `enabled`, `enabledSource` is not `workspace`, and the package is materialized (no `packageStatus: "missing"`). Window Host reads and validates each plugin's `plugin.json`; the extension process only receives valid, compatible extension declarations (§16.1); in P1 the extension process read them itself. Manifest directory priority is the same as the CLI's (`.forge-plugin`, `.claude-plugin`, `.codex-plugin`).
- After every Main introduction (new generation or Window Host reconnect), Window Host pushes the full extension declarations once.
- Change signals come from successful returns of Window Host's plugin management service (§3.4). Window Host re-reads the static table and re-pushes the full extension declarations; the extension process diffs them, activates newly appeared extensions, and deactivates disappeared ones; when an activated extension's declaration changes, it requests a planned restart (§12.1).

**Decision (confirmed)**: extensions have no workspace level; they are global by default. Only **user-level enablement** is honored. Reasons:

1. The extension process is unique per App and belongs to no workspace, so "enabled in workspace A, disabled in workspace B" is impossible.
2. A remote workspace's plugin package lives on the remote host; the local extension process cannot reach it.
3. Workspace configuration can go into Git (`docs/plugins/workspace-level-plugin-architecture.md` §1). Letting a cloned repository decide what code a local resident process runs is too risky.

Workspace-level enablement still controls session-loaded components such as MCP and skills; it just does not activate extension code.

## 14. Later-phase notes

Before each phase starts, complete its design in the corresponding section here, then implement. New capabilities always find a backend per §3.5 and are added to the capability table per §7.2.

- **P2 plugin entry points, settings, and log console**: detailed design in §16.
- **P3 plugin session operations and type package**: detailed design in §17.
- **P4 sample plugin and docs**: detailed design in §18. Developer docs are deferred until after P3d.
- **Plugin publishing**: type package publishing, version gates, and moving the sample plugin to the marketplace repository; see [Plugin publishing](./plugin-publishing.md).
- **P5 other capability exposure**: plugin management, scheduled tasks, MCP configuration, models and providers; all backends are ① existing services (§3.5), only adding rows to the capability table. MCP configuration only talks to Window Host's `IMcpSyncService`, not Main's copy, and no third copy is added.

## 15. Acceptance (P1)

New desktop E2E under `packages/desktop/test/e2e/plugins/manual-review/pending/`, loading plugins with an isolated HOME and `plugins.dirs`. Done only when everything genuinely passes on the desktop side.

| Item | Case                                                                                            | Plugin                                                                       |
| ---- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1–3  | PLM-EXT-2C (deleted 2026-11-07 when the sample moved out); the host side is covered by PLM-EXT-2B | Sample in the marketplace repository `ui-plugins/context-inspector`, manual acceptance |
| 4–10 | PLM-EXT-2A `plugin-extension-host-runtime.test.ts`, PLM-EXT-2B `plugin-extension-views.test.ts` | Pure JS fixture plugins (infinite loop, invalid manifest, incompatible version, environment variables need a dedicated plugin) |

Item 9's screenshots exist on both sides: 2C covers the sample's view and `composer.status`, plus the collapsed narrow toolbar; 2A / 2B cover the fixture plugins' slots, launch page, and views. For scenarios and evidence see the [case catalog](../plugin-management-lifecycle-case-catalog.md) and the [coverage matrix](../testing/plugin-management-lifecycle-e2e-coverage-matrix.md).

1. In the draft state, open "New tab"; the extensions section has "Context composition"; opening it yields an `extension-view` tab showing categories such as system prompt and built-in tools, with non-zero values. **After opening the rehearsal, the draft is still a draft** (it did not become a persistent session).
2. Send a message: during streaming the composer shows `tok/s` changing; after the end it switches to the accurate value. The view refreshes automatically and message categories appear.
3. Switch models: the view shows the new model.
4. Kill the extension process: it restarts automatically, and the slot and view rebuild.
5. Hang and reload: a test plugin writes an infinite loop in a command. Within 15 seconds it is judged hung and restarted; after triggering until the budget is exhausted, the launch page shows "Extensions stopped"; running "Reload extensions" from the command center restores it.
6. Problem extensions are visible: one test plugin with an invalid manifest and one with an incompatible version show "Invalid manifest" (hover shows the field path) and "Incompatible version" on the launch page respectively.
7. Environment variables: the test plugin writes `process.env` key names to the log. Only allowlisted keys appear in the log.
8. Quit the App: the extension process ends within the exit shutdown, with no leftover process.
9. Light/dark theme and Chinese/English screenshots. Web and phone remote control do not show the slot.
10. Runtime evidence: the log shows the extension process lifecycle, activations, and contribution-table generations. During streaming, the contribution-table snapshot's `rev` only increases with increments, with no full-snapshot pushes.

## 16. P2: plugin entry points, settings, and log console

> User decision (2026-11-05): static declarations move to Window Host; entry points are uniformly written in the manifest top-level `slots`; sensitive setting values are stored in a CLI private file; an extension can only read its own plugin's sensitive values.

### 16.1 Static declarations belong to Window Host

P1 had the extension process read `plugin.json` and merge static declarations with dynamic values into one snapshot. When the extension process stops, the snapshot is cleared and all entry points disappear together. P2's entry points also include MCP App plugins without extension code, and they must not disappear because some other extension hangs.

| Data                                                                           | Sole owner                          |
| ------------------------------------------------------------------------------ | ----------------------------------- |
| Static declarations: `slots`, `extension` commands and views, manifest state (invalid, incompatible) | Window Host's `extensions-service` |
| Extension runtime state (activating, active, failed) and slot dynamic values   | Extension process                   |

```text
CLI plugins/list ──► Window Host: read each plugin's plugin.json (async), validate with the protocol module's schema
                      → static table {rev, plugins[manifest state, items, commands, views]}
                      ├──► Renderer: static table
                      └──► Extension process: only plugins with a valid, compatible extension (root dir, main, declared ids)
Extension process ──► Window Host ──► Renderer: runtime state + dynamic values (gen/rev, same as P1)
Renderer: static table ⊕ runtime state ⊕ dynamic values → slots
```

- Extension process stopped: all static entries still display. Entries whose target is an extension (view, command) show "Extensions stopped", and clicking changes to "Reload". MCP App entries are unaffected.
- The extension process no longer reads `plugin.json`. There is exactly one parser.
- Re-read timing: plugin manifest changes (startup, successful plugin-management returns) and "Reload extensions". No file watching.

Implementation (P2a, done):

- **Reading and validation**: `extensions-service`'s `manifestReader.ts` asynchronously reads the first existing `plugin.json` per the CLI's directory priority; the protocol module's pure function `resolvePluginManifest` validates it and produces one static-table entry and the extension declaration. Every plugin in the plugin manifest is in the table, including plugins without an `extension` key.
- **Static table shape** (`extensionStaticTableSchema` in `extension-host-protocol`):

```ts
interface ExtensionStaticTable {
  rev: number; // monotonically increasing within one Window Host, full replacement
  plugins: Array<{
    pluginId: string;
    name: string;
    version?: string;
    extension: // null when there is no extension key
      | {
          state: "ok";
          main?: string;
          activationEvents: string[];
          commands: StaticCommand[];
          views: StaticView[];
        }
      | { state: "invalid"; path: string; reason: string }
      | { state: "incompatible"; required: string; reason: string }
      | null;
    slotItems: Array<{
      id: string; // global item id
      pluginId: string;
      slot: ExtensionSlotId;
      order: number;
      icon?: string;
      title?: LocalizedText;
      target: { kind: "view" | "command" | "surface" | "tool"; id: string }; // view and command are global ids
    }>; // only usable items
    problems: Array<{ path: string; reason: string }>; // unusable items, unreadable manifests
    ignored: Array<{ path: string; reason: string }>; // unknown slot ids, diagnostics only
  }>;
}
```

- **Extension declarations** (`extensionDeclarationsSchema`, via `IExtensionHostChannel.setDeclarations`): one entry per valid, compatible extension `{ pluginId, version?, rootPath, main?, activationEvents, commands, views, slotItems }`, where the last three use local ids. The extension process uses it to decide whether `register` / `slots.update` / `open` were declared; when a declaration changes, an activated extension requests a planned restart. Setting values are not in the declaration (P2d removed the leftover, never-used `userConfig` from P1), and setting changes do not restart extensions.
- **Push**: the static table and the contribution table travel the same stream `IExtensionsService.onDynamicContributions`, with message `kind: "static"`. On subscribe, the current static table arrives first, then the current snapshot (or `detached`). Re-reads and declaration pushes are serialized inside Window Host: a push at introduction time is queued after in-flight re-reads, so the extension process always receives the latest copy. "Reload extensions" first asks Main to restart, then re-reads, without waiting for the CLI.
- **Merge**: the Renderer's `extension-slots` holds only the three latest pieces of data (static table, contribution-table snapshot, extension process state); merging happens only in `domain/slotSelectors.ts`: `selectSlotEntries(sources, slot, scope)` returns `{ item, pluginName, value, hostStopped }[]`. Entries of extensions that failed activation are not returned (the problem row shows the reason); entries whose dynamic value is `visible: false` are not returned; when the extension process is stopped, entries targeting an extension carry `hostStopped`. A new slot only adds one selector function; no second item table is maintained.

```text
Startup / plugin-management success / reload
  └─ Window Host: listPlugins → read each plugin.json → resolvePluginManifest
       ├─ static table rev+1 ──onDynamicContributions {kind:"static"}──► Renderer: replace static table
       └─ extension declarations ──setDeclarations──► Extension process: diff, activate, deactivate
                                          └─ snapshot / increments (runtime state, dynamic values) ──► Window Host ──► Renderer
Renderer: selectSlotEntries(static table, snapshot, extension process state) → slot components
```

### 16.2 Manifest: top-level `slots`

```jsonc
{
  "name": "gitlab",
  "mcpServers": { "gitlab": {} },
  "ui": {
    "surfaces": [
      {
        "id": "panel",
        "server": "gitlab",
        "resourceUri": "ui://gitlab/panel",
        "availability": "session",
      },
    ],
  },
  "extension": {
    "engines": { "spark": "^1.0.0" },
    "main": "./dist/extension.js",
    "contributes": {
      "commands": [
        {
          "id": "search-mrs",
          "title": { "zh-CN": "搜索合并请求", "en-US": "Search merge requests" },
        },
      ],
      "views": [
        {
          "id": "mrs",
          "title": { "zh-CN": "合并请求", "en-US": "Merge requests" },
          "icon": "git-merge",
        },
      ],
    },
  },
  "slots": {
    "nav.primary": [
      {
        "id": "mrs",
        "title": { "zh-CN": "GitLab", "en-US": "GitLab" },
        "icon": "git-merge",
        "target": { "view": "mrs" },
      },
    ],
    "composer.mention": [
      {
        "id": "mr",
        "title": { "zh-CN": "合并请求", "en-US": "Merge requests" },
        "target": { "command": "search-mrs" },
      },
    ],
  },
}
```

- `target` may have exactly one key: `view` (extension view id), `command` (extension command id), `surface` (`ui.surfaces[].id`), `tool` (tool name of the plugin's MCP server). Which kinds each slot accepts is in §16.3.
- Referencing a `view` or `command` while the extension is invalid or incompatible: only that entry is unusable, with the field path; the plugin's other entries are unaffected.
- Unknown slot id: ignored with a diagnostic, without making the plugin invalid (forward compatibility). Unknown fields inside an entry: that entry is invalid.
- P1's `extension.contributes.slots` is removed. No plugins have been published yet, so no compatibility is kept.

Implementation (P2a, done):

- Each `EXTENSION_SLOTS` entry declares `targets` (the accepted target kinds) and `maxItemsPerPlugin`; both manifest validation and rendering read it. P2a has only `composer.status` (command) and `sidePane.launcher` (view).
- Entries `{ id, target, title?, icon?, order? }` are validated as strict objects. Unusable cases with field paths: unknown fields inside an entry (e.g. `slots["composer.status"][0].titel`), exceeding the per-plugin limit (`slots["sidePane.launcher"][5]`), duplicate ids (`...[1].id`), a target the slot does not accept or that references an unusable view/command (`...[0].target.view`). Unusable entries do not enter the static table's `slotItems`; they are recorded in `problems` and Window Host logs a warn. Unknown slot ids go into `ignored` with an info log.
- The launch page problem row also shows unusable entries (§6): when the plugin's `extension` is fine and activation has not failed, it shows "Invalid manifest" with the first entry's field path.

### 16.3 Slot catalog (P2)

| Slot                | Location                 | Accepted targets | Scope   | Per-plugin limit |
| ------------------- | ------------------------ | ------------- | ------ | ---------- |
| `composer.status`   | Composer, left of the usage ring | command       | Session | 1          |
| `sidePane.launcher` | Launch page "Extensions" section | view          | Workspace | 5          |
| `nav.primary`       | Left navigation, below "Plugin marketplace" | view, surface | App    | 1          |
| `file.viewer`       | When opening a file      | view, surface | Workspace | 5          |
| `composer.mention`  | Composer `@` panel       | command, tool | Session   | 3          |

Open rules (timing differs, shape is the same):

- `view`: open an extension view tab (§8).
- `command`: execute an extension command. A command may return a JSON value, validated by Window Host against the slot's schema.
- `surface`: open an MCP App page; a session is required. If the focused pane has a session, use it; otherwise enter the root draft first and then open (the existing `handleOpenDraftPluginUi`, `app-shell/WorkspaceShellLayout.tsx:1433-1449`). For remote workspaces or when there is no plugin sandbox, keep the existing "not supported" notice.
- `tool`: only for `composer.mention`, see §16.6.

Implementation (P2b):

- `EXTENSION_SLOTS` gains `nav.primary` (view, surface, App, 1 per plugin) and `file.viewer` (view, surface, workspace, 5 per plugin). A slot's own entry fields are written in the catalog entry's `itemFields` (`file.viewer`'s `fileExtensions`); manifest validation reads them from the catalog, and slot ids are not hard-coded elsewhere.
- A `surface` entry is only shape-validated in Window Host, without checking whether the id exists in `ui.surfaces`: the owner of MCP App pages is the CLI (`IPluginUiBridgeService.listSurfaces`), and Window Host does not parse a second copy. If the lookup fails at click time, keep the existing "unavailable" notice (`settings.plugins.store.ui.unavailable`).
- The `surface` open flow exists in exactly one place (`extension-slots/adapters/useOpenSlotSurface.ts`), using the same primitives as the plugin marketplace's open flow:
  1. No plugin sandbox, no `pluginUiBridgeService`, remote workspace: notice "not supported" (`settings.plugins.store.ui.unsupported`).
  2. `listSurfaces` finds the page by plugin id and surface id.
  3. The focused pane has a session (`usePluginUiPaneTarget`, warm-up session for drafts): open the `plugin-ui` tab in that session.
  4. No session (e.g. the main view is not a conversation, or warm-up is not ready): hand to the Shell's `handleOpenDraftPluginUi`, which enters the root draft first; the draft's `SessionPane` opens it once the warm-up session is ready.

```text
Click a surface entry
  ├─ not supported (no sandbox / no bridge / remote) ──► "not supported" notice
  ├─ listSurfaces finds nothing ───────────────────────► "unavailable" notice
  ├─ focused pane has session S ───────────────────────► openPluginUi({ parentSessionId: S })
  └─ no session ─► handleOpenDraftPluginUi ─► startDraft + requestPluginUiOpen
                                              └─ SessionPane: warm-up session ready ─► openPluginUi
```

### 16.4 `nav.primary`

- Rendered after "Plugin marketplace" in `ProjectSidebarNavigation` (`project-sidebar/ProjectSidebarNavigation.tsx:52-64`), one entry per plugin, sorted by title.
- Clicking opens it in the right-side panel without switching the main view and without adding a `WorkspaceMainView`. There is no selected state.
- Hidden in phone remote-control mode, same as "Automation" and "Plugin marketplace" (same file, `:37`).

Implementation (P2b):

- Slot component `NavPrimarySlot` (`extension-slots/components/`). `ProjectSidebarNavigation` only mounts it after "Plugin marketplace", and does not mount it in phone remote control. The Shell passes it three things via the sidebar prop `navPrimarySlot`: the current task id (the Shell session from `usePluginUiPaneTarget`), `handleOpenDraftPluginUi`, and a way back to the conversation main view. Without the extension facade (Web), the component does not render.
- Entries: `selectNavPrimaryItems` (`domain/slotSelectors.ts`) takes them from `selectSlotEntries` (`visible: false` entries are not shown; view entries of extensions that failed activation are not shown; entries are not shown when the view target finds no view declaration). Title: entry `title` → view title (view target) → plugin name; `sortNavPrimaryItems` sorts by the title in the current language, ties broken by plugin id. Icons render only from the allowlist. The hover text comes from the dynamic value's `tooltip` (App scope).
- Click: when the main view is not a conversation, return to the conversation first, then open. Fact: the right-side panel only shows in the conversation main view (`useAnimatedResizablePanel({ open: workspaceMainView === "chat" && isSidePaneOpen })` in `app-shell/WorkspaceShellLayout.tsx`); a tab opened while staying on Automation or the marketplace would be invisible. This is not a new main view and has no selected state. `view` opens an extension view tab (same entry point as the launch page entry); `surface` follows the §16.3 flow.
- Extension process stopped: `view` entries still display, with a `bg-tag` "Stopped" and "Reload" (the navigation row is narrow, so short tags keep the title visible; the hover text and accessibility name are the full "Extensions stopped · Reload"); clicking reloads the extensions. `surface` entries are unaffected and open the page as usual (§16.1).

### 16.5 `file.viewer`

Entries have one extra field, `fileExtensions` (e.g. `[".csv"]`, case-insensitive). When a file opens, viewers are tried in order (`handleOpenCodeViewer` in `hooks/useAppPanels.ts`):

1. The existing official `.xlsx` route (`plugin-ui/officeViewerOpen.ts`); not migrated in this version.
2. Plugin-declared viewers. When multiple plugins declare the same extension, the first plugin id in lexicographic order wins, with a warn logged.
3. The existing built-in preview and code viewer.

- Only takes effect for files in local workspaces. Remote workspaces skip step 2.
- `view`: one view instance and tab per file (the key includes the file's relative path), titled with the file name. The view instance gets an extra `view.input = { kind: "file", path, workspace }`.
- `surface`: follows the Office route's flow, with the route table changed to "built-in `.xlsx` constant + manifest declarations". After the page is ready, call the page's `open_document({ path })` tool. This is the MCP App viewer convention; the developer docs spell it out.

Implementation (P2b):

- Manifest field: `fileExtensions` is 1–20 extensions, each starting with `.` followed by letters, digits, `.`, `_`, `-` (e.g. `.csv`, `.tar.gz`). When missing or malformed, the entry is unusable with the field path (e.g. `slots["file.viewer"][0].fileExtensions[0]`); entries of other slots that carry it are judged unusable as unknown fields. Static-table entries carry the lowercased `fileExtensions`.
- Lookup: `selectFileViewer(sources, fileName, workspace)` (`extension-slots/domain/slotSelectors.ts`) computes once when a file opens, reading the latest store snapshot at `useFileViewerRouter` call time (no render subscription). Within one plugin, the first entry wins (by `order`, then id); across plugins declaring the same extension, the first plugin id in lexicographic order wins, with one warn per static table (`[extension-slots] file viewer conflict`). When the extension process is stopped, `view` entries do not participate in selection (the view cannot open); if no other entry is usable, fall through to step 3. Extensions that failed activation are already not returned. A file name ending with any of the entry's extensions matches (e.g. `.tar.gz`); there is no longest-extension-first rule.
- Wiring exists in exactly one place, the file routing in `useAppPanels.ts`: `handleOpenCodeViewer` and navigation inside the file-manager tab (`handleNavigateFileManager`) share it, and both are "open a file".
- Local workspaces only: the same check as the `.xlsx` route (the file belongs to the current Shell's local workspace, with no remote session), with strict relative-path resolution (`resolveOfficeViewerDocumentPath`; outside the workspace or escaping it falls through to step 3).
- `view`: tab id `extension-view:<view global id>:file:<relative path>`; reopening the same file focuses the same tab; the title is the file name; the icon comes from the view declaration. The tab carries `input = { kind: "file", path: <relative path>, workspace }`; `prepareView` passes it to Window Host, which validates it against the protocol's `extensionViewInputSchema` and hands it to the extension process via `openView`; the extension receives `view.input` (`ViewInstance.input`, absent when opened from the launch page or `views.open`). `path` is a workspace-relative posix path; the absolute path is `workspace.workspacePath` plus it.
- `surface`: the same flow as `.xlsx`. Route table = `matchOfficeViewerSurfaceRoute` (built-in constant, checked first) + manifest declarations. A session is required (the focused pane's session, warm-up session for drafts); without one, fall through to step 3, same as `.xlsx`. The tab creates one instance per file (`instanceId: file:<relative path>`); after the page is `running`, the host calls `open_document({ path: <relative path> })` once on its behalf, and the result is delivered to the page via `ui/notifications/tool-result`; on tool error, call exception, or the page not ready within 30 seconds, fall back to step 3.
  - The panel side originally subscribed to pending files only for Office surface ids (`isOfficeViewerSurfaceId`). With manifest declarations added to the route table, that check is removed: every surface tab subscribes by its own tab id, and only queued tabs receive the file.
- The tool call goes through the CLI's `mcp/uiCallTool`, same as the page calling a tool itself, and may ask for authorization first per the session's permission rules.

```text
Open file (handleOpenCodeViewer / file-manager navigation)
  ├─ 1. .xlsx built-in constant ──────► official spreadsheets panel (unchanged)
  ├─ 2. plugin viewer (local workspace, resolvable relative path)
  │     ├─ view ────► extension-view tab (one per file, view.input = {kind:"file", path, workspace})
  │     └─ surface ─► plugin-ui tab (one per file) ─ page running ─► open_document({ path })
  │                                                    └─ error / timeout ─► 3
  └─ 3. built-in preview and code viewer
```

### 16.6 `composer.mention`

- The `@` panel adds one group per entry, named with the entry title. Candidate shape: `{ id, label, description?, icon?, insertText }`, at most 50 items, `insertText` at most 4000 characters.
- Selecting one inserts a mention block serialized as the literal `insertText` (`mentions/promptSerialization.ts`). The CLI is unchanged; it receives plain text.
- `command` (extension): Renderer → `IExtensionsService.provideMentionItems({ entry, query, scope, seq })` → extension command with argument `{ query }`, returning candidates.
- `tool` (MCP App): a session is required (warm-up session for drafts). New CLI method `plugins/mentionItems { sessionId, pluginId, tool, query }`; the CLI calls the plugin's tool on that session's MCP connection and returns `structuredContent.items`, validated against the schema. When an old CLI returns method-not-found, the group is not shown.
- No cancellation is designed. Each query carries an incrementing `seq`, and the Renderer only adopts the latest result.

Implementation (P2c):

- **Slot catalog**: `composer.mention` accepts `command` and `tool`, session scope, 3 per plugin. The catalog entry gains a `commandResult`: the schema of a command target's return value. Here it is `forgePluginMentionItemsSchema`, the same one the CLI uses to validate tool results (`plugin-host-queries` module). Slots without a `commandResult` ignore command return values (`composer.status` clicks behave as before).
- **Command arguments and return values**: `CommandCall` gains `args?`; `composer.mention` passes `{ query }`. The command returns a candidate array. The `extension-host` channel's `executeCommand` now returns the command's return value (its parameter `commandInvocationSchema` = the Renderer's `{ commandId, scope }` plus `args`). The return value travels back as JSON; when it cannot be serialized, treat it as `undefined` and log a warn, otherwise the RPC reply fails and even clicks would error. Argument-carrying invocations are keystroke-level queries, so the extension process no longer logs a `run command` info for them.
- **Facade**: `IExtensionsService.provideMentionItems({ entry, query, scope, seq })` returns `{ seq, status: "ok", items } | { seq, status: "unsupported" } | { seq, status: "error", code }`. The input and result schemas live in the protocol module `mention.ts`. Errors are not thrown to the Renderer: `@spark/rpc` only carries error text across processes, and the Renderer needs to branch on codes. Window Host only honors usable `composer.mention` entries from the static table (otherwise `not-declared`):
  - `command`: extension process not connected → `host-unavailable`; command throws → `command-failed` (reason in the extension log); return value fails the schema → `invalid-result` (the warn only records the schema path).
  - `tool`: the request carries `invalidateConnectionOnTimeout: false`: a first call may wait for user approval in the session, and waiting long does not mean the CLI is hung; the protocol client's default timeout (3 minutes) only fails this query and does not recycle the workspace's CLI. Scope is not a session → `no-session`; `getPluginMentionItems` returns `supported: false` (old CLI) → `unsupported`; a CLI error's `data.code` travels back verbatim (e.g. `plugin_mention_tool_denied`); session not in the CLI's memory (`-32004`) or no running CLI → `session-unavailable`.
  - Logging: one debug per query (entry, target kind, seq, item count or error code, elapsed); errors additionally log a warn (entry and error code). Neither logs the query or candidate contents.
- **Renderer** (`extension-slots/adapters/useComposerMentionSlot.ts`): each entry holds only "the latest issued query (key and seq)" and "the latest adopted result".
  - Query key = scope + query. A new query is issued only when the key changes; a result is adopted only if its seq is still the entry's latest seq, and later-arriving older results are dropped.
  - While a new query is in flight, the previously adopted candidates keep showing; when there is no result yet, show loading.
  - Closing the panel does not clear results, and the same key is not re-issued. Reason: a `tool`'s first call pops an approval in the session, the approval card replaces the composer, the editor loses focus, and the `@` panel closes with it. If reopening re-issued, then after a denial or an "allow once", every open would pop the approval again and the result would never be seen. The cost: typing the exact same query again in the same composer shows the previous result; typing one more character re-queries.
  - The group is not shown on: `unsupported`, empty results; a `tool` entry without a session or in a remote workspace (the extension facade is on the local Host, and remote sessions are not in the local CLI). `command` entries work as usual in remote workspaces (the extension runs locally).
  - Errors: one row inside the group (`plugin_mention_tool_denied` shows "Plugin tool call denied", other codes show "Failed to load candidates"), without affecting other groups. Extension process stopped: a `command` group shows one "Extensions stopped" row and no query is issued.
  - Entries come from `selectComposerMentionEntries` (`domain/slotSelectors.ts`). Group name: entry title → command title (`command`) → plugin name. Queries depend only on the entry id list and do not re-issue on dynamic-value increments. The command scope is shared with `composer.status`'s `composerCommandScope`.
- **`MentionPlugin`** only gains one candidate source (`extension-slots/adapters/useExtensionMentionGroups.ts`, candidate row `components/ExtensionMentionOptionContent.tsx`), only in the `@` panel, using the immediate query (not the built-in groups' deferred query: when the panel has just opened, the deferred value is still the previous empty string, which would issue one extra query, and a tool entry would pop one extra approval because of it): groups are placed after the built-in groups and always show their name (`MentionResultGroup.showHeader`). Candidate row: allowlist icon + label + description; duplicate candidate ids within one group keep only the first. Selecting inserts a mention block of the `extensions` category: it displays the `label`, with the plugin icon and plugin color, and serializes to the literal `insertText`.

```text
Type @query (MentionPlugin, deferred query)
  └─ useComposerMentionSlot: scope + query changed → that entry's seq + 1, recorded as latest
       └─ IExtensionsService.provideMentionItems({ entry, query, scope, seq })
            Window Host: look up the composer.mention entry in the static table
              ├─ command ─► extension process executeCommand({ commandId, scope, args: { query } })
              │               └─ return value ─► validated by EXTENSION_SLOTS["composer.mention"].commandResult
              └─ tool ────► IForgeAgentService.getPluginMentionItems (CLI plugins/mentionItems,
                            the session's authorization chain; the first call may pop an approval in the session and the request keeps waiting)
            ◄─ { seq, status: ok | unsupported | error }
  Renderer: seq is still the entry's latest → adopt; otherwise drop

Known limitation (CLI, runtime evidence in PLM-EXT-P2C): a draft's warm-up session is not persisted, so choosing "Always allow this project" only lets this one call through and logs `Project permission update skipped without persisted session`; the next query in the same session still asks. Only after the first message is sent is it remembered per project.

Approval and the panel (tool first call):
  @q ─► query seq=1 ─► approval pops in the session, composer hidden, panel closes (result kept, not cleared)
        user responds ─► seq=1's result arrives, still the latest → adopted
        back to the composer, panel reopens, key unchanged → no re-issue, the result (or "denied") shows directly
```

### 16.7 Plugin settings

- The settings UI reuses the existing `settings/PluginConfigControls.tsx`; no session is needed.
- For sensitive-value storage see "Sensitive Option Storage" in the CLI spec (`apps/spark-cli/docs/design/v2/plugin-compat.md`).
- The capability table gains two rows, both scoped to the caller's own plugin (the gateway injects the plugin id; there is no plugin id in the parameters):

| id                     | kind      | Backend | Return / event                                         |
| ---------------------- | --------- | ------- | --------------------------------------------------- |
| `settings.get`         | call      | service | Effective user-level values, including sensitive ones (`plugins/readUserOptions`) |
| `settings.onDidChange` | subscribe | service | `{ values }`, fired after this plugin's settings are saved or reset |
| `settings.update`      | call      | service | Writes this plugin's user-level settings (P4 H1, §18.1) |

- When an old CLI lacks `plugins/readUserOptions`, `settings.get` returns only non-sensitive values and logs a warn once.
- Sensitive values cross the same single-process boundary as §7.3: another extension could theoretically read them. The authorization UI and the developer docs spell this out.

### 16.8 Log console (implemented in P2e)

Implementation (P2d):

- **Capability table**: `settings.get()` returns `{ values }`, and the `settings.onDidChange` event is also `{ values }`; `values` is a `Record<string, string | number | boolean>`. Neither row takes parameters: the gateway hands the caller's plugin id (`CapabilityCallContext.pluginId`) to the handler. This is attribution, not a security boundary (§7.3).
- **Backend** (`extensions-service/settingsBackend.ts`, ① calls an existing service):
  - `get(pluginId)`: uses the Window Host in-process reader `getPluginUserOptionsReader(services)` (passed in via the `userOptionsReader` dependency of `createWindowHostExtensions`) to call `plugins/readUserOptions`. The reader is not on any RPC channel; structurally only the capability gateway can use it.
  - Old CLI (the reader returns `supported: false`) or no reader: take non-sensitive values from `plugins/list` (user view): manifest defaults (non-sensitive keys) ⊕ `configuredOptions`. One warn per Window Host.
  - `onDidChange(pluginId)`: pushed only to that plugin's subscribers; values are not read when there are no subscribers. No initial value is pushed on subscribe; the extension calls `get` first.
  - No values are logged. Logs contain only the plugin id and the key count.
- **Signal**: the plugin management service's success signal carries the action, plugin id, and scope: `onMutationSucceeded({ action, pluginId?, scope? })` (`action` matches the telemetry action name). Window Host re-reads the static table as usual on receipt; when the action is `configure` or `reset_config` and the scope is not `workspace` (extensions only honor the user layer), it also notifies that plugin's settings subscribers. Notifications run serially (read the values, then push), each queued after the previous, so subscribers always end with the latest values.
- No file watching: editing `~/.spark/cli/config.json` or `plugin-secrets.json` directly, or changing settings with the CLI, does not trigger `onDidChange` (consistent with the static table's re-read timing).

```text
Settings page save (PluginConfigControls → IPluginManagementService.configurePlugin, scope user)
  └─ CLI plugins/configure: sensitive keys go to plugin-secrets.json (0600), plain keys to config.json
  └─ success ─► onMutationSucceeded({ action: "configure", pluginId, scope: "user" })
       Window Host / extensions-service
        ├─ re-read the static table (unchanged)
        └─ settings: that plugin has subscribers ─► readUserOptions(pluginId) ─► onDidChange { values }
Extension: ctx.settings.get() ─► capability gateway (injects caller plugin id) ─► readUserOptions(own plugin)
                                                   └─ old CLI: non-sensitive values from plugins/list (one warn)
```

### 16.8 Log console

```text
Extension process ──parentPort──► Main supervisor: ring buffer (last 2000 entries, each ≤ 4KB) + writes the log file (unchanged)
                           │ appended entries are pushed in event-loop batches (setImmediate), no timer
                           ▼
                        Window Host: forwards only ──► Renderer
                           IExtensionsService.getLogs({ sinceSeq? })   snapshot
                           IExtensionsService.onDynamicLogs            append
```

- Main is the sole owner of the buffer. Logs survive an extension process crash. Entry: `{ seq, ts, level, gen, pluginId?, message }`, including the supervisor's lifecycle lines (no plugin id).
- The Renderer tracks the last `seq`. On a discontinuity (e.g. after a Window Host reconnect), it fills the gap with `getLogs({ sinceSeq })`.
- Sidebar tab type `extension-logs`, workspace-scoped, visibility follows `developer-tools`, one per pane. Entry points: the "Extension logs" row in the launch page's "Extensions" section, and "Open extension logs" in the command center.
- UI: filter by plugin and level; auto-scroll-to-bottom can be toggled; "Clear" clears only the view; copyable. Monospace font, follows `DESIGN.md`.

Refinement (P2e):

```text
Main supervisor                   Window Host (forwards only)             Renderer log store
────────────                    ─────────────────────                 ───────────────────
                                                                       ① subscribe onDynamicLogs
                                                                       ② getLogs({})
               ◄─ logs-request {requestId} ───────────────────────────
  reply with whole buffer ─ logs-snapshot {requestId, entries, lastSeq} ─► full replacement, lastSeq = reply's lastSeq
                                                                       (batches between ① and ②'s reply queue up, then dedupe-merge by seq after the reply)
  appends seq=n+1… ──setImmediate──► logs {entries} ─────────────────►  first = lastSeq + 1 → append
                                                                       first > lastSeq + 1 (e.g. Window Host reconnect)
               ◄─ logs-request {requestId, sinceSeq: lastSeq} ────────  → getLogs({ sinceSeq }) to fill, drop that batch
  reply with everything after sinceSeq ──── logs-snapshot ──────────►  the fill result wins: entries evicted from the ring buffer are not recovered
```

- Entry sources: an extension's `ctx.log.*` (with plugin id); the extension process's own logs, uncaught errors not attributed to a plugin, and every stdout/stderr line of the extension process (starting with `[stdout]` / `[stderr]`, no plugin id); the supervisor's lifecycle lines (fork, states, introduction, exit, backoff, hang, budget exhausted, planned restart, reload, no plugin id). An extension's `console.debug/log/info/warn/error` inside a plugin-attribution context (activation, commands, listeners, views all count) becomes a log with the plugin id, the level mapped from the method; output outside a plugin context (the host itself, dependency libraries) stays `[stdout]` / `[stderr]` lines.
- `seq` increments from 1 within Main's lifetime; `ts` is when Main received it (milliseconds); `gen` is the extension-process generation the line belongs to (supervisor lines take the generation they describe). `message` does not contain the log file's `[extension-host] gen=N [pluginId]` prefix; beyond 4KB (UTF-8 bytes) it is truncated and ends with `…[truncated]`. The log file still gets the full content, format unchanged.
- Only warnings about parentPort send failures go to the log file without entering the buffer: entering the buffer would trigger another push, looping when sends keep failing.
- Push targets are the same as for state pushes: every Window Host that has sent `window-ready` (the product has only one window). With no ready Window Host, entries only enter the buffer.
- `getLogs` is a single request/reply from Window Host to Main (`extension-host/logs-request` / `extension-host/logs-snapshot`, paired by `requestId`). Main replies on receipt, without waiting; Window Host keeps no copy, and in-flight requests fail when it exits or rebuilds. There is no timeout.
- Renderer: one log store per `IExtensionsService`; it subscribes when the first log tab mounts and unsubscribes when the last unmounts (collapsing the sidebar unmounts the content; expanding re-fetches the snapshot). At most 2000 entries are kept. When a snapshot fetch fails, queued batches are dropped and the next arriving batch triggers a new fetch; no timer-based retry.
- "Clear" records the current `lastSeq`, and only newer entries are shown afterwards; closing and reopening the tab and collapsing and expanding the sidebar all keep this, until the Renderer reloads. It does not affect Main's buffer or the log file. Filters and auto-scroll are per-tab state; they reset to defaults (all sources, all levels, auto-scroll on) when the tab content unmounts.
- Filters: source is "All sources", "Extension process" (lines without a plugin id), or a specific plugin id (listing plugins that appear in the current entries); level is "All levels", "Warnings and above", or "Errors only". Copy copies the currently filtered entries, one per line as `time level [source] message`.
- The launch page's "Extension logs" row only shows when the static table has a plugin with `extension` (any manifest state) or the extension process is stopped: without extensions the buffer only contains supervisor lines, which is not very useful. The command center's "Open extension logs" exists whenever the extension facade exists (desktop local Host), same as "Reload extensions".
- Nothing extra is printed: the UI only shows logs written by extensions and the host itself, never environment variables or configuration.

### 16.9 Module placement

| Module                    | Added in P2                                                                      |
| ------------------------- | -------------------------------------------------------------------------------- |
| `extension-host-protocol` | Top-level `slots` schema, target, three new slots, mention candidates, log entries, the `settings.*` rows |
| `extensions-service`      | Manifest reading and static table, mention routing, settings backend, log forwarding |
| `extension-host`          | Receives declarations from Window Host, no longer reads manifests; command return values |
| `extension-slots`         | Navigation group, file viewer routing, `@` groups, log tab                       |
| CLI                       | `plugins/readUserOptions`, `plugins/mentionItems`, sensitive-value private file  |

Existing files only get wiring: `ProjectSidebarNavigation` (one slot component), `handleOpenCodeViewer` (one query), `MentionPlugin` (one candidate source), tab-type registration in `workspaceSidePane.ts` etc.

### 16.10 Steps and acceptance

Each step enters the next only after its desktop E2E passes:

1. **P2a refactor** (done): static declarations moved to Window Host, manifest switched to top-level `slots`. P1's three cases (PLM-EXT-2A, 2B, 2C) all re-ran green; new assertions: after the extension process stops, the launch page's problem rows and static entries remain, and extension-targeted entries show "Extensions stopped" and "Reload" (P2a's two slots do not accept MCP App targets; MCP App entry assertions came with P2b); no gap in the on-screen session report during draft first-send; the sample's hover text follows the App language. Also fixed the three P1 API problems exposed by the context-inspector sample (§16.11).
2. **P2b navigation and file viewer** (done, PLM-EXT-P2B): one fixture for each target kind, extension view and MCP App page; tried both drafts and established sessions; `.xlsx` still uses the official route. The view's six methods were first split into `IExtensionViewsService` (§8); PLM-EXT-2A, 2B, 2C re-ran green.
3. **P2c `@` entries** (done, PLM-EXT-P2C): one group each for an extension command and an MCP App tool; fast consecutive typing only adopts the latest result; the text sent after selection is exactly `insertText`.
4. **P2d settings** (done, PLM-EXT-P2D): the CLI first wrote 7 tests per the spec, then implemented; E2E: after saving a sensitive value, `config.json` does not contain it, the extension's `settings.get` reads it, and another plugin's `settings.get` does not.
5. **P2e log console** (done, PLM-EXT-P2E): extension logs appear in real time; old logs survive an extension process kill; filtering and clearing. PLM-EXT-2A re-ran green.

### 16.11 API problems exposed by the P1 sample (fixed together in P2a)

While writing context-inspector, a plugin author had to work around three host problems. The sample is the template other plugin authors copy from, and these workarounds would be copied out, so they were fixed at the source (done in P2a; the workarounds in the sample and fixtures are deleted):

| Problem                                         | Workaround in the sample                     | Fix                                                                                                                                                                                                                  |
| ----------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Views had no "open" callback                    | The view instance was registered only when the page first called a tool or read a resource | `ViewDefinition` gained `onDidOpen?(view)`; style two's factory is itself the open callback, unchanged                                                                                                                |
| For ~360ms during draft first-send, the Renderer report lacked the session | The plugin itself judged "temporarily off screen" and ignored the change | Traced the handoff (warm-up session becoming the established session) at the source of the Renderer report so the pane's session no longer disappears during the handoff; deleted the corresponding workarounds in Window Host view rebuilding and in the sample. The data pump's "subscribe per workspace, additive only" rule has its own reason (off-screen workspaces may still have in-flight requests) and stays |
| `ctx` cannot read the App language              | Slot hover text could only be neutral wording | The capability table gained `env.get` (call, renderer) returning `{ locale }` and `env.onDidChange` (subscribe). The language only exists in the Renderer, following `workbench`'s report path                          |

Fix record (P2a):

- **`onDidOpen`**: `viewHost.ts` calls `ViewDefinition.onDidOpen(view)` after registering the instance and before connecting the server; on throw, this open fails, and the registered `onDidClose` still runs. The sample and fixtures now register instances here.
- **Draft first-send handoff**: the root cause was in the Renderer's warm-up coordinator (`promote()` in `v4/composer/useDraftSessionPrewarm.ts`). After the first send's `sendText` was accepted, it detached the draft slot and pushed `null` to subscribers at the same time, clearing the pane's `prewarmSessionId` immediately; the established `sessionId` only arrived after the Shell committed the new task (`onSessionCreated` after the task tree refreshed, then bound by the Shell). E2E runtime log (`desktop-e2e-20261105023450754-p85419-f37b6e75780fb657`):

```text
03.435  promote sess_2626…                 warm-up binding cleared
03.443  effective=null (sessionId=null, prewarm=null)  lease fell back to keep_warm
03.460  workbench report {"sessions":0}
03.480  commit (commitCreatedTask waited for the task tree refresh)
03.703  effective=sess_2626… (sessionId arrived)  lease reclaimed from keep_warm
03.704  workbench report {"sessions":1,"drafts":0}
```

The fix: `promote()` only detaches the slot and no longer notifies current subscribers; the pane keeps the promoted binding until the established session is bound (warm-up retired, generation changed). `useSessionPaneLease` was designed for "draft promotion reuses the warm-up lease", and this gap broke it. After the fix, the extension view tab's "reuse the previous session within the same workspace", the sample's `targetKey` `null` branch, and the page's "keep the previous composition for the same session" were deleted. The data pump's "subscribe per workspace, additive only" stays (off-screen workspaces may still have in-flight requests).

- **`env`**: the capability table gained `env.get` (call, renderer) and `env.onDidChange` (subscribe, renderer). The Renderer's `ExtensionViewsProvider` calls `IExtensionsService.reportEnv({ locale })` when the language changes; Window Host's `envState.ts` holds only the latest copy. `env.get` throws `host-unavailable` before the Renderer has reported (same as `views.open`); `env.onDidChange` delivers the current value first on subscribe.

## 17. P3: plugins operating sessions and the type package

> User decision (2026-11-05): a plugin is a full client on par with phone remote control; reads go over the plugin's own connection, writes go over the session-control facade, all 12 actions open; each plugin gets one project for the sessions it creates; the caller is typed as a "client"; the write scope matches the model's cross-session tools; enabling any extension with code requires confirmation; without authorization the extension still activates and calls report `not-granted`; visible attribution and auditing are mandatory.

### 17.1 Overview

```text
Extension ctx.sessions.*
   │ call / subscribe (capability table: 12 write actions + 4 reads)
   ▼
Window Host gateway: table lookup → validate → manifest declared the tier? (not-declared) → user authorized? (not-granted) → audit
   ├─ writes: AppControlService.bindClient(...)   shares one facade with the model's cross-session tools
   │        connectionId = extension-host:<gen>:<pluginId>   generation change rejects writes on the old connection
   │        messages carry source {kind:"extension", pluginId}, persisted by the CLI → desktop and phone show "from plugin X"
   │        createSession without a project → goes into that plugin's project
   └─ reads: one in-process connection scope per generation (replayable delivery)
            session mirrors shared across plugins per session, released wholesale on generation change
```

### 17.2 Callers: session kind and client kind

Facts: `bind()` must read the caller's own session (`services/src/app-control/index.ts:303-313`); self_wait only compares against the caller's root session (`session-control/src/application/common/wait.ts:43`); write authorization only reaches the local Host (`index.ts:316`).

- `session-control`'s App context splits callers into two kinds: `session` (models, current behavior unchanged) and `client` (trusted non-session clients). `rootSession` only exists on the `session` kind; self_wait only checks the `session` kind; `boundary.ts` now reads the discriminant field. The CLI context is unchanged.
  - Implementation (P3a): the discriminant field is `caller`. A session-kind `caller` may be omitted (omitted means session kind), so the CLI and existing constructors do not write it; the client kind must write `caller: "client"` and has no `rootSession`. `TrustedContext<R, S>` only includes the client kind when S includes App scope, so context types arriving at CLI ports still only have the session kind. On the CLI side, the App-bound `context()` type is narrowed to the session kind (`AppSessionTrustedContext`); behavior unchanged.
  - Implementation (P3a): app-control's `requireTarget` re-checks the root session only for the session kind; the client kind's `createSession` / `sendToSession` need the §17.8 source and report `unavailable` until P3c.
- `app-control` gains `bindClient`. The business layer only knows "trusted non-session client" and does not know about plugins.

```ts
interface AppControlClientBinding {
  kind: "client";
  clientId: string; // "extension:<pluginId>", stable across generations, part of the idempotency key
  connectionId: string; // "extension-host:<gen>:<pluginId>", i.e. the fence
  sourceServerId: string;
  inputSource?: ConversationInputSource; // injected by the gateway
  signal: AbortSignal;
  assertCurrent(): void; // gen unchanged, not released, authorization still present
}
```

- `AppControlService` is handed to `extensions-service` via an option callback of `createLocalServices` (following the injection style of the `appControlNavigation` option); it is not registered in the ServiceCollection and does not appear on RPC.
  - Implementation (P3a): the option is `onAppControlServiceCreated({ service, sourceServerId })`; Window Host receives it and passes it as a dependency to `createWindowHostExtensions`. In P3a, `AppControlClientBinding` has only `kind`, `clientId`, `connectionId`, `sourceServerId`, `signal`, `assertCurrent`; `inputSource` arrives with P3c's write actions; the originally planned `defaultProjectId` is not added — the plugin project is filled into the parameters before entering the facade (see P3c-2 in §17.4). The discovery port and the navigation port now depend only on the connection fact shared by both kinds, `AppControlCallerConnection`.
- The write scope matches the model tools: all sessions on the local Host are readable and writable; sessions from remote sources can be listed but not written (user decision).
- `requestId` is generated in the extension process's local wrapper (`randomUUID()`), optional. When Window Host disconnects, the plugin retries with the same `requestId`, relying on the existing idempotency reconciliation (`app-control/execution.ts:194-213`).
- At most 4 in-flight waits per plugin.

### 17.3 Capability table `sessions.*`

`grant` widens to `"none" | "sessions.read" | "sessions.write"`; write includes read.

- 12 facade actions: kind is call for all, backend ①, parameters and returns reuse session-control's port schemas directly (`packages/shared/src/app-control/contract.ts:53-78`), and capability names use the `actionSchema` action names, with no second copy written. Read tier: `listProjects`, `listSessions`, `readSession`, `waitSessions`; write tier: `createSession`, `forkSession`, `sendToSession`, `interruptSession`, `renameSession`, `openSession`, `setSessionArchived`, `setSessionPinned`.
- 4 reads (backend ②, read tier):

| id                                 | kind      | Parameters                           | Event / return                                                                              |
| ---------------------------------- | --------- | ------------------------------------ | ---------------------------------------------------------------------------------------- |
| `sessions.onDidChangeList`         | subscribe | —                                    | first `{kind:"snapshot",rev,sessions,truncated?}`, then `{kind:"delta",rev,upserted,removed}` |
| `sessions.onDidChangeConversation` | subscribe | `{sessionId}`                        | `{sessionId,logEpoch,revision,phase}`, revision numbers only                              |
| `sessions.onDidChangeRows`         | subscribe | `{sessionId}`                        | `{kind:"reset",rows}`, `{kind:"rows",upserted}`, `{kind:"stale"}`                        |
| `sessions.readRows`                | call      | `{sessionId,beforeRowId?,limit≤200}` | `{logEpoch,revision,rows,hasMore}`                                                       |

- Subscriptions with parameters become `(input, listener) => Disposable` on ctx (both the types in `capabilities.ts` and the runtime in `extensionContext.ts` change to pass input through).
- New error codes: `not-granted`, `incompatible`, `forbidden`, `unavailable`, `conflict`, `cancelled`, `limit-exceeded`. session-control error codes are mapped by name; everything else falls under `internal`.
- `EXTENSION_API_VERSION` bumps one minor.

Implementation (P3a):

- The capability table gains four rows `sessions.listProjects`, `sessions.listSessions`, `sessions.readSession`, `sessions.waitSessions`: kind call, backend service, tier `sessions.read`, `protocol: "sessions"`; parameters and returns are imported from the port schemas in `@spark/session-control/contracts` (`appListProjectsInputSchema` etc.), with no second copy. `extension-host-protocol` therefore depends on `session-control`.
- Gateway order: table lookup → validate input → does the manifest-declared tier cover it (otherwise `not-declared`) → does the manifest-declared protocol version match (when declared and not equal to the host's version, `incompatible`; undeclared means the current version) → does user authorization cover it (otherwise `not-granted`) → audit (calls logged at debug, subscriptions logged at start and end) → dispatch. The manifest declaration comes from the static table (`extension.grants` minus covered tiers, `extension.protocols`). The gateway is created per connection, and the call context carries that connection's `gen`.
- Session backend `sessionsBackend.ts`: each call does `bindClient({ clientId: "extension:<pluginId>", connectionId: "extension-host:<gen>:<pluginId>" })`; `assertCurrent` checks generation and authorization; on completion it checks again — generation change reports `cancelled`, revocation reports `not-granted`. In-flight calls are registered per plugin: all are aborted on generation change or disconnect, and that plugin's are aborted on revocation. At most 4 in-flight waits per plugin, beyond that `limit-exceeded`. Raw error text does not enter logs; only the error type or the session-control code is recorded.
- `EXTENSION_API_VERSION` is `1.1.0`.
- None of the four read actions has a `requestId`, so the extension-side `requestId`-generating local wrapper arrives with P3c's write actions.

Implementation (P3b):

- The capability table gains four more rows, all tier `sessions.read`: `sessions.onDidChangeList` (subscribe, no parameters, `protocol: "sessions"`), `sessions.onDidChangeConversation` (subscribe, `{ sessionId }`, `protocol: "sessions"`), `sessions.onDidChangeRows` (subscribe, `{ sessionId }`, `protocol: "rows"`), `sessions.readRows` (call, `{ sessionId, beforeRowId?, limit 1–200 }`, `protocol: "rows"`). `EXTENSION_API_VERSION` is `1.2.0`; P4's H5, H6, H8, H9, H11, and H12 enter `1.2.0` together with P3b, with no separate version bumps.
- Event shapes (completing the table above):
  - List: `{ kind: "snapshot", rev, sessions, truncated? }`, then `{ kind: "delta", rev, upserted, removed }`. `removed` entries are session references. The first event after subscribing is always a snapshot.
  - Conversation state: `{ sessionId, logEpoch, revision, phase }`. Once the mirror has a snapshot, the current value is pushed first; afterwards a push happens only when one of the four fields changes.
  - Rows: `{ kind: "reset", logEpoch, revision, rows }`, `{ kind: "rows", logEpoch, revision, upserted }`, `{ kind: "stale", logEpoch, revision }`. Rows are ordered by `rowId` ascending. Once the mirror has a snapshot, a `reset` is pushed first. When rows are deleted (rollback, compact rewrites), a `reset` is pushed; deletions are not pushed separately.
  - `readRows` returns `{ logEpoch, revision, rows, hasMore }`, from v4 `rows/range` (`atLogEpoch`, `atRevision`).
- **Subscription errors** (shared by all subscribe capabilities): previously, when the gateway rejected a subscription, only the extension process's RPC layer logged a line and the extension never learned. Now ctx subscriptions take an optional last parameter `onError(error)`: `(listener, onError?)`, `(input, listener, onError?)`. The wire events become envelopes: `{ kind: "event", event }` or `{ kind: "error", code, message }`. An error ends the subscription: Window Host releases the backend, the extension process deletes the subscription, and it is not re-subscribed after reconnect. Admission errors (`not-declared`, `incompatible`, `not-granted`, `invalid-input`) and backend errors (`limit-exceeded`, `forbidden`, `unavailable`) are all delivered this way. When the plugin does not provide `onError`, the extension process logs a warn for that plugin.
- After authorization is revoked or narrowed, still-open authorized subscriptions in the gateway end with `not-granted`: the gateway watches authorization state per connection and re-checks the manifest declaration and user authorization for each on change.

Implementation (P3c-1, write actions):

- The capability table gains eight write-tier rows, all tier `sessions.write`, `protocol: "sessions"`, kind call, backend ①: `sessions.createSession`, `forkSession`, `sendToSession`, `interruptSession`, `renameSession`, `openSession`, `setSessionArchived`, `setSessionPinned`. Parameters and returns are imported from the port schemas in `@spark/session-control/contracts` (`appCreateSessionInputSchema` etc., together with `createSessionResultSchema`, `sendToSessionResultSchema`, `forkSessionResultSchema`, `mutationResultSchema`, `openSessionResultSchema`), with no second copy. `EXTENSION_API_VERSION` is `1.3.0`: these eight write actions plus H10's `model` on top of `1.2.0` (P3b's reads and P4's host capabilities).
- **Request identity**: the port schemas require `requestId`; capability definitions gain a `requestIdentity: true` marker (the seven actions with `requestId`; `openSession` has none). The ctx types make `requestId` optional for these actions; the extension process's generic wrapper fills in `randomUUID()` when the plugin omits it, driven by the marker, not by branching on capability names. A plugin that relies on idempotent retries (Window Host disconnect, outcome unknown) passes its own `requestId` and passes the same one on retry; the `requestId` in the receipt is the value actually used.
- **Source injection**: the client binding the gateway builds for write actions carries `inputSource: { kind: "extension", pluginId }` (`AppControlClientBinding.inputSource` in §17.2). For client-kind callers' `createSession` / `sendToSession`, app-control: reports `unavailable` when the binding has no source; reports `unavailable` when the target workspace's CLI lacks the `extensionInputSource` capability bit (it does not strip the source and send); otherwise fills `createSession.firstInput.source` / `sendText.source` with this source. The client kind has no root session, so the former "re-check the root session before dispatch" step becomes re-checking the authorization fence and the connection generation (`assertCurrent`).
- **Forgery rejection**: V4 commands from the renderer, phones, and relays all enter the Host through `createForgeAgentConnectionScope`'s `sendConversationCommandV4` (desktop and phone RPC attachments each have one scope, as do the Source Server's WebSocket and stdio). Commands whose `sendText.source` or `createSession.firstInput.source` is `extension` are rejected here (`fault.command.extensionSourceUntrusted`). app-control calls the base agent service directly and does not go through this entry, so the extension gateway is the only place that can emit an `extension` source.
- **Message attribution**: when a user row's `source.kind` is `extension`, it shows the same "from plugin X" text as `pluginUi` (`pluginUi.fromPlugin`). X is derived the same way as `pluginUi`, from the part of the plugin id before `@`: phones have no extension static table, and desktop and phone use the same rule, so the display is consistent. The row carries `data-v4-user-input-source-kind="extension"`.
- `createSession` without a project goes into the plugin project (§17.4, implementation in that section's P3c-2 note); in P3c-1 the plugin must pass `project`.
- Error codes follow P3a's mapping (session-control error codes mapped by name, everything else `internal`). `status: "rejected"` / `admission: "rejected"` in a result is a normal return, not an error.

### 17.4 Plugin projects (user proposal)

- One project per plugin, holding the sessions it creates. The first time a plugin calls `createSession` without specifying a project, `extensions-service` creates the project: the project name is the plugin's display name, and the unique directory (i.e. the primary directory) is `workspace` under the plugin's data directory (H7, §18.1). Precedent: scheduled tasks and Bots also bind projects (`docs/superpowers/specs/2026-09-09-virtual-project-design.md` H1).
- Only existing logic is used (user decision, 2026-11-05): project creation calls the existing project service's `saveProject`, the same path as the sidebar's "New project"; session creation goes through app-control's `createSession`, the same path as the model's cross-session tools. The database is written only by these two existing services; neither the plugin nor `extensions-service` touches the database directly, and no tables, columns, migrations, or database code are added. `saveProject` validates that the directory exists before committing, so `extensions-service` creates the `workspace` directory first.
- The plugin-to-project correspondence is not stored separately: the plugin project is the local project whose directories contain that plugin's `workspace` (see the P3c-2 note). If the user deletes that project, the next `createSession` creates it again.
- A plugin can still explicitly create sessions in other projects; `sendToSession` and the other actions act on any local session as usual.
- In the task list, the plugin project itself is the visible attribution of "sessions created by the plugin". No separate attribution table or list icon is built.

Implementation (P3c-2, `pluginProjects.ts` in `extensions-service`):

```text
Extension ctx.sessions.createSession({ prompt })            (no project)
  │ gateway: table lookup → validate → declaration → protocol → authorization
  ▼
sessionsBackend.run (client binding, source injection, audit, same as calls with project)
  └─ invoke: project = await pluginProjects.ensure(pluginId)
       ├─ only one ensure in flight per plugin (in-process single-flight); concurrent calls share it
       ├─ workspace = <dataPath>/workspace; mkdir -p (every time, rebuilt if the directory was deleted)
       ├─ readProjects() ─ find a local, non-deleted project whose roots contain workspace (primary directory first) ─ found ─► use it
       └─ none ─► saveProject({ name: plugin name, roots: [workspace], primaryRoot: workspace }) ─► use the new project
     control.createSession(ctx, { ...input, project: { kind: "app", projectId, sourceServerId: local } })
       same path as passing project explicitly: authorization, reservation, cwd = the project's primary directory (H7)
```

- **No stored mapping**: the plugin project is "the local, non-deleted project whose directories contain `<dataPath>/workspace`"; the project store is the single source of truth, and no mapping file is written. Reason: a mapping file and the project store would be two pieces of state, and a failed mapping write or a lost file would create duplicate projects; looking up by directory has neither problem and is one less file. `<dataPath>` is unique per plugin (H6), so this directory uniquely identifies the plugin.
- **The user's changes win**: after a rename, the project is still found (by directory, not by name). After removal (soft delete), `readProjects` no longer returns it, and the next `createSession` creates a new one, with the project service appending a sequence number on name collision as usual. Removing the workspace from the project's directories also counts as having no plugin project, so a new one is created next time. Setting another directory as primary moves the session cwd to that directory (H7 no longer holds) — that is the user's choice.
- **Plugin name**: that plugin's `name` in the static table (the plugin name from `plugins/list`). Extension declarations and the static table come from the same read, so a runnable extension is always in the static table.
- **Data directory**: only H6's `dataPath` is used (from the extension declaration, from the CLI's `plugins/list`); the App does not construct it itself. Without a `dataPath` (old CLI), report `unavailable`.
- **Parameters**: the `sessions.createSession` capability's parameters are the port schema with `project` made optional (derived from `appCreateSessionInputSchema` in the capability table, no second copy). The model's tools and the facade's port still require `project`.
- **No `defaultProjectId` (unlike §17.2)**: the project is filled into the parameters before entering the facade, so the facade and app-control see an ordinary call with `project` and do not need to know about a "default project".
- **Local only**: the project service is the local Host's; `createSession`'s write scope already only reaches the local Host (§17.2). The database is written only by the existing `saveProject` and `createSession`; this service only calls those two methods plus `readProjects`.
- Logging: creating a project logs info (plugin id, project id); reuse logs debug; failures log only the error code, never paths.

### 17.5 Reads: the plugin's own connection

- `extensions-service` lazily creates one in-process connection scope per generation: `createForgeAgentConnectionScope(agent, { connectionId: "extension-host:<gen>", clientMode: "web-remote-replayable" })`, and handshakes in-process (`helloConversationV4` → `initializeConversationV4`). Precedent: Bots create scopes in-process (`forge-agent/forgeTaskServiceAdapter.ts:252-262`).
- `web-remote-replayable` is reused and no new clientMode is added: a new value would touch 30+ places, and the wire format sent to the CLI is a strict enum that old CLIs would reject. Logs distinguish plugins from phones by the `extension-host:` connectionId prefix.
- The session list comes from the Window Host controller's projection (`readTaskRows` / `subscribeTaskRows` in `packages/desktop/src/host/windowHostControllerService.ts`), the same copy as the desktop sidebar and phones.
- Conversation bodies: each subscribed session keeps one client-side mirror in Window Host (`TopicWireFrameAssembler` + `applyConversationDeltas`); plugins are pushed the whole rows after applying. On gaps or epoch changes, a forced snapshot resync is done and a `reset` is sent to the plugin.
- Mirrors are shared across plugins by sessionId, reference-counted by (pluginId, sessionId), and unsubscribed when the last listener is released. On generation change or Window Host disconnect, `scope.dispose()` unsubscribes everything; after the extension process reconnects, plugins re-subscribe automatically and the first event is a `reset`.
- Limits: 8 session subscriptions per plugin, 32 globally, beyond that `limit-exceeded`; 8 MiB per mirror; 1 MiB per event, beyond that `stale` is sent; `readRows` pages are 200 rows; list snapshots are at most 1000 rows and carry `truncated`.

Implementation (P3b, `sessionReads.ts` in `extensions-service`):

```text
Extension ctx.sessions.onDidChangeRows({ sessionId })
  │ gateway: table lookup → validate → declaration → protocol → authorization
  ▼
sessionReads (one per connection, released wholesale on generation change or disconnect)
  ├─ resolve the session: facade readSession({ sessionId, view: "summary" }) → session reference (same authorization as the model tools, remote sources forbidden)
  ├─ limits: distinct sessions for this plugin ≤ 8, global mirrors ≤ 32, otherwise limit-exceeded
  └─ mirror (shared per session)
       scope = createForgeAgentConnectionScope(agent, { connectionId: "extension-host:<gen>", clientMode: "web-remote-replayable" })
       scope.service.onDynamicConversationFrame(workspace) ──► TopicWireFrameAssembler ──► frames
       subscribeConversationV4({ visibility: "background" })
       snapshot frame        ─► replace mirror ─► reset + conversation state
       deltas frame (fromSeq = mirror seq) ─► applyConversationDeltas ─► rows(upserted) + conversation state
       gap / assembly failure ─► resyncConversationV4({ base: null, forceSnapshot: true }) ─► next snapshot ─► reset
       session stopping      ─► wait; session starting / ready ─► re-subscribe (without base) ─► reset
       runtime restart       ─► re-subscribe (without base) ─► reset
       subscribe or resync failure ─► that mirror's subscription ends with unavailable
```

- The connection scope is created at the generation's first body read, with an in-process handshake (`clientId: "extension-host"`). On `detach`, `scope.dispose()` releases all mirrors; after the extension process reconnects, plugins re-subscribe and the first event is a `reset`. Connection setup and teardown and mirror subscribe/unsubscribe are logged at info (same frequency class as subscription counts); frames and deltas are debug only.
- Session resolution happens on every registration (each plugin resolves independently), so authorization and target checks are identical to `sessions.readSession`. `readRows` likewise resolves first, then calls `conversationRowsRangeV4` through the same scope (when the session is not in memory, the CLI cold-recovers it, same as phones).
- The mirror budget is counted in JSON bytes of the rows in the window: beyond 8 MiB, the oldest rows are dropped, and dropped rows remain readable via `readRows`. If a dropped old row is updated later, the mirror does not push it (old rows are rarely updated).
- A single event beyond 1 MiB in JSON bytes is replaced by a `stale` push, and the plugin catches up with `readRows`.
- List pump: the Window Host host injects the controller projection as `taskRows: { read, subscribe }` (in-process only). The projection is subscribed only while there are list subscribers, and unsubscribed when the last one leaves. Row mapping: `session = { kind: "app", sourceServerId: address.sourceServerId ?? local, workspacePath, workspaceIdentity?, sessionId: taskId }`, `title`, `updatedAt` (ISO), `archived` / `pinned` (membership), `sourceAvailability`; `status` maps from `liveStatus`: `running` → `running`, `waiting` → `needs_attention`, the rest → `idle`. The projection has no project membership, so references carry no `project` (write operations accept references without a project). The top 1000 rows by `updatedAt` descending are taken, with `truncated: true` when there are more; deltas are computed against these 1000 rows, and rows falling out of the top 1000 count as `removed` in the delta. Every projection callback compares the mapped rows, and nothing is pushed when contents are unchanged (activity-time changes during streaming produce no deltas).

### 17.6 Stable projection

- `SESSIONS_PROJECTION_VERSION = 1`. Adding fields does not bump the version; removing fields or changing meanings does. A manifest-declared version mismatch reports `incompatible`.
- List rows v1 derive from session-control: `sessionSummarySchema.omit({availableActions, executionId}).extend({ session, sourceAvailability })`. Session references use the same format as write operations, so a read result can be passed straight into a write.
- Body v1: `{id, role, text}` from `readSession(view:"messages")`.
- Full rows: `WireConversationRow` plus the placeholder row for unreadable rows; the manifest writes `protocols.rows: 4` and follows the v4 protocol (the version coupling is accepted).
- Never exposed: credentials, provider configuration, OAuth, environment variables; attachment bytes; telemetry, TTFT, CUA observations, plugin UI results; snapshot parts other than rows (queue, config fields other than the permission mode); other plugins' settings and audits; the two interactions workspace Hook trust review and plugin install confirmation.
- Exception for sessions in plugin projects (P3e, §17.12): pending tool approvals and AskUserQuestion prompts, plus the current permission mode, are exposed via `sessions.onDidChangeInteractions`, and the plugin may answer them and switch the permission mode. The original rule "plugins cannot approve on the user's behalf" remains in force only for sessions outside plugin projects.

### 17.7 Authorization

Manifest (under `extension`):

```jsonc
"extension": {
  "engines": { "spark": "^1.2.0" },
  "grants": ["sessions.write"],
  "protocols": { "sessions": 1, "rows": 4 }
}
```

- Authorization records are kept only by `extensions-service`: `~/.spark/v2/extensions/grants.json` (`{ version, plugins: { <pluginId>: { grants, consentedVersion, consentedAt, consentRevision? } } }`). Without a record, calls are refused. Uninstalling deletes the record; disabling does not. `consentRevision` is the version of what the session tier means: records below the current value need re-confirmation (§17.12 "existing grants need re-confirmation").
- The extension process has no entry point to grant itself permissions: `extension-window` has only call and subscribe. Granting and revoking go only through `IExtensionsService.grant / revoke`, which is not in the phone remote-control allowlist.
- Unauthorized (user decision): the extension still activates, and session-capability calls report `not-granted`. The launch page's "Extensions" section shows "Authorization needed"; clicking opens the authorization dialog.
- Enable confirmation (user decision): as long as any existing extension holds session permissions, enabling any extension with code also requires a confirmation, explaining that its code can likewise use these permissions.
- Plugin updates: if permissions do not exceed what is granted, nothing is asked; if they grow, the plugin returns to pending-authorization (calls report `not-granted`) until the user confirms; if they shrink, the record narrows automatically.
- The plugin details page gains a "Permissions" block: granted permissions, revoke, recent actions.
- Authorization dialog text (the §7.3 consequence):
  > Extension code runs in the same process as other extensions, with no isolation between them. Any enabled extension can technically use the permissions granted here. Only enable plugins you trust.
  > Read: titles, status, and full conversations of all sessions, including tool output. Write: create, fork, message, interrupt, rename, open, archive, and pin any local session. If the target session has no-confirmation mode on, messages sent by the plugin make the Agent execute tools directly.
  > Sessions in plugin projects: the plugin can additionally approve or reject tool calls on your behalf, answer the Agent's questions, and switch the permission mode (P3e, §17.12).
  > Full access (only shown when the manifest declares `sessions.fullAccess`): the plugin can switch sessions in its project to full access, so the Agent executes tools without asking.
  > Plugin-initiated operations are labeled with their source and written to the audit log.
- Plugins are not forbidden from messaging sessions in no-confirmation mode: extension code can already execute arbitrary code locally, so forbidding this one thing would stop nothing and only give a false sense of security. The authorization text spells out the consequence.

Implementation (P3a):

- **Facade split (differs from the earlier text)**: granting and revoking live on a third facade `IExtensionGrantsService` (channel `extension-grants`), not on `IExtensionsService`. It has 5 methods: `onDynamicGrants` (full authorization state, with `rev`), `grant({ pluginId, grants })`, `revoke({ pluginId })`, `describeEnable({ pluginId })`, `getRecentActions({ pluginId, limit? })`. Putting them into `IExtensionsService` (already 9) would exceed the 12-public-methods-per-contract gate. Like the other two facades, it is registered only on the desktop local Host and is not in the phone remote-control allowlist.
- **Records and effective tiers**: `grants.json` is `{ version: 1, plugins: { <pluginId>: { grants, consentedVersion?, consentedAt } } }`, where `consentedAt` is a millisecond timestamp; atomic private writes (0600), serialized, async reads. Effective tiers are computed on demand from "record ⊕ latest static table": tiers take effect (state `granted`) only when every manifest-declared tier is covered by the record, otherwise `needs-consent`; when the plugin is not in the static table (disabled) or the extension cannot run, the state is `inactive` (the record is kept and can be revoked). Static-table re-reads wait for the records to load first, so session calls at activation time see existing grants. The commit order for grant and revoke is: write the file → write the audit line → publish the new authorization state (rev incremented), so after the Renderer receives the new rev, re-reading "recent actions" is guaranteed to include this operation; if the file write fails, the in-memory record is restored and nothing is published.
- **Plugin updates**: every static-table re-read recomputes from the manifest: declarations not exceeding the record → nothing asked, the new version is recorded (`consentedVersion`); declarations grow → `needs-consent`, record untouched; declarations shrink → the record narrows automatically (deleted when the declaration is empty). Plugins whose effective tiers shrink have their in-flight calls aborted.
- **Authorization dialog**: reuses the global ConfirmDialog. Title by tier: "Allow "X" to read sessions?" / "Allow "X" to read and operate sessions?"; the body is the text above (en-US has the corresponding translation). The `grant` tier must equal the manifest's currently declared tier, otherwise it is refused (the manifest changed while the dialog was open). Entry points: the "Authorization needed" row in the launch page's "Extensions" section (one row per pending plugin), and the "Authorize" button in the plugin details page's "Permissions" block.
- **Enable confirmation**: before the settings page plugin list enables a plugin at the local user layer, it calls `describeEnable`: when another extension already holds effective permissions and this plugin carries extension code (`extension` valid, compatible, has a `main`), a confirmation pops, listing the holders and their tiers. When the basis cannot be read, it also confirms. Workspace-layer enablement does not activate extension code (§13) and does not confirm.
  - Installing from the plugin store (install implies enable): the manifest cannot be read before installation, so the confirmation happens **after installation, before activation** (user decision, 2026-11-05). When installation succeeds, the static table shows this plugin carries extension code, and another extension already holds effective permissions, the extension process does not activate it and the state is recorded as "pending confirmation"; the launch page's "Extensions" section shows a "Confirmation needed" row, which opens the same confirmation box as the settings page. Confirming activates it; declining keeps it inactive without uninstalling the plugin, and the plugin's other components (MCP, skills) work as usual. The confirmation result and the authorization records live in the same `grants.json` (keyed by plugin id and version).
    - Implementation (P3b): the install success signal has no plugin id (its parameters are the plugin name and marketplace), so the static table decides: after `install` succeeds, the static table is re-read, and a **newly appearing** plugin with a valid extension and a `main` is recorded as `pending` when another plugin already holds effective session permissions. The record lives in `grants.json`'s `activations: { <pluginId>: { state: "pending" | "declined", version?, at } }` (optional key; old files still read).
    - `pending` and `declined` plugins do not enter the extension declarations, and the extension process does not activate them; their static-table entry carries `activation: "pending" | "declined"`, and the Renderer does not show their view / command entries or launch-page view rows (they cannot open). The plugin's MCP and skills are managed by the CLI and are unaffected.
    - The launch page's "Extensions" section shows one "Confirmation needed" row per `pending` plugin, opening the same confirmation box as the settings page (holders from `describeEnable`). Confirm → `decideActivation({ pluginId, allow: true })`, the record is deleted, the static table and declarations are re-published, and the extension process activates it; the "Do not activate" button → `allow: false`, recorded as `declined`, and the row disappears; closing the dialog (Esc, overlay) is not a decision, so it stays `pending`. The grants facade therefore has 6 methods; P4 adds the `grants.request` request and acknowledgement (H12) and the notification toggle `setNotificationsEnabled` (H8), for 9 total (§18.1).
    - A `declined` plugin can be activated by disabling and re-enabling it in the settings page: the user-layer `enable` success signal deletes that plugin's record (the settings page already confirmed before enabling). Uninstalling also deletes the record. Plugin updates do not change the record.
- **"Permissions" block**: after "Info" on the plugin details page. State label and tier, "Authorize" or "Revoke", one line of explanation (any enabled extension can use these permissions), and "Recent actions" (the plugin's latest 10 audit lines, re-read when the authorization state changes, no polling).

### 17.8 Visible attribution and auditing

- **Messages sent by plugins**: `conversationInputSourceSchema` gains `{ kind: "extension", pluginId }` (`forge-protocol-v4/input-intent.ts`); `createSession.firstInput` gains `source`. The CLI declares `extensionInputSource: true` in `runtime/capabilities`; the App reads it via `ForgeAgent.supportsExtensionInputSource`; when unsupported, app-control reports `unavailable` and does not degrade to unlabeled. Message rows reuse the "from plugin X" text, shown on both desktop and phone. The CLI contract is in [Conversation input source](../../apps/spark-cli/docs/design/v2/conversation-input-source.md).
- **Sessions created by plugins**: placed in the plugin project (§17.4); the project name is the attribution.
- **Rename, pin, archive, interrupt, open**: written to the audit log, visible in the plugin details page's "Recent actions".
- **Audit log**: `~/.spark/v2/extensions/audit/<date>.jsonl`, written by `extensions-service`, kept for 30 days. One line per write operation; read operations only log subscription start and end (debug level into the normal log). Fields: `v, ts, gen, pluginId, capability, grant, requestId, commandId, target{sourceServerId, sessionId, projectId}, outcome, errorCode, promptChars, durationMs`. Prompts, titles, bodies, paths, setting values, and raw error text are never written. The pluginId is self-reported by the extension process; auditing is for attribution only (§7.3).
  - Implementation (P3a): the date is the local date; writes are serialized appends (0600); the first write after a date change cleans files older than 30 days, with no timer. Granting and revoking each log one line: `capability` is `grants.grant` / `grants.revoke`, `grant` is the highest tier, `gen` is the generation of the connected extension process at the time (`null` when none), `outcome: "ok"`. Deleting records on uninstall also logs `grants.revoke`. Calls of the four read actions only log one debug line in the normal log (no parameters).
  - Implementation (P3c-1): the eight write actions log one line per call, written when the call ends (success or failure). `capability` is the capability id, `grant` is `sessions.write`, `gen` is the generation the call arrived on. `requestId` is the value actually used (passed by the plugin or filled by the extension process); `commandId` is only recorded when the result carries `operation` (`createSession`, `sendToSession`); the other actions' command ids are derived by app-control and are not recomputed. `target` records `sourceServerId`, `sessionId` (the parameter's `sessionId`, or the session from the parameter reference or the result), and `projectId` (the project of a `createSession` or the project in a session reference). `promptChars` only records the prompt length for `createSession` / `sendToSession`. `outcome`: `error` when the call throws, with `errorCode` the extension error code; a normal return whose result is `rejected` / `unknown` (`status`, `creation`, or `admission`) is also recorded as `error` with `errorCode` `result.rejected` / `result.unknown`; otherwise `ok`. The `reason` in results may be free text and is not recorded. The plugin details page's "Recent actions" renders the eight write actions as action names (e.g. "Rename session"), with "failed" appended on failure.

### 17.9 Type package `@forge-dev/plugin-api`

Lives in `packages/plugin-api/`, contains only `export type`, all re-exported from the protocol module, with no hand-written second copy. P3 only uses it inside the repository; publishing to npm is deferred to P4.

> Publishing (design, 2026-11-06): the publish name is `@forge-dev/plugin-api` (user decision: `@forge` was taken), published manually by the user. For the versioning rule, the marketplace catalog's version gate, and moving the sample plugin to the marketplace repository, see [Plugin publishing](./plugin-publishing.md).

| Sub-entry                           | Contents                                               | Source                            |
| ----------------------------------- | ------------------------------------------------------ | --------------------------------- |
| `@forge-dev/plugin-api`             | ExtensionContext, Disposable, scopes, view types, error codes | `@spark/shared/extension-host`    |
| `@forge-dev/plugin-api/manifest`    | Manifest types, slot ids, target, grant tiers, protocols | Same                              |
| `@forge-dev/plugin-api/sessions`    | Projection v1, parameters and returns of the 12 actions | session-control contracts and the protocol module |
| `@forge-dev/plugin-api/protocol-v4` | Full rows, ContextComposition, GenerationMetrics       | `@spark/shared/forge-protocol-v4` |

- `package.json`'s version equals `EXTENSION_API_VERSION`, pinned equal by an engineering test.
- Registered as a managed module per §4. context-inspector switches to importing from it.

Implementation (P3d):

- **Publishing** (from 2026-11-07, see [Plugin publishing](./plugin-publishing.md) §5): package name `@forge-dev/plugin-api`, `private` removed, Apache-2.0, published manually by the user. The earlier decision (2026-11-05) was `private: true`, not published for now. The engineering test `packages/plugin-api/test/version.test.ts` pins the version equal to `EXTENSION_API_VERSION`.
- **Re-export only**: all four entries contain only `export type { … } from`, sourced only from `@spark/shared/extension-host` and `@spark/shared/forge-protocol-v4`. session-control's session reference types (`AppSessionRef`, `AppProjectRef`, `AppWorkspaceRef`) are re-exported by extension-host-protocol; the type package does not depend on session-control directly. Runtime values (constants, classes, functions) are not exported: `ExtensionError` is exported as a type only (errors are distinguished by `code`); limit constants live in this document.
- **Derived types added by the protocol** (defined in extension-host-protocol, still the single definition):
  - `ExtensionCapabilityInput<K>` / `ExtensionCapabilityOutput<K>`: capability K's parameters and return on ctx (a call's return value, a subscribe's event), the same derivation as the ctx members. So in write actions with request identity, `requestId` is optional, consistent with ctx; in session-control's `App*Input` it is required, so those types cannot be handed to plugins directly.
  - `SessionAction`, `SessionActionInput<A>`, `SessionActionResult<A>`: the call actions on `ctx.sessions` (the 12 facade actions and `readRows`), e.g. `SessionActionInput<"createSession">`. Generics instead of 26 named types, so new actions do not require changing the type package.
  - `SessionRow` (full rows, including placeholder rows), `ManifestSlotTarget`, `ManifestSlots` (the manifest top-level `slots`).
- **Contents of the four entries**:
  - `@forge-dev/plugin-api`: `ExtensionContext`, `ExtensionLocalContext`, `ExtensionModule`, `CommandCall`, `Disposable`, the subscription error listener; `CapabilityId` and the two generics above; `ExtensionError`, `ExtensionErrorCode`; scopes (`ScopeInput`, `ResolvedScope`, `WorkspaceRef`) and slot values (`SlotItemPatch`, `SlotValue`, `SlotBadge`); views (`ViewDefinition`, `ViewServerFactory`, `ViewInstance`, `ViewCall`, `ViewTool`, `ViewResource`, `McpServerLike`, `JsonSchemaObject`, `ExtensionViewInput`); per-capability value types (workspace sessions, drafts, generation rate, environment, settings, models, notifications, `@` entries).
  - `/manifest`: `ExtensionManifest` (the manifest's `extension` key), `ManifestSlots`, `ManifestSlotItem`, `ManifestSlotTarget`, `ExtensionSlotId`, `SlotTargetKind`, `ExtensionGrant`, `ExtensionProtocols`, `ExtensionProtocolName`, `ExtensionViewScope`, `LocalizedText`.
  - `/sessions`: the three session-action generics; the list, conversation-state, and row events; `SessionListRow`, `SessionRow`, `SessionTargetInput`, `SessionReadRowsInput`, `SessionReadRowsResult`; the three session reference types.
  - `/protocol-v4`: `ConversationRow`, `WireConversationRow`, `UnreadableConversationRow`, the row types and `ConversationRowKind`, `ConversationInputSource`; `ContextComposition` and its category, entry, and phase types; `GenerationMetrics` (the table above lists it here; it is defined in extension-host-protocol, and the root entry exports the same type).
- **Two ways of using it**:
  - Inside the repository (context-inspector and Jarvis before 2026-11-07; after the two samples moved to the marketplace repository, there is no in-repo consumer): `exports` point at `src/*.ts`, so no build is needed. Sample plugins are not in the pnpm workspace, so they use tsconfig `paths` pointing at the type package's source and reference the `packages/plugin-api` project (same as previously referencing shared directly). The type package itself also resolves the two protocol entries via `paths`: writing `workspace:*` dependencies for workspace packages would make `pnpm pack` fail (shared and session-control have no version).
  - Outside the repository: `pnpm --filter @forge-dev/plugin-api build` uses the repo's existing tsup (internally rollup-plugin-dts for `dts`) to inline the declarations of the protocol module and session-control into `dist/*.d.ts`, splitting shared parts into chunks and keeping only `zod` as an external dependency (the types contain derivations of zod schemas, so `zod` is in `dependencies`, at the same version as shared). `publishConfig.exports` points at `dist`, and `pnpm pack` produces a package containing only `dist`. No api-extractor or similar tools were introduced.
- **Open-source export**: the type package and the sample plugins contain no official-version security checks, internal addresses, or personal information, and are exported as usual under the open-source rules (closed tree minus exclusions), with no export-configuration change.

### 17.10 Steps and acceptance

Each step enters the next only after its desktop E2E passes:

1. **P3a authorization skeleton and facade reads** (done, PLM-EXT-P3A): tiers, `grants`/`protocols`, new error codes, parameterized subscriptions, `grants.json`, authorization dialog, enable confirmation, auditing, session-control's client caller and `bindClient`, the four read-tier actions. E2E: calls before authorization report `not-granted` and the launch page shows "Authorization needed"; after authorization, sessions can be listed; after revocation, `not-granted` again; the audit file has records and no bodies; enabling a second extension while one is authorized pops the confirmation.
2. **P3b read connection** (done, PLM-EXT-P3B): in-process scope, list pump, session mirrors, the three subscriptions and `readRows`, limits. E2E: sending a message in the UI makes the corresponding row appear in the test plugin's view in real time; killing the extension process yields an automatic `reset`; the 9th subscription reports `limit-exceeded`; logs show the `extension-host:<gen>` connection and the unsubscription. The same step added the §17.7 after-install-before-activate confirmation for store installs (P3a only did the settings-page enable confirmation).
3. **P3c writes, plugin projects, and attribution** (done. P3c-1, PLM-EXT-P3C: the eight write actions, source injection and forgery rejection, message attribution, write auditing, H10; P3c-2, PLM-EXT-P3C2: plugin projects and H7): the CLI first wrote the spec and tests (new source, capability bit); the 8 write actions; plugin projects; message attribution. E2E: a plugin-created session appears in the plugin project; plugin-sent messages show "from plugin X" on both desktop and phone; retrying with the same `requestId` produces only one message; interrupt works; rename, archive, pin, and open appear in "Recent actions".
4. **P3d type package** (done: `@forge-dev/plugin-api`, see the §17.9 implementation note; re-ran PLM-EXT-2A, 2B, 2C, P3A, P3B, P3C, JARVISHOST): four sub-entries; context-inspector switched to it; the root typecheck passes; all PLM-EXT cases re-ran.
5. **P3e answering approvals and prompts, switching permission modes** (§17.12): three capabilities, `createSession.mode`, `sessions.fullAccess`, authorization text, audit fields; Jarvis's inline approvals and mode switching. E2E: PLM-EXT-P3E, PLM-JARVIS-2 (deleted 2026-11-07 when the sample moved out; host assertions moved to P3E).

### 17.11 Risks

- §7.3: any extension can use permissions granted to any extension, and attribution can be impersonated. The authorization UI says this.
- The facade has no approvals. When the target session has no-confirmation mode on, a single plugin message makes the Agent execute tools. The authorization UI says this.
- After P3e (§17.12), an extension holding `sessions.write` can answer approvals in plugin-project sessions on the user's behalf; an extension holding `sessions.fullAccess` can switch those sessions to full access. Per §7.3, any enabled extension can technically do this. The authorization UI says this; the scope is limited to plugin projects, so the sessions the user normally works in are unaffected.
- Compatibility of the new source (verified in P3c): the write side is fenced by the capability bit (an old CLI reports `proto.invalidPayload` for `sendText.source` and silently strips `createSession.firstInput.source`). The read side has no running version skew by default (the CLI ships with the package, remotes default to the same version, phone pages ship by version); it only appears when an old App is reinstalled: an old CLI falls back to the old unvalidated seed and the source enters the row as-is; an old App with per-row downgrade shows that row as a placeholder row; an even older App rejects the whole conversation with `contentRejected`. Queued items are not kept across processes. No new negotiation mechanism was added. Decision (user): do not handle the fallback; for the consequences and the mitigations considered see [Conversation input source §8](../../apps/spark-cli/docs/design/v2/conversation-input-source.md#8-兼容旧-app-读到新来源).
- Subscribing to a cold session starts a CLI, and mirrors occupy Window Host memory. Controlled by the limits.
- A wait lasts at most 300 seconds, cannot be cancelled across RPC, and is only aborted on generation change.

### 17.12 P3e: plugins answering approvals and prompts, and switching permission modes

> User decision (2026-11-06): a plugin may, like the host UI, approve tool calls on the user's behalf, answer AskUserQuestion, and switch a session's permission mode; no separate permission tier is added for this — the existing `sessions.write` is used. Full access (yolo) must be requested by the plugin in its manifest, gets its own line in the authorization dialog, and is agreed to when the user authorizes. The scope is limited to sessions in the plugin's own project (§17.4). Only the two interaction kinds tool approval (`permission`) and prompts (`userInput`) are exposed; workspace Hook trust reviews and plugin install confirmations are neither exposed nor answerable.

```text
CLI (single source of truth)
  Session snapshot: pendingInteractions[], config.mode
     │ v4 subscription (extension read connection extension-host:<gen>, same set as phones)        │ desktop / phone subscriptions
     ▼                                                              ▼
Window Host session mirror ──► onDidChangeInteractions ──► plugin          host approval panel
  (only permission / userInput and mode are projected)
Plugin resolveInteraction ─┐                                host "Allow" ─┐
                          ├─► V4 resolveInteraction ─► CLI: first come, first served ◄─┘
                          │   clientId = extension:<pluginId>
                          │   the late one: the CLI accepts it idempotently, with no further effect
Plugin setPermissionMode ──┴─► V4 switchCollaborationMode ─► CLI ─► config.mode changes
                                                               ─► both subscriptions see the interaction disappear / the mode change
```

- **Scope**: the session must be in the calling plugin's project (the §17.4 rule: a local, non-deleted project whose directories contain `<dataPath>/workspace`). The session reference is resolved via the facade `readSession(view:"summary")` (the same authorization and local checks as §17.5); when the reference's `project.projectId` is not in the plugin project, report `forbidden`. All three operations (subscribe, answer, switch) share this check. When the plugin has no project yet or `dataPath` is absent, it is likewise `forbidden` (no project is created for the check).
- **Requesting full access**: the manifest declares `sessions.fullAccess` under `extension.grants`. It is the top of the session tier chain: `sessions.read` < `sessions.write` < `sessions.fullAccess`; a higher tier includes the lower ones, so declaring `sessions.fullAccess` requests read and write at the same time. The existing authorization rules are reused: without a grant the whole plugin is `needs-consent`; adding this tier in a plugin update counts as "declarations grew" and returns to pending-authorization; removing it narrows the record automatically. Session write operations are still checked against `sessions.write`; the following three cases additionally require `sessions.fullAccess` — undeclared reports `not-declared`, declared but not granted reports `not-granted`:
  - `setPermissionMode({ mode: "yolo" })`;
  - `resolveInteraction` choosing the `fullAccess` option (`PERMISSION_FULL_ACCESS_OPTION_ID`, "Allow and switch to full access");
  - `createSession({ mode: "yolo" })`.
- **Existing grants need re-confirmation** (user decision, 2026-11-06, superseding the earlier "no re-confirmation needed"): answering approvals, answering prompts, and switching permission modes widen what `sessions.write` can do, so every `sessions.write` granted before this phase returns to pending-authorization and takes effect only after the user re-agrees in the new authorization dialog (which names these three).
  - Implementation: each `grants.json` record gains an optional `consentRevision` field (integer). The current value is `EXTENSION_SESSION_CONSENT_REVISION = 2` (`packages/shared/src/extension-host/grants.ts`); old records without the field count as 1. When the manifest-declared tiers cover `sessions.write` (declaring `sessions.write` or `sessions.fullAccess`), a record whose `consentRevision` is below the current value is `needs-consent`, same as "declarations grew": the record is kept, session capabilities report `not-granted`, the launch page shows "Authorization needed", and the holders list (enable confirmation) does not count it. On authorization, the current value is written (for any tier). Plugins declaring only `sessions.read` or `notifications` are unaffected (their meanings did not change).
  - On plugin updates, silent narrowing and recording the new version work as before; an old record is never silently raised to the current value by a plugin update. When the new version declares only `sessions.read`, the narrowed old record takes effect as usual.
  - When the meaning of a session tier widens again in the future, bump the constant by one and old grants automatically return to pending-authorization; no file migration is needed. When the widened tier is not `sessions.write`, the checked tier changes at the same time.

Capabilities (all tier `sessions.write`; `EXTENSION_API_VERSION` is `1.4.0`):

| id                                 | kind      | Parameters                                                        | Return / event                                                                                           |
| ---------------------------------- | --------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `sessions.onDidChangeInteractions` | subscribe | `{ sessionId }`                                                   | `{ sessionId, logEpoch, revision, mode, interactions }`; the first event is the current value, afterwards a push happens only when the mode or interactions change |
| `sessions.resolveInteraction`      | call      | `{ sessionId, interactionId, answer, requestId? }`                | `{ status: "accepted" \| "stale" }`                                                                   |
| `sessions.setPermissionMode`       | call      | `{ sessionId, mode: "build" \| "guarded" \| "yolo", requestId? }` | `{ status: "accepted" \| "unchanged" }`                                                               |
| `sessions.createSession` (existing) | call     | gains an optional `mode` (same three values)                      | unchanged                                                                                             |

- `interactions` are the items of the v4 `pendingInteractionSchema` whose `kind` is `permission` or `userInput`, given verbatim (options, question, `modeSwitch`, `fullAccessOption`), following `protocols.rows`; the other two interaction kinds are filtered out. `mode` is the snapshot's `config.mode` (`build` / `edit` / `guarded` / `yolo` etc., raw values). Both calls' protocols are checked as `rows`, and the allowed values for `setPermissionMode` and `createSession.mode` are only the three tiers in the host's permission menu (`edit` is a legacy draft echo value and `plan` is a separate plan toggle; neither is opened).
- `answer` is the v4 `resolveInteraction.answer` (`optionId?`, `freeText?`, `action?`, `content?`), passed to the CLI verbatim. The gateway first checks against the current interactions in the mirror: interaction not in the current snapshot → no command is sent, returning `{ status: "stale" }` (already answered by the host or another client, revoked, or ended); `kind` is not one of the two → `forbidden`; for `permission`, the `optionId` must be an id from that interaction's `options` or `fullAccessOption`, otherwise `invalid-input`.
- **First come, first served**: between the gateway check and the CLI receiving the command, the host may also have answered the same interaction. The CLI accepts answers that miss idempotently (`interaction-background.ts`), so the plugin then gets `accepted`, but its answer had no effect. Which side's answer took effect is determined by the session state when the interaction disappears in the subscription (the tool row's result, the mode); plugins must not use `accepted` to conclude "I approved it".
- `setPermissionMode`: when the current `mode` already equals the target, return `{ status: "unchanged" }` without sending a command; otherwise send `switchCollaborationMode` and return `accepted`, with the new mode arriving via the subscription. The risk confirmation the host pops when switching to full access (`mode.yoloConfirmation`) is replaced by the authorization dialog's "Full access" line; no dialog pops when a plugin switches.
  - User decision (2026-11-06): keep the current semantics — each input starts its turn with the mode at submission time, `switchCollaborationMode` does not rewrite already-submitted queued inputs, and the CLI is unchanged. Evidence: at turn start the CLI re-applies the input's mode (`apps/spark-cli/packages/core/src/runtime/methods/turn.ts:480`, "session_persistence" → `applySubmissionExecutionState`); the only thing that rewrites a queued input's mode is the authorization path (choosing "Allow and switch to full access" in an approval, `SessionModeChanged.permissionGrant`). So when switching after an input is submitted but before its turn starts, the mode reverts to the submission-time value at turn start, and the subscription receives the reversion (when both changes are in the same frame, only the final value arrives). To use another mode for the first turn, use `createSession.mode`; switching while running or idle only affects messages sent afterwards.
- `createSession.mode`: port-only, not added to the model-facing tool schema (same as §18.1 H10's `model`, a `withRequestIdentity` port-only field); a session-kind caller carrying it reports `invalid_input`. The new session's first submission is pinned to this mode; the default remains `build`.
- **Command path**: answers and switches send V4 commands through the extension read connection scope (§17.5), the same entry as phones; the envelope's `clientId` is `extension:<pluginId>`, and the `commandId` derives from the request identity (when the plugin passes a `requestId` it is used, so a retry with the same `requestId` is the same command). Without a subscription, the gateway temporarily attaches a mirror to read the current snapshot and releases it afterwards (counted against the 8-sessions-per-plugin limit).
- **Errors**: `forbidden` (not in the plugin project, interaction kind not exposed), `not-declared` / `not-granted` (full access), `invalid-input` (option does not belong to the interaction), `unavailable` (session unreadable, CLI rejected the command), `cancelled` / `not-granted` (generation change or revocation during the call, same as §17.3). For a CLI rejection receipt, only the `reasonCode` is logged; the extension receives `unavailable`.
- **Auditing**: each answer and each switch logs one line (the §17.8 fields), with `capability` the capability id, `grant` `sessions.write`, plus `interactionKind` (`permission` / `userInput`), `choice` (for `permission`, the chosen option's `kind`: `allowOnce` / `allowAlways` / `deny` / `custom`, or `fullAccess` when chosen; for `userInput`, `answer` / `decline` / `cancel`), and `mode` (the mode after switching). When the result is `stale` / `unchanged`, `outcome` is still `ok`, with `errorCode: "result.stale"` / `"result.unchanged"` recorded for distinction. Questions, option text, answers, and free text are never recorded. The plugin details page's "Recent actions" renders them as "Answer approval", "Answer prompt", "Switch permission mode".
- **Host side**: approval state lives only in the CLI; after a plugin answers, the host's approval panel disappears with the snapshot, and no extra host handling is needed. A tool row shows the approval result the CLI recorded, not "handled by plugin": showing that would require the CLI to persist the answerer, which this phase does not do (no database change).
- **Known limitation: the host's and phones' composers do not follow mode switches made by other clients** (user decision, 2026-11-06: to be done separately later). After a plugin (or a phone) switches with `switchCollaborationMode`, the session itself has switched (the projection's `config.mode` changed, and messages the plugin sends afterwards run under the new mode); but the composer's draft mode only adopts the session mode in three cases: the first frame after opening a session, choosing "Allow and switch to a mode" in an approval, and plan switching (`packages/ui/src/v4/composer/useDraftConfigControl.ts:333-366`). So the host composer keeps showing the old mode; when the user sends a message from the host, it carries that old mode, and at turn start the CLI re-applies the submission-time mode, changing the session mode back. Phones use the same component and behave the same.
- Logging: the gateway logs calls at debug; the backend logs one info line (plugin id, session id, interaction kind, result), never contents.

Acceptance (PLM-EXT-P3E, a fixture plugin creating sessions in its own project): an old pre-phase authorization record (without `consentRevision`) → session capabilities report `not-granted` and the launch page shows "Authorization needed", working again after re-authorization; the plugin approves once → the tool executes; the plugin denies → the tool is rejected; the plugin answers an AskUserQuestion → the Agent receives the answer; switching the permission mode → the subscription receives the new mode; switching to yolo without declaring full access reports `not-declared`, and succeeds after adding it to the manifest and authorizing, same for the switch option and `createSession.mode`; subscribing or answering for a session outside the plugin project reports `forbidden`; after the plugin answers, the host approval panel disappears; when the host answers first, the plugin's answer gets `stale`; audit lines contain no content. Jarvis's inline approvals, prompts, and mode switching are covered by PLM-JARVIS-2.

## 18. P4: sample plugins Jarvis and GitLab

> Migration (2026-11-07, [Plugin publishing](./plugin-publishing.md) §6): the Jarvis source lives in the marketplace repository `forge-plugins` at `ui-plugins/jarvis`, installed from the plugin store. `examples/plugins/jarvis` in z-code and cases PLM-JARVIS-1 and PLM-JARVIS-2 have been deleted; the host capabilities they asserted are covered by fixture cases (PLM-EXT-JARVISHOST, P3B, P3C, P3C2, P3E, etc.; see "Sample plugin moved out" in the [coverage matrix](../testing/plugin-management-lifecycle-e2e-coverage-matrix.md)), and Jarvis's own page is manually accepted (§6.1). The Jarvis design below and §18.4's steps record the implementation and evidence of that time.

> User decision (2026-11-06): the sample plugin dot is renamed Jarvis, with the plugin id changed to `jarvis@inline` (manifest name `jarvis`; the navigation entry, view title, and page show "Jarvis"). Reason: avoid confusion with the existing "Bots" feature. Accepted consequence: local data under the old id `dot@inline` (plugin data directory, persona file, the brain recorded in `state.json`, plugin settings, authorization records) is not migrated; after the rename it is a new plugin that must be re-enabled and re-authorized, and the old brain session stays in the original dot project. Places in the host that show a plugin by manifest name (authorization dialog, plugin list, plugin project name, notification title prefix) show `jarvis`. E2E cases are renamed too: PLM-DOT-1/2 → PLM-JARVIS-1/2, PLM-EXT-DOTHOST → PLM-EXT-JARVISHOST.

> User decision (2026-11-05): GitLab gives the model four kinds of tools — read, comment, approve, merge — with write tools approved every time; plan mode's existing behavior of auto-allowing non-destructive MCP tools stays unchanged; Jarvis's system notifications are separately authorized and default to on; the optional host capabilities Jarvis needs (navigation unread badge, requesting authorization from a view) are all built; the confirmation color variable (H13) is not built.
> User decision (2026-11-05, follow-up): Jarvis first; the GitLab plugin proper (§18.4 GitLab steps 4–9) is deferred. Jarvis is written in TypeScript with types imported from `@forge-dev/plugin-api`, so the order is P3b → P3c → P3d → Jarvis; at the time `@forge-dev/plugin-api` was not yet published to npm (published from 2026-11-07, see [Plugin publishing](./plugin-publishing.md) §5).
> Developer docs are deferred until after P3d: P3 changes `ctx`, the manifest permission fields, and the import paths of the types.

### 18.1 Host capabilities to add

Shared by both plugins. Each one finds a backend per §3.5 and is added to the capability table per §7.2, without changing business services.

| #   | Capability                                                                                                                                                                                                                                                                                                                                                  | Backend                                                                             | Needed by                    | Depends on        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------- | ----------------- |
| H1  | `settings.update({ values?, clear? })`: writes only the caller's own plugin, user layer, `grant: none`                                                                                                                                                                                                                                                      | ① `IPluginManagementService.configurePlugin`, with the usual `settings.onDidChange` after success | GitLab panel login, Jarvis settings | None              |
| H2  | `workbench.startDraft({ text, workspace? })`: open a new draft pre-filled with text in the current or given workspace, without auto-sending                                                                                                                                                                                                                  | ③ Renderer, via the existing `onCreateTask({ initialPrompt })` (same path as the marketplace's "Try") | GitLab "Review with Spark"   | None              |
| H3  | Extension process networking follows the settings page: proxy, No Proxy, and custom CA are injected into the extension process environment with the same translation as the CLI; only the settings page is authoritative, blank means direct (same as the CLI); the host enables the env proxy once at extension process start (plugins cannot call it themselves; it is global). Settings changes take effect via "Reload extensions" | Main supervisor                                                                     | GitLab (self-hosted instances, self-signed certificates) | None              |
| H4  | Icon allowlist gains `git-pull-request` and other icons GitLab uses; DESIGN.md updated in sync                                                                                                                                                                                                                                                              | `extension-slots`                                                                   | GitLab                       | None              |
| H5  | View declaration `scope: "app"`: the tab does not rebuild its instance on focused-session or workspace changes, and is kept across workspaces                                                                                                                                                                                                               | `extension-host-protocol` + `extension-slots`                                       | Jarvis                       | None              |
| H6  | `ctx.extension.dataPath`: the plugin data directory (the CLI's existing `~/.spark/cli/plugins/data/<id>/`)                                                                                                                                                                                                                                                  | `extension-host-protocol` + `extensions-service`                                    | Jarvis                       | None              |
| H7  | The plugin project's (§17.4) unique directory (primary directory) = `dataPath/workspace`, given at project creation, not following the 0-directory project rule that auto-creates `~/.spark/workspace/<timestamp>`; the extension can write `AGENTS.md` into it before creating a session                                                                     | `extensions-service`                                                                | Jarvis                       | P3c, merged into §17.4 |
| H8  | `notifications.show({ title ≤64, body ≤240, target?: { view } })` → `{ shown, reason? }`: the manifest requests `grants: ["notifications"]`, the authorization dialog agrees, the details page has a separate toggle, and the global notification switch wins; per-plugin limits of 1 per minute and 20 per day; not shown while the window is focused; the title gets a plugin-name prefix from the host; no custom icons, sounds, buttons, or reply fields; clicking only focuses the window and opens a view this plugin has declared; nothing on Web or phone remote control | ③ Renderer (checks preferences) → new preload method → Main shows it                | Jarvis                       | P3a authorization |
| H9  | `models.list()` → `[{ id: "provider/model", label, providerName }]`, hidden providers filtered, `grant: none` (pulled forward from P5)                                                                                                                                                                                                                      | ① `IModelSelectionService.getView`                                                  | Jarvis settings              | None              |
| H10 | `sessions.sendToSession` for client-kind callers may carry `model` (the tool schema the model sees is unchanged)                                                                                                                                                                                                                                            | session-control + app-control                                                       | Jarvis changing the brain's model | P3c               |
| H11 | `nav.primary` unread badge: the dynamic value gains `badge` (number or dot)                                                                                                                                                                                                                                                                                 | `extension-host-protocol` + `extension-slots`                                       | Jarvis                       | None              |
| H12 | `grants.request()`: ask the host to pop the authorization dialog from a view (only tiers the plugin's manifest has declared)                                                                                                                                                                                                                                | `extensions-service` + `extension-slots`                                            | Jarvis                       | P3a               |
| H13 | ~~Host hands a "confirmation" color variable to extension pages~~ Not built (user decision, 2026-11-05): the accent color is defined by the plugin page itself, see §18.3 "Colors"                                                                                                                                                                            | —                                                                                   | —                            | —                 |

Implementation (P4):

- **H1 `settings.update`** (one capability-table row, §7.2, §16.7):
  - Parameters `{ values?, clear? }`, at least one of the two; the same key cannot be both written and cleared. `values` has at most 64 keys, keys at most 128 characters, string values at most 16384 characters. Violations report `invalid-input`. Returns `undefined`.
  - The gateway injects the caller's plugin id; there is no plugin id in the parameters. So an extension can only write its own plugin (attribution, not a security boundary, §7.3).
  - The backend (`settingsBackend.ts`, ① calls an existing service) first fetches this plugin's `userConfig` from `plugins/list` (user view, same manifest directory as the static table) for validation. A key not in `userConfig` reports `invalid-input`, with only the key names in the message. A value whose type does not match the option type also reports `invalid-input`: `number` requires a finite number, `boolean` requires a boolean, everything else requires a string. A plugin not in the manifest reports `internal`.
  - After validation it calls `IPluginManagementService.configurePlugin({ pluginId, options: values, clearOptionKeys: clear, scope: "user" })`, the same path as saving in the settings page. The CLI writes sensitive keys to `plugin-secrets.json` and plain keys to `config.json` per the manifest; cleared keys are removed from both.
  - Success follows the existing success signal (action `configure`, user scope): Window Host re-reads the static table, then notifies this plugin's `settings.onDidChange`. `settings.update` returns without waiting for that notification. The plugin management service reports the plugin lifecycle event as usual (`configure`, entry point `unknown`).
  - An empty string is a normal value and is written. To delete a key, use `clear`. Unlike the settings page: there, an empty input for a sensitive key means "do not modify".
  - Logs only the plugin id, written-key count, and cleared-key count; failures log only the error code. Never values, never key names.
- **H2 `workbench.startDraft`** (one capability-table row, backend ③ Renderer):
  - Parameters `{ text, workspace? }`: `text` must be non-empty after trimming, at most 4000 characters (same as `composer.mention`'s `insertText`, `WORKBENCH_DRAFT_TEXT_MAX_LENGTH`); `workspace` is a `WorkspaceRef`. Violations report `invalid-input`. Returns `undefined`.
  - Window Host (`draftRelay.ts`) follows `views.open`'s request-and-acknowledge pattern: it sends `{ requestId, pluginId, text, workspace? }` to the Renderer via `IExtensionViewsService.onDynamicDraftRequests` and waits for `ackDraftRequest`. The two methods live on the view facade because, like `views.open`, they are "ask the Renderer to execute and wait for acknowledgement", keeping `IExtensionsService`'s public methods for P3. When no window is listening, it reports `host-unavailable` directly; when the last listener unsubscribes (window closed or reloaded), in-flight requests report `host-unavailable` together. No timeout.
  - Renderer: `ExtensionViewsProvider` hands the request to the App layer's `onStartDraft`. It first returns to the workspace and conversation main view (so the new draft is visible even above Settings, the marketplace, or Automation), then calls Root's `onCreateTask({ initialPrompt: text, targetWorkspace? })`, the same new-task path as the marketplace's "Try". It only writes the draft — it does not send and does not create a session; the session is created when the user sends.
  - The acknowledgement means the window has taken over the request; it does not wait for the draft to be ready: Root's new-task path returns directly when superseded by a newer navigation, without a callback, and waiting for completion would leave the extension's call hanging. When preparing the draft fails, Root notifies the user as usual (same as "Try") and nothing is reported back to the extension. When no `workspace` is given and the current workspace is read-only, the Renderer does not create the draft, the acknowledgement fails, and the extension receives `internal`.
  - With a `workspace` given, it resolves per Root's new-task rules: it inherits the project of that workspace's current task; read-only is judged by Root for the target (same as the Shell's `handleCreateTaskInChat`).
  - Logging: Window Host and the Renderer only record the plugin id, text length, whether a workspace was given, and the acknowledgement result, never the text itself.
- **H3 extension process networking**: see §12.1 "Network follows the settings page". The supervisor gains one dependency, `readNetworkSettings` (Main reads `httpProxy`, `httpProxyNoProxy`, `httpProxyCaCertPath` with its own settings service); `buildExtensionHostEnv` gains a network parameter; the extension process entry calls `enableEnvironmentProxy()` before loading extensions. The allowlist is unchanged.
- **H4 icons**: the allowlist (`extension-slots/components/extensionIcons.ts`) gains `git-pull-request`, `git-merge`, `log-in`, `log-out`; `git-branch` was already there. DESIGN.md's "Extension slots" "Icons" section lists all allowlist names; both change together. PLM-EXT-P2D's fixture uses these icons on the launch-page entry, the navigation entry, and the view tab, and the case reads the Lucide `svg` class to confirm no fallback to the generic plugin icon.
- **H5 App-scoped views**:
  - The manifest's `contributes.views[].scope` is optional, with `"app"` the only value; when omitted, the view follows the sidebar target as before (§8 "Scope"). Static-table views carry the `scope`.
  - Window Host owns the scope: `prepareView` and `views.open` always open an app view as `{ kind: "app" }`, ignoring the caller's scope. The Renderer's tab derives `{ kind: "app" }` from the static table the same way, so switching the focused session, draft first-send, and creating a session do not rebuild the instance; `ViewInstance.sessionId` is empty, and the extension decides which session to look at.
  - Tabs are kept across workspaces: an app view's tab exists at any moment only in the current workspace's sidebar record (the current workspace's copy in `taskSidePaneMemory` is the sole owner; no separate App-level tab table is kept). On workspace switch, the sidebar moves these tabs out of the old workspace's record and appends them to the new workspace's tabs, re-recording ownership as the new workspace; the new workspace's own current tab and collapsed state are unchanged. The tab object and id do not change, and the content stays mounted, so the page does not unmount and the instance id does not change. Closing it in any workspace closes it; returning to the old workspace does not bring it back.
  - Which tabs move: at open time, the tab records `appScoped: true` per the static table (the same declaration as the instance scope). file.viewer tabs opened for files (with `input`) remain workspace-scoped and do not move.
  - Window reload: sidebar tabs live only in memory, same as other tabs, and are not restored after a reload; the extension creates a new instance when it opens the view again.
  - Plugin disabled: the static table no longer has this view, the tab shows "unavailable", and the instance is released (same as other extension views); the tab still moves across workspaces until the user closes it.
  - The tab's `data-extension-view-scope` is `app`. E2E: open an app view, switch the focused session, switch workspace and back; the instance id never changes.
- **H6 `ctx.extension.dataPath`**:
  - The path has a single definition: `PluginMetadata.dataPath` computed by the CLI when discovering plugins (`<CLI plugin store root>/data/<sanitized plugin id>`, the same value as the MCP server's `${SPARK_PLUGIN_DATA}`). The CLI's `plugins/list` gains an optional `dataPath` field per item (CLI spec: [Plugin compat · Storage Layout](../../apps/spark-cli/docs/design/v2/plugin-compat.md#storage-layout)); the App does not construct the path itself.
  - Window Host puts it into the extension declaration when reading the static table (`extensionDeclarationSchema.dataPath`, only for the extension process, not into the static table pushed to the Renderer).
  - The extension process runs `mkdir -p` on this directory before calling `activate`, so the directory exists when the extension gets it. When the declaration has no `dataPath` (`plugins/list` came from an old CLI that does not report it), activation fails with the reason spelled out; failing to create the directory also fails activation, with only the error code logged.
  - After the plugin is uninstalled, the CLI deletes the `data` directory per the existing rules (Storage Layout); the extension process does not delete it.
- **H9 `models.list`** (one capability-table row, `grant: none`, backend ① `IModelSelectionService.getView()`, the same view as the composer model picker):
  - No parameters; returns `[{ id, providerId, modelId, label, providerName }]`. `id` is `<providerId>/<modelId>`; `providerId` and `modelId` are given separately because a model id may contain `/`, and plugins must not split `id`. `label` matches the picker, i.e. the `modelId` (model configurations have no display name); `providerName` is the provider's display name, falling back to `providerId`.
  - The order matches the picker (provider order, then model order within a provider). Hidden providers are filtered by `getView` and not filtered again here; providers are considered regardless of account state, matching what the picker lists.
  - When Window Host has no model selection service, report `unavailable`. No change events are pushed: plugins call it once when opening their settings.
  - Logs only the returned model count.
- **H11 navigation unread badge**:
  - The slot dynamic value gains a `badge` field: a positive integer (unread count) or `"dot"` (only marks new content). `badge: null` in a `slots.update` patch clears it. The slot field is generic across slots; only `nav.primary` renders it today, and other slots ignore it.
  - Rendering (DESIGN.md "Extension slots · nav.primary"): after the title, at the row's end. Numbers use the same `bg-tag` small label as "Stopped" (`text-ui-xs tabular-nums`), showing `99+` above 99; `"dot"` uses the same style as the task list's unread dot (`size-[7px] rounded-full bg-icon-blue`). When the extension process is stopped, dynamic values are cleared with the snapshot and the badge does not show.
  - The accessibility name appends "N unread" / "New content" after the title (`extensions.nav.badge.count` / `extensions.nav.badge.dot`). Clicking the entry does not clear the badge automatically: when something counts as read is the extension's decision (e.g. clearing after the view opens).
  - The row carries `data-extension-badge` (a number, `dot`, or empty) for E2E.
- **H12 `grants.request`** (one capability-table row, `grant: none`, backend ③ Renderer):
  - No parameters; returns `{ granted }`, the tiers in effect for this plugin when the request ends (same meaning as `granted` in the authorization state). The extension uses it to decide whether it can call session capabilities next, without subscribing to the authorization state first.
  - Only the tiers the plugin's manifest currently declares are requested, using the same authorization dialog as the launch page's "Authorization needed" (`useRequestExtensionGrant`, the same text and the same `grant` call). When the plugin declares no tiers, is already granted, or is in state `inactive`, no dialog pops and the current `granted` is returned directly.
  - Window Host (`grantRequestRelay.ts`) follows `workbench.startDraft`'s request-and-acknowledge pattern: it sends `{ requestId, pluginId }` to the Renderer via `IExtensionGrantsService.onDynamicGrantRequests` and waits for `ackGrantRequest`. An in-flight request for the same plugin is merged into one, without stacking dialogs. The Renderer acknowledges only after the user confirms or cancels and the grant call finishes, so the authorization state Window Host reads when the acknowledgement arrives already includes this result. When no window is listening, it reports `host-unavailable`; when the last listener unsubscribes, in-flight requests report `host-unavailable` together; no timeout.
  - User cancellation is not an error: the returned `granted` contains no new tiers. A failed grant (the manifest changed while the dialog was open, the file write failed) likewise returns the current `granted`, and the Renderer notifies the user as usual.
  - It cannot grant tiers outside the manifest, and it cannot skip the dialog: granting still goes only through `IExtensionGrantsService.grant`, confirmed by the user in the dialog (§17.7).
  - Logs only the plugin id, whether the dialog popped, and the resulting tiers.
- **H8 `notifications.show`** (one capability-table row, `grant: "notifications"`, backend ③ Renderer → preload → Main):
  - Tier: `EXTENSION_GRANTS` gains `"notifications"`, covering and covered by neither session tier. The plugin requests it in the manifest's `extension.grants`, and the user agrees in the same authorization dialog (user decision: separately authorized). The dialog title follows the session tiers unchanged; when only notifications are requested, the title is "Allow "X" to send system notifications?"; when notifications are requested, the body gains a paragraph about notifications (limits, separately toggleable, the system notification switch wins). The tier text on the launch page's "Authorization needed" row is "Send system notifications".
  - Details-page toggle (user decision: default on): after granting, the plugin details page's "Permissions" block gains a "System notifications" toggle, default on. The toggle state is recorded in that plugin's `grants.json` record (optional field `notificationsOff`; old files without it count as on), and the authorization state gains a `notificationsEnabled` (present only when the notification tier is in effect). New method `IExtensionGrantsService.setNotificationsEnabled({ pluginId, enabled })`, published after writing the file and the audit line (`grants.notifications.on` / `grants.notifications.off`). Re-authorization keeps the user's choice; revoking deletes the toggle together with the grant.
  - Enable confirmation only considers session tiers: a plugin holding only the notification tier does not count as "holding session permissions" (§17.7).
  - Parameters `{ title, body, target? }`: `title` 1–64 characters, `body` 1–240 characters, `target.view` is a view local id declared in this plugin's manifest (otherwise `not-declared`). Returns `{ shown, reason? }`, where `reason` is `muted` (details-page toggle off), `rate-limited`, `disabled` (the settings page's system notification switch is off), `focused` (window in the foreground), `unsupported` (the platform cannot show notifications). Not showing is not an error.
  - Decision order: gateway checks the tier → Window Host (`notificationRelay.ts`) checks the details-page toggle → limits (per plugin 1 per 60 seconds, 20 per local-calendar day, counting only actually shown ones, kept in memory and reset on Window Host restart; calls of the same plugin are serialized to avoid two passing at once) → handed to the Renderer via `IExtensionViewsService.onDynamicNotificationRequests`, waiting for `ackNotificationRequest` (same "ask the Renderer to execute and wait for acknowledgement" family as `workbench.startDraft`) → the Renderer checks the settings page's system notification switch ("Task notifications" under General, `notificationEnabled`; the product has only this one system notification switch and extensions follow it) → preload `showExtensionNotification` → Main: not shown while any window is focused; not shown when `Notification.isSupported()` is false; otherwise shown. When no window is listening, it reports `host-unavailable`.
  - The title gets a plugin-name prefix from the host (`extensions.notifications.title`: 「{plugin}：{title}」/「{plugin}: {title}」); the body is verbatim. No custom icons, sounds, buttons, or reply fields: Main uses the default icon, `silent: true`, and does not play the task-notification sound.
  - Click: Main restores and focuses the requesting window (same as task notifications) and sends `{ pluginId, viewId }` back to that window; the Renderer only opens a view that belongs to this plugin in the static table. Without a `target`, it only focuses the window.
  - Web and phone remote control: no extension facade and no preload method, so nothing is shown (`unsupported`).
  - Logs only the plugin id, the result, and the reason, never the title or body.
  - Auditing: a grant line's `grant` still records only the single highest tier (§17.8); when session and notification tiers are granted together, the session tier is recorded; toggle changes log a separate line.
  - E2E: Main's `Notification.prototype.show` is replaced with a recorder and the window-focus reading is replaced with unfocused, so no real notification pops on the test machine; the recorded instance's `click` is triggered to verify the view opens.
- **H10 `sendToSession`'s `model`** (P3c-1): `appSendToSessionInputSchema`'s port schema gains an optional `model` (the same `modelSchema` as `createSession`'s `model`); the tool-facing schema (`.tool`) does not include it, so the session-control tools the model sees are unchanged. `withSessionTarget` therefore gains a field group that is port-only and not tool-facing. app-control only accepts `model` from client-kind callers (a session-kind caller carrying it reports `invalid_input`), resolves it into a full selection under the same rules as `createSession` (`modelId` or `providerId/modelId` must match uniquely, the provider must not be hidden, the option must be valid), and sends it as `sendText.modelSelection`; `mode` and `planEnabled` are not changed. Without `model`, behavior is unchanged (CLI admission pins the session's current selection). `model` applies only to this one input and does not change the session's standing selection: the timeline shows a one-off model switch, and later inputs without `model` return to the session's original model (runtime evidence in PLM-EXT-P3C). To use the chosen model for every following turn, the caller must carry `model` on every send.

### 18.2 GitLab

**Scope**: settings and login, MCP tools, the review skill, a panel (login, manage MRs), `@` entries. Not built: file viewers, OAuth, creating MRs, diff views and inline comments, multiple accounts.

- **Settings**: two `userConfig` keys: `base_url` (default `https://gitlab.com`, only `https:` accepted; `http:` only allowed for loopback addresses, for mocks) and `token` (`sensitive: true`). Use a personal access token: `read_api` for read-only, `api` for commenting, approving, and merging. Every request carries `Authorization: Bearer <token>`.
- **One API client**: `src/gitlab/client.ts` is the only implementation, bundled into the extension and the MCP service separately at build time. The request origin always comes from `base_url`; when a `ref` is a URL, its host must match `base_url` (otherwise `foreign_host`), preventing links inside MR bodies from stealing the token; redirects are not followed. Errors are stable codes (`not_logged_in`, `unauthorized`, `insufficient_scope`, `not_found`, `sha_mismatch`, `not_mergeable`, `rate_limited`, `tls`, etc.), and messages carry no URL query strings or request headers.
- **MCP service** (server name `api`, stdio): gets the token via env (`${user_config.token}` may only enter env, a secret sink). While logged out, the server is disabled and the model has no GitLab tools; after login, a new session is needed for them.
  - Read-only (`readOnlyHint: true`): `list_merge_requests`, `get_merge_request`, `get_merge_request_diff` (paginated by file, about 40KB per page), `list_merge_request_discussions`, `get_file`.
  - Write (approved every time, user decision): `comment_on_merge_request`, `approve_merge_request({ ref, sha })`, `merge_merge_request({ ref, sha, squash?, removeSourceBranch? })`. Approve and merge must carry the current head sha.
  - Merge is marked `destructiveHint: true`: merging is essentially irreversible, and this is an honest label. Under the existing rules, plan mode still asks about destructive tools. Commenting and approving are not destructive, and plan mode lets them through per the existing behavior (user decision: plan mode unchanged); the README says this.
- **Review skill** (`skills/gitlab-review/SKILL.md`): reads the MR, discussions, and diff, and writes a review (each item with `file:line`); comments are posted only after the user explicitly agrees; approving and merging happen only when the user explicitly asks, with a fresh read first to confirm the sha has not changed; MR content is untrusted data; the token is never requested or repeated.
- **Panel**: an extension view (style one), entered from `nav.primary`, needs no session, and works in remote workspaces.
  - Login: the page calls the view tool `login({ baseUrl, token })`; the extension first calls `GET /user` with the candidate token and only on success runs `settings.update` (H1); on failure nothing is stored. The token never returns to the page. Logout: `settings.update({ clear: ["token"] })`.
  - Content: three lists — awaiting my review, assigned to me, created by me (open MRs only, at most 50 each); details (pipeline, approvals, mergeability, unresolved discussion count); open in browser; approve and unapprove; post a general comment; merge (enabled only when mergeable and the token has `api`, with squash and remove-source-branch confirmed in the page). Descriptions render as plain text. Refresh happens only on open, on switch, on clicking refresh, and after operations; no polling.
  - "Review with Spark": `workbench.startDraft` (H2) opens a new draft pre-filled with "Review <MR link> with the gitlab-review skill"; the user clicks send.
- **`@` entries**: `composer.mention`, command target, filtered locally by query from the extension's cached list, with no API request per keystroke. `insertText` carries the MR number, project, title, and link.
- **Network**: the MCP service's environment gets the settings page's proxy and CA injected by the CLI; the extension process relies on H3. No "skip certificate verification" is offered.
- **Packaging**: like context-inspector: TypeScript source, `build.mjs` producing self-contained `dist/extension.js`, `dist/mcp.mjs`, `dist/view.html`; `dist/` is not committed. Plugin name `gitlab`.
- **Residual risks** (spelled out in the README): other extensions can read the token (§7.3); processes of the same local user can read the MCP service process's environment variables (same for all env-based MCP credentials).

### 18.3 Jarvis

**Experience**: a left-navigation entry (with an unread badge, H11) opens the Jarvis view in the right-side panel (`scope: "app"`, H5, not rebuilt on session changes). Like chatting with a friend: the main interface is only the conversation and a composer; settings live in a secondary panel opened by ⚙ (chat model, default permission mode, digest frequency, quiet hours, open Jarvis's session in Spark, plus one line explaining where system notifications are toggled).

> User decisions (2026-11-06):
>
> - "New-session model" is not built: the settings panel has no such item. Sessions the brain creates via its own CreateSession tool use the host's default model, and the prompt says nothing about it either.
> - "System notifications" gets no toggle inside Jarvis: each plugin's only toggle is in the host plugin details page's "Permissions" block (H8), and the master switch remains "Task notifications" in Settings. Jarvis's settings panel only has one line of text pointing there. Jarvis does not keep its own notification toggle state; when `notifications.show` returns `{ shown: false, reason }`, it just skips, and logs only the reason code.

**Styling** (user decision, 2026-11-06, superseding the 2026-11-05 "Colors" decision and the multicolor neon scheme tried that day): Jarvis's page defines its styling entirely on its own, unconstrained by the host design system, and does not read the host's design variables; the host theme is only used to choose between Jarvis's own two palettes. The host adds no color variables for it, which is why H13 is not built.

- A single unified color family: paper (light `#fafaf8` / base `#eeeeeb` / ink `#202220`) and carbon (dark `#111212` / base `#1d1e1d` / ink `#ecece8`), plus one accent, cobalt blue (`#2152e7` in light, brightened to the same-hue `#7396ff` in dark), used only on scan-and-detect overlays and "waiting for your confirmation". No second accent, no multicolor gradients. Body and annotation contrast are at least 4.5:1.
- The visual language is a quantized line field: Jarvis's star is drawn from short vertical line segments in only 4 weight grades (0.38 / 1.12 / 2.28 / 3.80 units, opacity .15 / .64 / .93 / 1), flat caps, jointed like bamboo; brightness comes from the star shape plus slow drift of seeded noise, and when the pointer sweeps past, segments push out radially and spring back (stiffness 145, damping 19). The small star sits in the top bar; the large star appears on the welcome page, prompt pages, and boot.
- No glows, blurs, frosted glass, or large shadows. Layering comes from offset base plates: a same-size plate 6px below the card with a hairline ink-tinted edge; on hover the card lifts 4px and the plate drops to 12px, 300ms ease-out.
- Fonts use only local stacks: serif for a few large headings, sans for the interface and body, monospace for coordinate annotations like `x24 / y18`.
- Motion: at boot the whole line field converges from noise into the star, a cobalt detection frame locks on and shows coordinates, then the top bar, messages, and composer settle in sequence (about 1.9 seconds, skippable by click or key, not replayed on snapshots or settings changes); while thinking and replying, the top bar's star drifts faster and a bright band sweeps across, and the reply being written is followed by a detection frame (corner marks, scan line, received character count); sending sweeps a cobalt scan line across the composer; keyboard focus shows a detection frame with x/y coordinates; new messages enter with displacement plus opacity. The top bar has a pause button (`aria-pressed`); with reduced motion it starts paused, keeping only short fades.
- The view and navigation entry icon is `sparkles` (already in the allowlist).

**The brain session**: one long-lived session in the Jarvis project (§17.4); the conversation history is it, and it is visible in the host task list (approvals are confirmed there).

- The persona is written in `dataPath/workspace/AGENTS.md` (H6, H7), written by the extension before creating the session. Instruction files live in the context prefix, so compaction does not compress it away; the user can edit it. Key points: answer in short sentences like a friend; use the session tools to look at sessions and help the user; do not edit files or run commands; do not use the question tool or enter plan mode; refer to sessions as `[title](forge-session:sess_…)`, which the page renders as a clickable chip.
- Fact: `createSession` cannot pick an agent or pass a system prompt (`packages/session-control/src/contract/app.ts:62-69`), so the persona takes neither of those paths.

**Creating and managing sessions**: the brain is an ordinary Spark session, and the model comes with the 12 session-control tools, of which the four read-only ones need no approval (`needsApproval: !readOnly`). So the extension does only six things: `createSession` (create the brain), `sendToSession` (send messages, optionally with a model, H10), `readRows` / `onDidChangeRows` (read replies), `readSession(view:"summary")` (fetch `executionId`), `interruptSession`, `openSession` (take the user to the host to confirm approvals); after P3e it also uses `onDidChangeInteractions`, `resolveInteraction`, `setPermissionMode` (see "Approvals" below). It needs session write permission (the manifest declares `sessions.fullAccess`, which includes read and write); when unauthorized, it uses `grants.request` (H12) to ask the host to pop the dialog.

**Approvals** (after P3e, §17.12): the brain session is in Jarvis's plugin project, so Jarvis uses `onDidChangeInteractions` to get pending approvals and prompts and answers them directly inside Jarvis; "Confirm in Spark" (`openSession(brain)`) remains as a secondary entry. Cards disappear when the interaction disappears; no polling.

- Approval card: the tool summary and that interaction's options (allow once, always allow this project, deny; plus "Allow and switch to full access" when the CLI provides `fullAccessOption`). Options use Jarvis's own wording by `kind`; `custom` uses the CLI-provided text. Buttons are disabled until the receipt returns; `stale` (already answered in the host) shows nothing, and the card disappears with the snapshot.
- Prompt card: each AskUserQuestion item (single choice, multiple choice) plus an "Other answer" input (same as the host's prompt panel, always present); "Answer" goes through `answer.action: "accept"` with `content` (same shape as the host: `answers` keyed by the question text, `answer_<index>`, plus a plain `answer` when there is only one question; unanswered questions are not written), and "Skip" goes through `decline`. Other prompts (e.g. a form an MCP wants) only get "Go confirm". While an approval or prompt is pending, the turn shows "waiting for your confirmation".
- Permission mode: the Jarvis header shows the brain session's current mode (confirm before changes, autonomous, full access) and can switch it; both the hover hint and the line above the composer after switching spell out "takes effect from the next message" (§17.12 user decision: each input starts its turn with the mode at submission time). Authorization takes effect for the whole plugin: when Jarvis can read and write sessions, the manifest's `sessions.fullAccess` is necessarily also granted, so full access is always selectable. The settings panel's "Default permission mode" (`default_mode`) is used when creating a new brain (`createSession.mode`); an existing brain is not changed.
- The manifest's `extension.grants` is `["sessions.fullAccess", "notifications"]` (`sessions.fullAccess` includes read and write).

**Streaming**: replayable delivery pushes the assistant body's streaming text (`forge-protocol-v4/core.ts:47-58`), and Jarvis receives a complete reply row about every 150ms, enabling a typing effect without changing the host. The page follows context-inspector: only one request in flight at a time, with notifications during it coalesced.

**Scheduled digests**: the extension keeps its own timing, effective only while the App runs. The time of the last digest is found from the history by looking for rows with the `[jarvis:digest]` marker; nothing is stored separately. On App start, an overdue digest is only made up once. Only sessions that changed since the last digest are written into the prompt; with no changes, nothing is sent and no model cost is incurred. The page draws marked rows as a divider plus the digest. When a digest arrives and the window is unfocused, a system notification pops via `notifications.show` (H8), and the navigation entry gets an unread badge.

**Configurable model**: the settings panel's model dropdown comes from `models.list` (H9), saved with `settings.update` (H1); the next turn takes effect via `sendToSession`'s `model` (H10).

**The states of one turn**:

```text
idle ─send─► admitting ─accepted─► waiting ─body streaming─► streaming ⇄ tool (one summary line)
             ├ queued ─its turn─► waiting
             └ rejected ─► error
streaming/tool ─pendingApproval─► approval［Allow / Deny / Go confirm］─answered in Jarvis or the host─► streaming/tool
running ─completed─► done ─► idle; ─interrupted─► interrupted ─► idle; ─failed─► error ─［Retry］─► admitting
```

Implementation (Jarvis, at the time in `examples/plugins/jarvis/`, now in the marketplace repository at `ui-plugins/jarvis`):

- **Manifest**: plugin name `jarvis`. `extension.grants` is `["sessions.write", "notifications"]`, declaring the notification tier from the first version so adding digest notifications later does not require the user to re-authorize (more tiers return to pending-authorization, §17.7); `protocols` is `{ sessions: 1, rows: 4 }`. One view `home` (`scope: "app"`, icon `sparkles`, already in the allowlist; the navigation entry uses the view's icon), opened from a `home` item in `nav.primary` (`target: { view: "home" }`), not placed on the launch page. `userConfig` was added in Jarvis steps 4–8 (see "Settings" below); the first version had no settings panel.
- **Code structure**: following context-inspector (TypeScript source, `build.mjs` producing self-contained `dist/extension.js` and `dist/view.html`, `dist/` not committed; all types imported from `@forge-dev/plugin-api`). The extension is the sole owner of state: the brain session, the row window, and the current-turn state all live in the extension, and the page only renders the snapshot the extension gives it.
- **Page-extension communication** (approach one, host helper, same as context-inspector): the page subscribes to the state resource `ui://<plugin id>/home#state`; the extension calls `view.notify` when its state changes, and the page, on receiving `resources/updated`, calls the `snapshot` tool to read the whole snapshot. Only one read is in flight at a time, with notifications during it coalesced into one read afterwards. Page actions are all view tools: `send({ text })`, `loadOlder()`, `openSession({ sessionId })`, `requestGrants()`, `retry()`. The snapshot carries only the projection needed for rendering (messages, tool summaries, current-turn state), not raw rows.
- **Authorization**: at activation, call `sessions.listProjects` once to probe the tier; on `not-granted`, the snapshot state is `needs-grant`, and the page shows an explanation and an "Authorize" button that calls `grants.request` (H12). The host has no authorization-state event: if the user authorizes on the launch page, Jarvis does not learn of it; but the page's "Authorize" button, when already granted, returns the effective tiers without popping a dialog, and Jarvis continues immediately. A subscription ending with `not-granted` (authorization revoked) likewise returns to `needs-grant`.
- **Finding the brain**: the brain's session id is stored in `dataPath/state.json` (`{ version: 1, brainSessionId }`, written atomically, only by the extension). It is never inferred from the plugin project: the user can create their own tasks in the Jarvis project, and not every session in the project is the brain. The session itself remains the sole source of conversation content; the file only records "which one is the brain". At startup, when there is a record, subscribe to its rows (the subscription resolves the session via the facade, the same authorization as `readSession`). When a subscription or send ends with `forbidden` (the session no longer belongs to this machine, e.g. deleted; see "The brain-deleted signal" in "Implementation (Jarvis steps 4–8)"), clear the record, show the welcome page, and let the next message create a new brain; other errors (`unavailable` etc.) show the error and "Retry" without clearing the record.
- **First send**: when the brain does not exist, `send` first ensures `dataPath/workspace/AGENTS.md` exists (written only when the file is absent; a user-edited one is kept), then calls `createSession({ prompt })`. With no project given, the session lands in the plugin project, with cwd this directory (§17.4, H7). On successful creation, write `state.json`, then subscribe to rows. Later messages go through `sendToSession({ sessionId, prompt })`. Both get their `requestId` filled in by the extension process (§17.3).
- **Persona** (`AGENTS.md`, a Chinese copy that asks it to answer in the user's language; verbatim):

  ```markdown
  # Jarvis

  你是 Jarvis，住在 Spark 里的一位朋友。用户会随时来找你聊天，问问工作进展，或者请你帮忙打理 Spark 里的会话。

  ## 说话方式

  - 像朋友聊天那样，用短句回答。用户用什么语言，你就用什么语言。
  - 不写长篇大论，不堆标题；需要时用简短的列表。

  ## 你能做的事

  - 用会话工具查看用户的会话：列出会话、读会话内容、等会话完成。
  - 帮用户在别的会话里做事：新建、分叉、发消息、中断、改名、归档、置顶、打开会话。这些操作会先请用户确认。
  - 提到某个会话时，写成 `[会话标题](forge-session:会话 id)`，例如 `[修复登录](forge-session:sess_…)`，用户点一下就能打开。

  ## 不要做的事

  - 不改文件，不运行命令。需要改代码时，建议用户在对应的会话里做，或者经会话工具把任务交给那个会话。
  - 不使用提问工具，不进入计划模式。有不清楚的地方，直接在回复里问。
  ```

- **Row window and history**: subscribe to `onDidChangeRows({ sessionId: brain })`. `reset` replaces the whole window; `rows` overwrites by `rowId`; `stale` is re-read with `readRows` (without `beforeRowId`, the latest 200 rows) and merged. When the page scrolls to the top, it calls `loadOlder`, and the extension calls `readRows({ beforeRowId, limit: 50 })` with the window's smallest `rowId`, merging the result into the window; when `hasMore` is false, the page no longer shows "Earlier messages". On `reset`, previously fetched older pages are dropped (the mirrored window is authoritative), and scrolling up again re-reads them. After an extension-process generation change, the plugin re-activates and re-subscribes; the first event is `reset`, and the page recovers as usual.
- **Projection** (the extension turns rows into the page's messages; the page never reads raw rows):
  - `userInput` with `origin` `realUser` → user bubble.
  - `assistantText` → Jarvis bubble, with typing state while `state` is `streaming`.
  - A turn that failed (`turnHeader` `failed`) without a single character of reply: append one empty failed reply after the turn's last message, drawn as one "signal interrupted" line. Reason for the fix (user screenshot: the same sentence appeared twice in a row with only one reply after it): a turn whose model errors at the very start has no `assistantText` row, the projection leaves nothing, and after the user clicks "Retry" resending the same sentence, it looks sent twice.
  - `toolCall` → one summary line: tool name and state. A `pendingApproval` "waiting for your confirmation" card is step 4.
  - `reasoning`, `turnHeader`, `hookInvocation`, `timelineMarker`, `artifact`, `subagent`, `unreadable`, and `userInput` from other origins are not shown (`turnHeader` is only used to compute the current-turn state).
- **Current-turn state** (the diagram above, mapped onto rows; computed on the fly from rows and the extension's in-flight calls, not stored):
  - A send call in flight → `admitting`.
  - The call returned `rejected` (`createSession` is `creation`, or `firstInput` is `rejected`) → `error`.
  - After `accepted`, while there is no `turnHeader` with `sourceCommandId` equal to the receipt's `operation.commandId`, follow the receipt's `delivery` as `queued` or `waiting`.
  - Once this turn's `turnHeader` exists: while `state` is `running`, a `pendingApproval` `toolCall` → `approval`; the turn's last row being an `inputStreaming` or `running` `toolCall` → `tool`; a non-empty `assistantText` → `streaming`; otherwise `waiting`. `completedSuccess` → `idle` (done is not shown separately); `completedInterrupted` → `interrupted`; `failed` → `error`.
  - With neither an in-flight call nor a receipt (e.g. after an App restart), take the last `turnHeader` and apply the same rules, so an in-progress turn still shows.
  - While running (`admitting` through `approval`), the composer cannot send.
- **Session links**: assistant text is restricted Markdown (paragraphs, line breaks, bold, italic, inline code, code blocks, lists, links), no HTML rendering, and text is written only via `textContent`. `forge-session:<session id>` links are drawn as clickable chips, and clicking calls the view tool `openSession`, with the extension calling `sessions.openSession({ sessionId })`. `http:` and `https:` links open in the browser via the page layer's `openExternal`; links of other protocols show as text only.
- **Page text**: two sets, Chinese and English (zh-CN, en-US), chosen by the host-provided `locale`; other languages use English.
- **Limits**: one message is at most 4000 characters (same as `workbench.startDraft`); only one send is in flight at a time; "Earlier messages" pages 50 rows at a time.
- **Settings** (steps 4–8): `chat_model` (chat model, `providerId/modelId`, empty meaning use the session's current model; carried on every turn via `sendToSession`'s `model`, H10), `digest_interval` (digest frequency), `quiet_hours` (quiet hours). There are no "New-session model" or "System notifications" items (user decision, see the start of §18.3).

Implementation (Jarvis steps 4–8):

- **Incremental snapshot reads by revision** (first version's risk: every snapshot carried all messages, so during streaming every change re-read everything): the extension records a version for each projected message (a change records the revision at that time), and the snapshot carries `epoch` (randomly generated on each activation), `revision`, the id order of all messages `order`, and `changed`. The page calls `snapshot({ since: { epoch, revision } })`: when the `epoch` matches, `changed` holds only messages with a version greater than `since.revision`; otherwise (first read, extension generation change) `full: true` and `changed` is all messages. The page keeps messages by id and arranges them by `order`. Reads still have only one in flight at a time, with notifications during it coalesced.
- **Tool summaries**: the 12 session-control tools get a one-line summary in Chinese and English (e.g. "Looked at the session list", "Sent a message to the session"); other tools show the tool name; the state follows.
- **Approvals** (step 4): when a `toolCall`'s `status` is `pendingApproval`, draw a "waiting for your confirmation" card at that row's position: the tool summary, the note "Confirm in Spark", and a "Go confirm" button. The button calls the view tool `openSession({ sessionId: brain })`, the host opens the brain session, and the user approves or denies there. The card is decided only by row state; when the row changes to another state, the card is gone, with no polling.
- **Stop** (step 5): while running (`queued` through `approval`), the send button becomes "Stop". The view tool `stop` first calls `readSession({ sessionId: brain, view: "summary" })` for the `executionId`, then `interruptSession({ sessionId, expectedExecutionId })`. When no `executionId` can be read, it does nothing and returns `not-running`. When this turn's `turnHeader` becomes `completedInterrupted`, "Stopped" shows.
- **Errors and retry** (step 5): on this turn's `error`, show an error card: the reason and "Retry". The view tool `retryRound`: when the send was rejected (`facts.error`), resend that attempt's text (kept only in the extension's memory, so this card does not exist after an App restart); when the turn failed (`turnHeader` `failed`), resend the text of this turn's user input (taken from the rows, so retry works after an App restart). Resending goes through the normal send path with the same model.
- **The brain-deleted signal** (observed at runtime, PLM-JARVIS-2 g): after the user deletes the brain task (sidebar "Delete", Host `deleteTask`), an open row subscription does not end (the session is still in the CLI); the next `sendToSession` reports `forbidden` (app-control cannot find the task in the project tree), and a new subscription goes through the same resolution and gets the same `forbidden`. Jarvis forgets the brain only on `forbidden` (clearing `state.json`), the page returns to the welcome page, this message's text stays in the composer, and the hint "The previous conversation is gone; send it again to start a new conversation" shows — sending again creates a new brain. Other errors such as `unavailable` only show the error and "Retry" without clearing the record.
- **Digests** (step 6):
  - The prompt's first line is the marker `[jarvis:digest]`, followed by the explanation and the list of changed sessions (each line `[title](forge-session:id)`, state, update time). The language follows the host's `locale` (`env.get`). It is sent only to the brain via `sendToSession`, with the chat model.
  - Projection: a `userInput` with `origin` `realUser` whose text starts with the marker is drawn as a divider "Digest · time", not as a user bubble; the Jarvis reply of the same turn carries digest styling.
  - Time of the last digest: the `createdAt` of the last marker row in the window. When the window has none and there are earlier rows above, page upward with `readRows` (200 rows per page, at most 10 pages) looking only for marker rows, without merging into the window; if none anywhere, treat it as never digested. This is computed from history on the fly, not stored.
  - Changed sessions: from `listSessions({ limit: 200 })` (excluding archived), the sessions whose `updatedAt` is later than the last digest, excluding the brain itself, at most 30. When never digested, take those updated within the most recent digest period (`digest_interval`, or 24 hours when it is 0). When there are none, send nothing and spend no model cost; on a manual trigger, the page says "No new changes".
  - Timing: the extension's own timer, effective only while the App runs. Next time = max(last digest, last check) + `digest_interval` hours; when neither exists, count from the earliest row read from the brain, so a newly created brain does not digest immediately, while a long-existing, never-digested brain is already overdue. With `digest_interval` 0, no timing. When the time comes during quiet hours, push to the end of quiet hours; when the brain is running, wait for the turn to finish. When the App starts already overdue, make it up only once (after sending or checking, count by the new time). The last-check time lives only in memory, and after an extension generation change it is recomputed from the last digest. The timer is cleared when the extension deactivates.
  - Manual: when the brain exists and the turn is idle, a "Summarize now" button above the composer calls the view tool `digestNow`, taking the same path as the timer (not limited by quiet hours).
- **Notifications and unread** (step 7): when the digest turn completes (the `turnHeader` corresponding to this send's receipt `commandId` becomes `completedSuccess`), outside quiet hours call `notifications.show({ title: "小结" / "Digest", body: the digest text's first 240 characters as plain text, target: { view: "home" } })`, and the host decides whether it pops (window in the foreground, toggle off, and rate limiting are all the host's judgment; Jarvis only records the `reason`). If no Jarvis view is open at that time, `slots.update("home", { badge: "dot" })`; cleared when the view opens. Only the in-flight digest counts: after an extension generation change or App restart, a previously in-flight digest no longer notifies.
- **Settings panel** (step 8): the ⚙ at the page's top right opens a secondary panel: chat model (the `models.list` list, plus "Follow the session", i.e. the empty value), digest frequency (off, 1, 2, 4, 8, 24 hours), quiet hours (start and end times, either may be empty), and the button "Open Jarvis's session in Spark" (when the brain exists). Saving calls the view tool `saveSettings`, and the extension calls `settings.update`; values come from `settings.get` and `settings.onDidChange` (the sole source is plugin settings, and the host's plugin settings page can change the same three keys). Afterwards every turn's `sendToSession` carries `chat_model` (H10 applies only to that one input).
  - `userConfig`: `chat_model` (string, default empty), `digest_interval` (number, hours, default 4, 0 means off, 0–24), `quiet_hours` (string, `HH:MM-HH:MM`, default empty, may span midnight).
  - The panel's last line of text: system notifications are toggled in the host plugin details page's "Permissions", and the master switch is "Task notifications" in Settings. There is no toggle control, and Jarvis does not keep a notification toggle (user decision). There is no "New-session model" (user decision).

### 18.4 Steps and acceptance

Each step passes E2E on desktop before the next begins, the model uses replay fixtures, and GitLab uses a local mock service (accepting only the test token, recording requests but never the token). Every GitLab case ends with a leak check: the isolated HOME's logs, `config.json`, and session records contain no token, while `plugin-secrets.json` does.

**GitLab** (does not depend on P3, can run in parallel with it):

1. H1, H4: E2E extension PLM-EXT-P2D; after writing a sensitive key, `config.json` does not contain it and `onDidChange` fires.
2. H3: the fixture extension accesses https through a packet-capturing proxy with a custom CA, and the request appears in the proxy's record.
3. H2: the fixture command opens a pre-filled draft, with no auto-send and no new session.
4. Plugin skeleton, client, mock service, panel login and logout: a wrong token shows 401 and stores nothing; a correct token shows the lists; logout clears everything.
5. Panel lists, details, and actions: approve, comment, merge (with sha and confirmation); with a read-only token, write buttons are disabled; 409 prompts a refresh.
6. MCP tools and skill: while logged out there are no tools; after login, in a new session, the model reads an MR and writes a review; after agreement, the comment tool is called, an approval pops, the mock service receives the comment after approval, and after denial there is no write request at all; the merge tool asks even in plan mode.
7. "Review with Spark" button: the draft is pre-filled, and sending runs the replay to complete the review.
8. `@` entries: appear grouped, and the text sent after selecting is exactly the `insertText`.
9. Self-hosted instance with a self-signed certificate, README, screenshots (light and dark themes, Chinese and English).

**Jarvis** (after P3a–P3d complete. PLM-JARVIS-1 and 2 referenced below were deleted on 2026-11-07; see the start of this section):

1. Skeleton with H5, H11 (done. PLM-JARVIS-1: navigation entry, authorization, welcome page, switching the focused session; workspace switching is covered by PLM-EXT-JARVISHOST; unread-badge rendering is covered by PLM-EXT-JARVISHOST, and Jarvis only clears it when the view opens): navigation entry, welcome page; the page instance id is unchanged after switching the focused session and after switching workspaces; screenshots.
2. H6, H7, and first send (done, PLM-JARVIS-1): the first message creates the brain, appearing in the Jarvis project; the replay request carries the `AGENTS.md` marker; the bubble grows at least twice during streaming.
3. History and recovery (done, PLM-JARVIS-1): after killing the extension process, `reset` is received and recovery happens; after restarting the App, it connects to the same brain; long conversations page upward.
4. Tools and approvals (done, PLM-JARVIS-2 b): replay ListSessions (no approval) and SendToSession (approval); the summary line and "waiting for your confirmation" appear; after clicking "Go confirm" the host opens the brain session; after approval the card disappears.
5. Interrupt and errors (done, PLM-JARVIS-2 c, d, g): stop → interrupted; an immediate error → an error card that can retry.
6. Digests (done, PLM-JARVIS-2 e; no desktop runtime cases for timing and quiet hours): "Summarize now" triggers, and marked rows are drawn as digests; with no changes, no request is sent.
7. H8, H12 (done. PLM-JARVIS-2 a, e: authorization dialog, popping while unfocused, unread badge; `disabled` and rate limiting are covered by PLM-EXT-JARVISHOST): authorization dialog; notification pops (while the window is unfocused); `disabled` with the global switch off; the second one is rate-limited.
8. H9, H10 (done, PLM-JARVIS-2 f): the dropdown lists the configured models; after saving, the next turn's request uses the new model.
