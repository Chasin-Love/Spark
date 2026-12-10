# Settings Page Grouping of Plugin-Registered Resources

Skills, Commands and MCP Servers on the Spark settings page show locally configured resources and plugin-registered resources separately.

A plugin item's description and auxiliary metadata uniformly use `text-ui-sm text-foreground-subtle`, consistent with other settings list items.

## Grouping rules

- Local resources: from the workspace or user config directories, such as `.spark/skills`, `.spark/commands`, user/workspace MCP config.
- Plugin resources: from the `skills`, `commands`, `mcpServers` declared in an enabled plugin manifest.
- Plugin resources show read-only on the corresponding settings page, with the hint "registered by a plugin; make changes in that plugin".
- A manifest `skills` array item points to "the skill directory itself" per the Claude convention (the item directly contains `SKILL.md`),
  while the string form points to "a skill collection directory"; both forms are discoverable (the shared scanning rules are in
  the skills field semantics section of `docs/claude-marketplace-triplet-plugin-compat.md`).
  When an explicitly declared path scans to 0 skills, the plugin detail page's "warnings" area shows the
  `plugin_skill_root_empty` diagnostic instead of staying silent.

## Data sources

- Skills: `skillsService.list()` returns skills with `scope: "plugin"`.
- Commands: `commandsService.list()` returns commands with `source: "plugin"`.
- MCP Servers: the settings page builds the plain plugin MCP read-only list from `mcpServerNames` in the plugin management data; the full MCP config is still injected by the agent runtime at startup from the plugin outcome.
- The host built-in MCP (`node_repl`, shared by Browser Use / Computer Use) is not shown on the settings page (2026-11-05). The Agent no longer projects `hostMcpServerNames`, and the settings page does not read it either; the protocol schema keeps that optional field only for compatibility with older Agents. The host MCP's runtime name and registration method are unchanged, and the resource manager still looks up process ownership against the official plugin definitions.
- The plugin MCP list associates the live status snapshot returned by `mcp/list` by the runtime-injected name `plugin:<pluginName>:<serverName>`. If the snapshot carries a pending OAuth authorization URL, the settings page shows an "open authorization" button on the read-only plugin MCP row, opening that URL through the platform `openExternal` when clicked.
- After plugin MCP OAuth authorization completes, the settings page must not decide to stop refreshing solely by whether the pending authorization URL still exists. A brief intermediate state with no `authorizationUrl` can appear between the authorization callback completing and the MCP reconnecting; the settings page needs to keep a short follow-up refresh window and refresh once immediately when the user returns from the browser to the app, so the row state does not stay pre-authorization.
- A plugin MCP row must explicitly show the live snapshot's `connecting`, `connected`, `disconnected` and `error` states; "plugin built-in" only applies to an enabled plugin with no runtime snapshot yet and must not cover the real runtime state.
- A plugin MCP row must keep the authorization button operable in narrow windows and on mobile Web; longer marketplace names may truncate, but must not squeeze the main info column or cause horizontal overflow.

## Maintenance boundary

Local resources are still edited, deleted or toggled on their management pages. Plugin resources' content, command roots, MCP server config and enable/disable entries belong to the plugin itself; they are maintained through the Plugins settings page or the plugin source files.

The plugin MCP OAuth authorization button only opens the authorization entry the current runtime exposes; editing plugin MCP config, OAuth client secrets or tokens on the settings page is not allowed.
