# CUA target-app display metadata Spec

## Goal

CUA tool cards need to show the actual target app's icon, but the model is not required, and not guaranteed, to resubmit
`bundle_id`. The target app must be resolved by the official CUA runtime from this call's already-verified
`state_id`, `frame_id`, `app_ref` or Helper response, then projected to the
Spark UI。

This capability only changes the display projection; it does not change the 30 CUA tools' names, input schemas, model-visible results,
permissions, side effects, owner/stale guards or delivery-state semantics.

At release, Spark's catalog pin, official plugin wrapper, plugin manifest and official plugin
definition must all align to the `forge-cua@0.5.8` that contains this capability. Updating only the dependency SHA while keeping the old
wrapper version would make the dev-mode bundle work while the formal plugin cache path still lands on the old version; the version consistency check
must block this half-upgraded state.

When `open_application(activate=false)` uses the neutral shortcut for an already-running app, it must also complete
the authoritative display identity through Helper `application_info({pid})`; it must not fall back to the bundle id in the model's
input just because the action was not re-dispatched.

## Authoritative resolution and trust boundaries

```text
model input
  state_id / frame_id / app_ref(pid|bundle_id|name)
        |
        v
official forge-cua invocation context
  session / frame registry / Helper application_info / capture result
        |
        v
MCP CallToolResult._meta["forge.cua/target-app-display-v1"]
        |
        v
official CUA authority gate in Core
        |
        v
CuaToolResultDisplay.targetApp -> Desktop platform icon adapter
```

- Renderer and Desktop main are forbidden from reverse-looking up apps by PID. The PID belongs to the Helper/runtime executing CUA,
  and in remote/shared-host scenarios it cannot be assumed to share a host or namespace with the UI process.
- Core only accepts MCP result metadata that has passed official CUA authority validation. Third-party same-named servers
  or tools do not get this display capability.
- The `bundle_id` in model input is only a to-be-verified reference for the Helper; it cannot directly become the display identity.
- The authoritative app identity first obtained in one call locks the display context. Later settle observations may only supplement
  the same app; on identity conflict, no target app is projected and the UI falls back to the generic CUA icon.

## Producer metadata contract

`forge-cua` appends after the unified tool wrapper completes:

```ts
type CuaTargetAppDisplayMetaV1 = {
  schemaVersion: 1;
  displayName?: string;
  iconLocators: Array<
    | { kind: "darwin-bundle-id"; value: string }
    | { kind: "windows-executable-path"; value: string }
    | { kind: "windows-aumid"; value: string }
  >;
};
```

- `iconLocators` are ordered by priority, at most three; on identity conflict the first authoritative name may be kept but the locators must be cleared,
  so the UI uses the generic icon.
- macOS uses the bundle id captured by the Helper.
- Windows regular apps use the canonical exe absolute path. When the window has a valid AUMID, the AUMID is preferred;
  `ApplicationFrameHost.exe` must not be used as the icon locator after an AUMID failure.
- Linux produces no locator in this round.
- Global tools (access, the list_apps card, display, cursor, clipboard, wait, stop and full-screen screenshots with no
  app owner) produce no target metadata.
- When an app-scoped frame generates a child frame via `zoom`, it must inherit the full app identity (name, PID,
  bundle id, AUMID and icon locator), and keep projecting the same target metadata in this `zoom` result and in later coordinate tools;
  a global frame without an app owner and its child frames must stay targetless.
- `_meta` does not enter the provider-visible tool result; the existing frame-integrity metadata must be preserved.

## Core, persistence and UI

- `CuaToolResultDisplayPayload` stays `schemaVersion: 1`, with a new optional
  `targetApp: { displayName?: string; iconLocators: ApplicationIconLocator[] }`。
  old records need no migration.
- The live `tool_call_result` and the completed tool part metadata use the same bounded display;
  resume/cold hydration consumes the persisted fields directly, without parsing model-visible text.
- Desktop continuous and Web Remote replayable reuse the same V4 row; relay/main adds no
  task, queue, snapshot or recovery state.
- The CUA card's icon lookup order is structured `display.targetApp`, legacy input, legacy JSON result,
  then the generic CUA icon. No parsing of ordinary `app:` text lines is added.
- `IPlatformService.getApplicationIcon` accepts a structured locator request while keeping the string
  compatibility entry. macOS keeps resolving bundles; Windows exe uses Electron `app.getFileIcon`,
  and AUMID is read by Desktop through the Windows Shell `AppsFolder` identity.
- Web, mobile and Linux return `null` and show the generic icon when no native resolver exists.

## Failure and safety

- Locators must pass the runtime schema. Darwin bundle, Windows AUMID and Windows absolute exe
  path are validated separately; Windows exe allows only local fixed-drive absolute paths, and UNC, device paths, relative paths
  and legacy strings must not enter `app.getFileIcon`. Illegal, over-long or non-official sources are all ignored.
- Icon read failure does not change the tool's success status and no error is fed back to the model; Desktop only records a bounded warn,
  and the same locator uses a cache to avoid high-frequency logs and repeated I/O.
- An async icon result must not be written back after the component has unmounted or the locator has changed.

## Tests

- Producer: PID-only, state_id, frame_id, return_state=none, conflicts, concurrency isolation, global tools,
  zoom identity inheritance of app-scoped/global frames, frame-integrity metadata coexistence, and unchanged model content.
- Core/contracts: official authority projection, third-party rejection, old/new display schema, persistence/V4
  round-trip。
- UI/Desktop: structured metadata priority, legacy fallback, unmount safety, cache, locator
  validation, macOS bundle, Windows exe and AUMID adapter.
- Windows real-machine smoke covers regular Win32 apps and the Calculator store app; macOS smoke covers
  Calculator. Windows native smoke that cannot run on the current host must be listed in the commit message.

## 2026-09-17 revision: producer key change + node_repl consumption path

The `forge.cua/target-app-display-v1` described above was replaced by the producer on 2026-08-20
(`forge-cua@2796e8736 feat(cua): own application presentation metadata`) with:
`forge.cua/app-associations-v1`：

```ts
type CuaAppAssociationsV1 = {
  schemaVersion: 1;
  /** 单一目标动作与观察（APP_ASSOCIATION_MODE_BY_TOOL 里声明 "primary" 的工具）。 */
  primary?: { appKey: string; displayName?: string; icon?: { mimeType: "image/png"; data: string } };
  /** list_apps（声明 "items"）：按结果下标关联，携带最多 128 条。 */
  items?: Array<{ resultIndex: number; application: /* 同 primary */ unknown }>;
};
```

- `appKey` replaces `iconLocators`, shaped as `darwin:<bundleId>` / `windows-aumid:<aumid>` /
  `windows-exe:<canonical path>` / `linux-exe:<path>`; consumers derive the locator from the prefix.
- The producer now carries the ≤32×32 PNG captured by the Helper itself. **Spark does not project this `icon`**: the session protocol's
  convention of not carrying data URLs is unchanged, and the icon is still resolved by `IPlatformService.getApplicationIcon(locator)`.
- Spark never implemented consumption of `target-app-display-v1`; `CuaToolResultDisplay.targetApp`
  and `iconLocators` have had no value since 2026-08-20, and the tool card icon has always relied on the legacy
  `readBundleId(input) ?? readCuaResultBundleId(result)` fallback. That fallback is kept only for historical sessions.

After Computer Use moved to `node_repl`, the "official CUA authority gate in Core" hop no longer holds
(the tool name is always `mcp__node_repl__js`, and `readCuaToolName` doesn't match). The new chain moves the trust point forward to the host:

```text
producer _meta["forge.cua/app-associations-v1"].primary
      |
      v  broker 响应，沙箱不可见
node-repl-host CUA bridge（唯一可信记录点）
      |
      v  NodeReplRunResult.cuaApp
node_repl 结果 _meta["forge/nodeReplCuaApp"]（宿主独占写入）
      |
      v
Core `node_repl_images.app` -> UI leading icon
```

- Delivered over sandbox-writable channels (`nodeRepl.setResponseMeta`, `nodeRepl.emitStructuredResult`),
  `forge.cua/app-associations-v1` is always dropped: these two APIs hang on model-visible globals, otherwise the model
  could make the tool card claim it operated on another app. The handling matches
  `forge/nodeReplBrowserScreenshotContentIndices`.
- The `node_repl` server identity is generated by the host and merged last (`resolveAppRuntimeConfig` preserves the built-in
  identity), so users and third parties cannot hijack it with a same-named config, making it safe for Core to consume the host key by that server name.
- See [`cua-tool-app-identity-summary.md`](cua-tool-app-identity-summary.md), section 「node_repl 时代的身份来源」
  ("Identity sources in the node_repl era"), for the full projection and display contract.
