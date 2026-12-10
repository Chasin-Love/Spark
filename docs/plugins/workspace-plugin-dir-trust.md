# Manual Trust for Project-Directory Plugins

> Status: implemented
> Date: 2026-11-17
> Related: [Workspace-level Plugin Architecture](./workspace-level-plugin-architecture.md),
> [Deep Link and Project Trust Boundary](../security/deep-link-project-trust-boundary.md),
> [Workspace Hook Trust](../specs/workspace-hook-trust.md)

## 1. Background

The project config `<workspace>/.spark/config.json` (as well as `zcode.json` and an explicit `projectConfigPath`) can use
`plugins.dirs` to declare directory plugins distributed with the repo. The 2026-10 security fix (`fix(plugins): block workspace plugin
directories`), to close the attack chain of "opening a repo executes plugin Hooks and starts plugin MCPs", directly dropped the project
`plugins.dirs` at read time. As a result teams could no longer distribute plugins through the repo, and the settings page's "Project" view could not see these plugins.

This spec restores project-directory plugins, but does not load them by default: only after the user clicks "Trust" one by one on the settings page does a plugin take effect in sessions created afterwards.

## 2. User-Visible Behavior

- Settings → Plugins → the "Project" view lists the plugins declared by the project's `plugins.dirs`. An untrusted plugin shows a "Pending trust" badge,
  its toggle is locked off, the menu has no "Enable" and no "Open" UI entry; the row and the detail page provide a "Trust" button.
- While untrusted, the plugin's Hooks do not execute, MCPs do not start, skills, commands and Agents do not appear, and its tools are absent from model requests.
- After clicking "Trust", a record is written to this machine's user-domain storage, with a "takes effect in new sessions" hint. Sessions created afterwards load the plugin per the project/user config's enable/disable
  state; the toggle restores to the enabled state in the config. Already-running sessions do not hot-load newly trusted plugins.
- If the plugin's manifest, Hook/MCP declaration files, or a script pointed to by a Hook command changes (for example a `git pull` brings a new version),
  the plugin returns to "Pending trust"; changing only other files such as skill bodies keeps the trust.
- No popup asks when opening a project or creating a session; sessions also do not show "N project plugins pending trust".
- The "User" view does not read project config, so project-directory plugins never appear there; the same directory the user registered in their own User config's `plugins.dirs`
  loads from the user source and needs no project trust.

## 3. Trust Model

```text
project config plugins.dirs ──► candidate directories (only into ConfigResult.sources.plugins.dirs.workspace,
                          not into the executable config.plugins.dirs)
                              │
plugin discovery (startup / plugins/list) ── per candidate: read manifest + declaration files → declaration digest
                              │
user-domain record workspace-plugin-trust-v1.json ── Trust identity + plugin-root relative path + digest exact match?
                              │
                 ┌────────────┴────────────┐
               match                       no match
   enabled per config, resolve Hook/MCP/       enabled=false, resolve no components,
   skills/commands/Agents, workspaceTrust=     workspaceTrust=pending, only shown on the settings page
   trusted
```

- **Record location**: same directory as the Hook trust store (`<user storage root>/security/workspace-plugin-trust-v1.json`,
  the path derived by `resolveWorkspaceHookTrustStorePath`). Project files cannot rewrite the user storage root, and a same-named file in the repo
  is never read. Writes use a file lock plus atomic write. When the store is unreadable or corrupt it is treated as "no trust", and candidates still show as pending trust.
- **Trust identity**: reuses the Hook trust's `resolveWorkspaceHookTrustIdentityForWorkspace`. Remote workspaces
  use `workspaceIdentity`; a Spark-managed worktree normalizes to the source repo path, so it inherits the source repo's trust
  (rules in Workspace Hook Trust D23). Switching workspace, remote host or computer all require re-trusting.
- **Plugin-root key**: the path of the plugin root relative to the workspace directory, always using `/`. A managed worktree and the source repo get the same key.
- **Declaration digest (v2)**: sha256, over the plugin-root key plus the verbatim content of the following files (newlines normalized to `\n`, missing recorded as null):
  the manifest, `hooks/hooks.json`, `.mcp.json`, files referenced by path in the manifest's `hooks` / `mcpServers`,
  and in-plugin scripts pointed to by Hook commands (#41/R553: project-directory trust covers scripts invoked by hooks).
  From v2, old trust-record digests mismatch, so already-trusted plugins return to "Pending trust" once after upgrade, restored by re-confirming.
  Hook/MCP declarations inlined in the manifest are covered with the manifest text; files referenced through nested arrays expand recursively like MCP loading. Files are ordered by path code points, unaffected by system language settings. The implementation lives in
  `apps/spark-cli/packages/adapters/src/plugins/workspace-plugin-declaration/`, shared by startup discovery, the opened-session live
  directory and trust writing.
- **One trust admits all components**: the plugin's own Hooks are no longer trusted one by one under the project Hook rules.

## 4. Admission Points

- Startup discovery and `plugins/list` share `NodePluginAdapter.discoverPlugins`. bootstrap calls
  `resolveWorkspacePluginDiscovery` (`apps/spark-cli/packages/bootstrap/src/workspace-plugin-trust/`) when constructing the request to read candidates and this workspace's trust records; at discovery the digest and manifest are read from the same batch of
  discovery material, and when the material changes mid-discovery the whole batch is rebuilt, so the declarations the admission decision judges are exactly the ones resolved and executed afterwards.
- The MCP config and skill live directory in an opened session only reuse project plugins already admitted at session start (from the startup discovery result's
  `workspaceTrust.state === "trusted"`), and every re-read recomputes the digest; if a declaration changes mid-session, that plugin's MCP
  and skills are withdrawn. New trust does not enter already-open sessions.
- The plugin extension process only reads the User config view (`configScope: "user"`); project-directory plugins never enter the extension process.

## 5. Protocol and Multi-Device

- `ZCodePluginInfo.workspaceTrust`：`{ state: "pending" | "trusted", pluginRoot, declarationDigest }`，
  only project-directory plugins have it.
- `plugins/workspaceTrust`: parameters `{ workspace, pluginRoot, declarationDigest, trusted }`, result
  `{ accepted, reasonCode? }`. On trust it re-reads the project config and plugin declarations inside the file lock; the digest must match what the settings page saw,
  otherwise it returns `workspace_plugin_declaration_changed`, avoiding "approve A, execute B". `trusted: false` revokes the record of that plugin
  root. When the store is unavailable it returns `workspace_plugin_trust_unavailable`.
- The App side routes through `IPluginManagementService.setWorkspacePluginTrust` to the target Host (local, SSH/WSL/Docker
  remote). Phone remote control reuses the same Host and PluginManagement channel and can click "Trust".

## 6. Verification

- CLI: `adapters/tests/config.test.ts` (candidates only enter sources; illegal values do not break other declarations),
  `adapters/tests/mcp-config-loader-rules.test.ts` (an opened session only reuses admitted plugins whose digest is unchanged),
  `bootstrap/tests/plugins-protocol.test.ts` (pending trust → trust → trusted; skill-body changes keep trust;
  Hook declaration changes return to pending trust and old digests are rejected; another workspace stays pending; revocation; forged repo records are invalid).
- E2E：`WPL-014`（`conversation-session-plugin-mcp-skill-workspace-root`）。
