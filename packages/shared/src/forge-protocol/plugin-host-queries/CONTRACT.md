# plugin-host-queries

Extension process P2 needs CLI-provided plugin host capabilities: private storage of sensitive setting values, App-side queries reading this plugin's setting values, and MCP tool candidates for the input box \`@\` panel. Full spec: the "Sensitive Option Storage" and "Composer Mention Items" sections of \`apps/spark-cli/docs/design/v2/plugin-compat.md\`.

This module has these parts:

- This directory's \`contract.ts\`: App <-> CLI wire format (strict schema) and stable error codes.
- CLI \`adapters/src/config/plugin-secrets.adapter.ts\`: read/write, locking, and corruption backup of the private file \`plugin-secrets.json\`, plus the per-layer override rules shared by startup and dynamic MCP.
- CLI \`bootstrap/src/plugin-secrets.ts\`: effective value and source projection, save-time routing and migration, and reset/uninstall cleanup rules.
- CLI \`bootstrap/src/zcode-protocol/plugin-user-options.ts\`: \`plugins/readUserOptions\` handling.
- CLI \`bootstrap/src/zcode-protocol/plugin-mention-items.ts\`: \`plugins/mentionItems\` handling (the session's existing MCP connections, results validated against strict schema).
- \`packages/services/src/spark-agent/pluginHostQueriesClient.ts\`: the App-side client; an old CLI's method-not-found becomes \`{ supported: false }\`. \`getPluginMentionItems\` is an optional method of \`ISparkAgentService\`; \`readPluginUserOptions\` is on no service object and is only obtained in the Window Host process via \`getPluginUserOptionsReader(services)\` from \`packages/services/src/node.ts\`.

Invariants:

- One effective value: runtime MCP expansion, the \`plugins/list\` projection, and \`plugins/readUserOptions\` share the private override rules. User-scope private values win over user config, Workspace scope is read-only private values, and the repository \`plugins.options\` provides no values.
- Values never leak: logs, diagnostics, and errors contain only plugin id, key name, and file path; \`plugins/list\` keeps filtering sensitive values; readers holding sensitive values enter no RPC channel (structurally unreachable, not blacklist-stripped).
- No migration at startup: read paths never write \`config.json\` or private files; only user-config legacy sensitive values may migrate at save time, and repository legacy values cannot.
- Write order: private file first, then \`config.json\`; on mid-way failure both places hold the value, and reads prefer the private file.
- Candidates come only from in-memory sessions: no starting or restoring sessions; tool calls follow the same authorization chain as \`mcp/uiCallTool\` (hooks, permission rules, approvals), with denials mapped to \`plugin_mention_tool_denied\`; errors carry only a stable code and plugin, server, tool names, never the query, denial reason, or tool-returned content.
- Old CLIs return method-not-found, treated as "unsupported" by the App.
- Evolution: the wire format is strict; new fields make old Apps fail parsing, so a new method or capability bit is required.

CLI-internal read example (not an App protocol; return values may contain sensitive values and must not be logged):

```ts
const { file } = await readPluginSecretsFile(resolvePluginSecretsPath(pluginStorageRoot));
// layers are ordered user -> outer project -> inner project; only discovered project config layers are included.
for (const { pluginId, key, value, scope } of resolvePluginSecretOverrides(layers, file)) {
  options[pluginId] = { ...options[pluginId], [key]: value };
  optionSources[pluginId] = { ...optionSources[pluginId], [key]: scope };
}
```
