# Plugin lifecycle business telemetry

## Event overview

| Event                  | Trigger                                                                | Main dimensions                                                                  |
| ---------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `plugin_lifecycle`     | final results of install, uninstall, update, restore, configure, enable/disable, source changes, and per-plugin remote sync | action, result, plugin_id/marketplace, entry, trigger, scope, duration_ms |
| `plugin_discovery`     | store or detail becoming visible, search submission; Agent search, recommendation card publish and answer | action, entry, plugin_id (detail), client_kind; no search terms |
| `plugin_usage`         | plugin UI open requests, init completion, instance release, UI-initiated tool calls | action, plugin_id, plugin_component; tool calls carry result/duration_ms |
| `plugin_runtime_error` | plugin UI init entering an error state                                 | plugin_id, plugin_component, error_category; no raw errors |
| `agent_step` (existing) | terminal state of the model really calling Skill/MCP                  | adds plugin_id, plugin_component; keeps the old Skill fields and existing dedup |

## Implementation scope

A plugin management operation reports `plugin_lifecycle` after obtaining the CLI's final result; no start event is reported and no business `operation_id` is added. Network retries reuse the `event_id` TelemetryCore generated. The operation protocol's existing operationId is still used for cancel/progress, not as a business telemetry correlation field. `plugin_intent` is removed.

```mermaid
sequenceDiagram
  UI->>Service: plugin management operation
  Service->>CLI: original command
  CLI-->>Service: result and diagnostics
  Service-->>UI: original result or exception
  Service-->>Main: final result, duration, whitelisted dimensions
  Main->>TelemetryCore: reuse identity and retry
```

Every call is timed independently. Entry context is passed through a proxy wrapper, keeping RPC dynamic methods without expanding and copying service objects. A telemetry failure must not delay, reject, or retry a business operation. The CLI is the sole source of install, configure, and enable/disable facts; list refresh and UI hints do not decide success. dryRun is not reported. Acceptance of a cancel request does not count as operation cancellation; only the original call's explicit cancel error records cancelled.

## Scope

- `plugin_lifecycle`: install, uninstall, update, restore, configure, reset_config, enable, disable, source_add, source_remove, source_refresh. Remote sync uses the target-side import completion result; an export cannot substitute for success; the trigger point is the plugin category of the data-sync dialog ([数据同步 (data sync)](../remote/data-sync.md)), one event per plugin, and inline plugins imported by batch carry the batch duration.
- `plugin_discovery`: the store and details actually becoming visible; search is reported on submission and the raw search text is never uploaded. The store card exposure threshold is not finalized and not implemented. The Agent recommendation chain is in the next section.
- `plugin_usage`: the plugin's own UI open, ready, close, and tool calls, separate from store details and model tool execution.
- Existing `agent_step`: Skill keeps its old fields and adds generic plugin_id/plugin_component; MCP passes the true ownership from the execution-time ToolEntry, never guessed from the tool name.
- Authorization, Hook/LSP aggregation, Agent/Command usage attribution, and inventory snapshots remain future plans; no events are fabricated before their completion points are defined.

Results are success/failure/cancelled/noop/partial. A diagnostics error wins over an RPC resolve; an uninstall target that does not exist is noop; a batch return with both successful targets and errors is partial. Missing per-plugin results never fabricate failed plugins. Versions only use actually returned records and are omitted when missing, never replaced by latestVersion.

## Agent recommendation chain

In-conversation plugin discovery and recommended install (see [Agent 官方插件发现 (Agent official plugin discovery)](../plugins/agent-plugin-discovery.md)) reuse the two events above with `entry=agent_recommendation`. The CLI is the sole fact source: session events are normalized into `plugin.discovery` facts by `PluginDiscoveryFactNormalizer` (same file as tool facts), and the desktop Host assembles the telemetry directly on receipt, handing it to Main's TelemetryCore through the existing `plugin-telemetry` channel. The fact is never forwarded to the renderer or the remote-control execution-side engine, so desktop window count and phone online status cause neither duplication nor loss. An old App only warns and drops unknown facts; an old CLI never produces this fact.

```mermaid
sequenceDiagram
  participant Model as Model
  participant CLI as CLI tools and interaction
  participant N as Fact Normalizer
  participant Host as desktop Host
  participant Main as Main TelemetryCore
  Model->>CLI: SearchPlugins
  CLI-->>N: ToolCallResult
  N-->>Host: phase=searched
  Host->>Main: plugin_discovery agent_search
  Model->>CLI: SuggestPluginInstall
  CLI-->>N: PluginInstallRequested
  N-->>Host: phase=card_shown
  Host->>Main: plugin_discovery recommend_view
  CLI-->>N: PluginInstallResolved（install/skip/cancel）
  N-->>Host: phase=card_resolved
  Host->>Main: plugin_discovery recommend_decision
  CLI-->>N: ToolCallResult (only decision=install)
  N-->>Host: phase=install_settled
  Host->>Main: plugin_lifecycle install/enable
```

| Fact phase        | Event / action                            | Dimensions                                                                                                                                                                                             |
| ----------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `searched`        | `plugin_discovery` / `agent_search`       | result (success/failure), result_count (when parsing succeeded); no query text                                                                                                                                |
| `card_shown`      | `plugin_discovery` / `recommend_view`     | plugin_id, marketplace. Means the CLI published the confirmation card, not that pixels are visible                                                                                                                                |
| `card_resolved`   | `plugin_discovery` / `recommend_decision` | plugin_id, marketplace, decision (install/skip/cancel). cancel means session aborted or interaction revoked                                                                                                             |
| `install_settled` | `plugin_lifecycle` / install or enable    | only the tool terminal state after the user chose install: installed/enabled → success, alreadyAvailable → noop, unavailable/failed → failure, cancel error → cancelled; trigger=user, scope=workspace, duration_ms from confirmation to terminal state |

All events carry `workspace_kind` / `remote_kind`, never `client_kind` (the answer may come from desktop or phone and the CLI does not distinguish). Recommendations without a card (unavailable, already available, previously skipped) report no `recommend_*` events; `agent_step` still records the tool call.

## Whitelist and data boundaries

Common fields and device/user identity are injected by the existing TelemetryCore. event_extra_detail only allows schema_version, action, result, plugin_id, marketplace, source_type, publisher_type, entry, trigger, scope, client_kind, workspace_kind, remote_kind, version_before, version_after, duration_ms, error_category, batch_id, target_count, result_count, plugin_component, remove_cache, and decision, filled per event's needs. source_type, batch_id, and target_count currently stay in the whitelist and are left empty without authoritative data; publisher_type is filled only when the returned record carries it. Fixed enums are validated and text identifiers are length-capped; no config, credentials, URLs, paths, prompts, raw errors, or tool content is uploaded.

The Desktop local Host owns management operation result reporting; phone management requests reuse that Host and do not double-report results from the phone. Phone discovery events are forwarded through the strict whitelist. The existing Agent execution reporting owners for desktop continuous and phone replayable are unchanged; replays add no agent_step.

## Impact and verification

must-inspect: PluginStorePage → pluginManagementStore → IPluginManagementService → CLI; Host → Main → TelemetryCore; CLI tool terminal → V4 fact → conversationTelemetrySupervisor → agent_step; plugin UI provider/bridge.

must-preserve: real business results, scope/remote identity pass-through, cancel/progress operationId, list refresh, no double Agent execution counting, raw content isolation. There is no codegraph index, so calls were traced through the current source; the graph hits capability.plugin-market-ui and capability.data-observability, and the newly added observation edges stay as graph-drift-candidates.

Test coverage: RPC success with diagnostics failure, partial success, dryRun, noop, explicit cancel, concurrent duration isolation, reporting sync/async failure, whitelist, real Skill/MCP attribution, desktop and phone request forwarding. E2E is targeted verification from the real plugin management entry to business reporting, not auto-promoted into formal CI.

The Feishu old drafts of the sequence diagrams and SQL stay unmodified per the user's request; this note records the implementation contract and does not treat the old SQL as acceptance basis.
