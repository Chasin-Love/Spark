# Settings directory sources

`command`, `mcp` and `hooks` now read from the Spark Agent convention directories. The settings page only marks a config as `workspace` or `user`, no longer showing directory names as CLI/provider sources.

## Read order

The fixed order for `command` and `mcp`:

1. `<workspace>/.spark/*`
2. `<workspace>/.agents/*` (fallback only when the workspace `.spark` has no valid entries)
3. `~/.spark/*`
4. `~/.agents/*` (fallback only when the user `.spark` has no valid entries)

`command` and `mcp` no longer read `.claude`. The current workspace is the project-level config boundary; the settings service never scans upward through parent directories.

`hooks` keeps the compatibility read order: `<workspace>/.spark/*`, `<workspace>/.agents/*`, `<workspace>/.claude/*`, `~/.spark/*`, `~/.agents/*`, `~/.claude/*`.

## Command

- workspace: prefer `<workspace>/.spark/commands`; fall back to `<workspace>/.agents/commands` when there are no valid commands
- user: prefer `~/.spark/commands`; fall back to `~/.agents/commands` when there are no valid commands
- The settings page shows directory paths, never specific command file paths
- Create/edit writes only `.spark/commands`, choosing user or workspace via a dropdown; `.agents` stays read-only as a compatibility fallback source
- Disabling a command never modifies the markdown file; it uniformly writes `~/.spark/cli/config.json`: `command[命令文件绝对路径].enable = false`; re-enabling deletes that override

## MCP

The MCP settings page and runtime uniformly use the Spark Agent MCP source. The old generic MCP config migrates once into the user-level `.spark` main config, after which the generic location is never read again.

- workspace `.spark`: `mcp.servers` under `<workspace>/.spark/config.json`
- workspace `.agents`: `mcpServers` under `<workspace>/.agents/mcp.json`, fallback only when the workspace `.spark` has no MCP server
- user `.spark`: `mcp.servers` under `~/.spark/cli/config.json`
- user `.agents`: `mcpServers` under `~/.agents/mcp.json`, fallback only when the user `.spark` has no MCP server
- Create/edit writes only the `.spark` main config, choosing user or workspace via a dropdown; compatibility fallback sources stay read-only
- Disabling an MCP server writes back directly into the MCP config object holding that server: `mcp.servers[serverName].enable = false` or `mcpServers[serverName].enable = false`; re-enabling deletes that `enable` field

## Hooks

- workspace `.spark`: `hooks` under `<workspace>/.spark/config.json`
- workspace `.agents`: `hooks` under `<workspace>/.agents/settings.json`
- workspace `.claude`: `hooks` under `<workspace>/.claude/settings.json`
- user `.spark`: `hooks` under `~/.spark/cli/config.json`
- user `.agents`: `hooks` under `~/.agents/settings.json`
- user `.claude`: `hooks` under `~/.claude/settings.json`
- Create/edit writes only the `.spark` hooks, choosing user or workspace via a dropdown; compatibility-source hooks are shown read-only
- The form keeps the process hook's extra JSON fields, so saving from the settings page never loses hooks fields the current UI does not model
- Disabling a hook uniformly writes `~/.spark/cli/config.json`: `hooks[配置目录路径][hook 签名].enable = false`; the signature is composed of `event`, `matcher`, `command`, `args`, and re-enabling deletes that override
