# Plugin MCP Skill Case Catalog

Goal: expand the product semantics of the Spark desktop "plugin-provided MCP skill" from import to shutdown into e2e cases, for product, QA and dev review. This catalog's v1 covers only the three most basic happy-path states (not installed / installed and enabled / installed but disabled); the multi-step paths of subsequent import actions, per-skill shutdown, cross-workspace inheritance, uninstall cleanup and similar behaviors get maintained as separate catalog increments.

## Naming and Fixed Markers

- Tool namespace (runtime): after the agent loads a plugin MCP server, `apps/spark-cli/packages/adapters/src/mcp/descriptor.ts` rewrites `plugin:<plugin-name>:<server>` into the anthropic-compatible `mcp__plugin_<plugin-name>_<server>__<tool>`; that is the tool name actually sent to the model. Cases in this catalog always use:
  - Plugin: `e2e-plugin-mcp-ping` (fixture path `packages/desktop/test/e2e/fixtures/plugin-mcp-skill/e2e-plugin-mcp-ping/`)
  - server：`ping`
  - plugin namespace (inside the plugin): `plugin:e2e-plugin-mcp-ping:ping` (only used for debug logs / `getEnabledMcpServers`)
  - Actual name in the model tools array: `mcp__plugin_e2e-plugin-mcp-ping_ping__ping`
  - plugin id (the id inside installed_plugins.json): `e2e-plugin-mcp-ping@e2e-fixture`
- e2e marker prefix: `E2E_PLUGIN_MCP_PING_<STATE>_<runId>`
- State A: `not-installed`; state B: `installed-enabled`; state C: `installed-disabled`

## Enumeration Boundary

| Dimension         | Equivalence classes                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| Install state     | `not-installed`, `installed-enabled`, `installed-disabled`                                       |
| Trigger surface   | `installed_plugins.json` present/missing, `config.json#plugins.enabledPlugins[id]` true/false/absent |
| MCP server startup | `lazy` (spawn only at listTools); `eager` (spawn as soon as the plugin is enabled)             |
| Conversation-layer tool exposure | the `tools[]` array includes the namespaced tool name / does not include it |
| Soft evidence     | chat shows the `chat-tool-call-block-<toolName>` block / does not show it                        |
| fixture reuse     | `fixtures/upstream/plugin-mcp-skill/conversation-session-plugin-mcp-skill-{baselines,installed-enabled}.json` |

## Review Status

| Status        | Meaning                               |
| ------------- | ------------------------------------- |
| accepted      | product expectation is clear; tests can be generated |
| undefined     | product expectation undefined; to be filled in       |
| bug-candidate | current implementation conflicts with the case; not necessarily a protocol problem |

## Case List

| ID  | Precondition                            | User/system event                 | Rule hit                                                       | Expected result                                                                                         | Review   |
| --- | --------------------------------------- | --------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------- |
| P01 | `installed_plugins.json` does not contain this plugin | the user sends ordinary text in chat | `not-installed` baseline | request `tools[]` does not contain `mcp__plugin_e2e-plugin-mcp-ping_ping__ping`; chat has no corresponding tool-call block | accepted |
| P02 | `installed_plugins.json` contains this plugin, `enabledPlugins[id] = true` | the user sends a "call the tool" prompt | `installed-enabled` strong evidence | request `tools[]` contains `mcp__plugin_e2e-plugin-mcp-ping_ping__ping`; chat shows that tool's tool-call block | accepted |
| P03 | `installed_plugins.json` contains this plugin, `enabledPlugins[id] = false` | the user sends ordinary text | `installed-disabled` | request `tools[]` does not contain `mcp__plugin_e2e-plugin-mcp-ping_ping__ping`; chat has no corresponding tool-call block | accepted |

## v1 Verification Record

- 2026-07-05: on local macOS (Apple M4 Pro) + real Electron desktop launch, all three specs pass:
  - P01 not-installed baseline (marker `E2E_PLUGIN_MCP_PING_NOT_INSTALLED_*`, deepseek replay replies with plain text) → passed in 9s.
  - P02 installed and enabled (marker `E2E_PLUGIN_MCP_PING_INSTALLED_ENABLED_*`, deepseek replay replies with `toolUse.name="mcp__plugin_e2e-plugin-mcp-ping_ping__ping"`) → passed in 9s; chat successfully rendered the corresponding tool-call block.
  - P03 installed but disabled (marker `E2E_PLUGIN_MCP_PING_DISABLED_*`) → passed in 7s; `enabledPlugins[id] = false` took effect, request `tools[]` had 0 plugin MCP entries.
- Key fixes (v1 → passing):
  1. `installed_plugins.json` must land in `<E2E_HOME>/.spark/cli/plugins/` and not `cli/` (bootstrap's `pluginStorageRoot = cli/plugins`; `listInstalledPluginRecords(pluginStorageRoot)` reads `<pluginStorageRoot>/installed_plugins.json`).
  2. Install-type plugins have `defaultEnabled = false`, so you must explicitly set `config.plugins.enabledPlugins[id] = true`; deleting the field is treated as the default false.
  3. The tool name the agent injects into the model is `mcp__plugin_<plugin-name>_<server>__<tool>`, not `plugin:<plugin-name>:<server>` (the latter is only used inside the plugin's internal namespace). Replay fixtures and chat assertions must both use the former.

## Fixture Contract

### Written by wdio.conf.ts before e2e startup

- `<E2E_HOME>/.spark/cli/plugins/installed_plugins.json`：
  - State A: `resetE2EHome()` has cleared the E2E home; no plugin install record is written
  - State B/C: rendered from `fixtures/plugin-mcp-skill/installed-plugins.{enabled,disabled}.template.json` (placeholder `__INSTALL_PATH__` replaced with the absolute path), name=`e2e-plugin-mcp-ping`, marketplace=`e2e-fixture`, scope=`user`
- `<E2E_HOME>/.spark/cli/config.json` (must be patched after `seedUpstreamE2EModelConfig`):
  - State B: `plugins.enabledPlugins["e2e-plugin-mcp-ping@e2e-fixture"] = true` (must be explicitly true, because install-type plugins have `defaultEnabled = false` in `NodePluginAdapter.resolveCandidates`)
  - State C: `plugins.enabledPlugins["e2e-plugin-mcp-ping@e2e-fixture"] = false`

### deepseek replay fixture

- `fixtures/upstream/plugin-mcp-skill/conversation-session-plugin-mcp-skill-baselines.json`: shared by A and C, matches `E2E_PLUGIN_MCP_PING_{NOT_INSTALLED,DISABLED}`, replies with plain text `deepseek-e2e-ok`
- `fixtures/upstream/plugin-mcp-skill/conversation-session-plugin-mcp-skill-installed-enabled.json`: B only, matches `E2E_PLUGIN_MCP_PING_INSTALLED_ENABLED`, first replies with `toolUse.name="mcp__plugin_e2e-plugin-mcp-ping_ping__ping"`, then replies with plain text `deepseek-e2e-ok` on the tool-result turn

## Reusing Existing Helpers

- `prepareConversationE2E()` / `startNewTask()` / `sendPrompt()` / `waitForUserMessageContaining()` / `waitForUpstreamRequestContaining()` / `waitForAssistantMessageContaining()` / `waitForChatState()` —— `helpers/conversation-session.ts`
- `ensureToolCrossProductFullAccessMode()` / `respondToToolCrossProductBlockers()` - `helpers/conversation-session-tool-cross-product.ts` (used only in state B, to avoid Full access / permission popups intercepting the tool-call)
- `getToolCallBlockByToolName()` - same file
- New `helpers/plugin-mcp-skill.ts`: `PLUGIN_MCP_TOOL_NAME`, `captureArtifactAdvertisesToolName`, `findUpstreamRequestContaining`

## Not Reused / Not Done Yet

- Real MCP server `tools/call` response loop (v1 trusts deepseek replay forgery; the fixture `server.mjs` only guarantees the agent can start successfully and do listTools when enabled)
- per-skill shutdown (individual skills within a plugin turned off separately)
- end-to-end testing of pulling a real plugin from the marketplace (out of this catalog's scope, which only covers the skill lifecycle "after the plugin has landed")
- clearing cache / data dir / skillRoot rescan after uninstall
- MCP tool inheritance when switching workspace identity across workspaces

## Failure Triage Cheat Sheet

- `installed_plugins.json` ignored by the agent at wdio startup (wrong path) → check `SPARK_STORAGE_DIR` / `homedir()` at `apps/spark-cli/packages/adapters/src/exec/index.ts:78`, and confirm the agent process actually reads `<E2E_HOME>/.spark/cli/`
- `tools[]` namespace is not `plugin:<name>:<server>` → directly grep `toNamespacedServerName` to confirm the implementation
- deepseek capture artifact has no `requestJson` → fall back to text scanning of `record.requestBody` (weak evidence, only proves the marker entered the request body)
