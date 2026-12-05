# External Agent MCP server import

## Background

The settings page already supports importing skills, commands and plugins from external Agents. MCP servers are not directory-type resources and cannot reuse the symlink/copy semantics; their import target is `mcp.servers` in the Spark config file.

MCP migration in the onboarding flow only handles legacy generic MCP config migration. The settings page manual import needs to independently scan external Agents' MCP config files and merge the user-selected servers into the Spark config.

## Goals

- Provide an "import from external Agent" entry on the MCP servers settings page.
- The dialog interaction reuses the existing external import dialog: source scope, refresh, two-level source list, per-item selection, global/project target import, and the import result list.
- MCP import does not show the "symlink/direct copy" options, because it only merges config objects.
- Import targets:
  - Global: `mcp.servers` in `~/.spark/cli/config.json`
  - Project: `mcp.servers` in `<workspace>/.spark/config.json`
- A same-named server keeps the existing Spark config; the external server is marked skipped, not overwritten.
- Gemini-related directories are not scanned.

## Scan scope

First batch of supported external MCP sources:

| Agent | Global | Project | Format |
| --- | --- | --- | --- |
| Claude Code | `~/.claude/settings.json` | `<workspace>/.claude/settings.json`, `<workspace>/.mcp.json` | `mcpServers` JSON |
| Codex CLI | `~/.codex/config.toml` | `<workspace>/.codex/config.toml` | `mcp_servers` / `mcpServers` TOML |
| OpenCode | `~/.config/opencode/opencode.json` | `<workspace>/.opencode/opencode.json` | `mcp` JSON |
| OpenClaw | `~/.openclaw/settings.json` | `<workspace>/settings.json` | `mcpServers` JSON |
| Qwen Code | `~/.qwen/settings.json` | `<workspace>/.qwen/settings.json` | `mcpServers` JSON |
| Qoder | `~/.qoder/settings.json` | `<workspace>/.qoder/settings.json` | `mcpServers` JSON |
| Qoder CN | `~/.qoder-cn/settings.json` | `<workspace>/.qoder/settings.json` | `mcpServers` JSON |
| Trae | `~/.trae/settings.json` | `<workspace>/.trae/settings.json` | `mcpServers` JSON |
| Kiro CLI | `~/.kiro/settings.json` | `<workspace>/.kiro/settings.json` | `mcpServers` JSON |
| Roo Code | `~/.roo/settings.json` | `<workspace>/.roo/settings.json` | `mcpServers` JSON |
| CodeBuddy | `~/.codebuddy/settings.json` | `<workspace>/.codebuddy/settings.json` | `mcpServers` JSON |
| Generic `.agents` | `~/.agents/mcp.json` | `<workspace>/.agents/mcp.json` | `mcpServers` JSON |

## Compatibility

- JSON read/write uses structured parsing, preserving the target file's other top-level fields.
- TOML is only read as an external source; the write target is always Spark JSON.
- OpenCode's `command: string[]` is converted to the Spark/Claude-compatible `command + args`.
- The Project target is disabled when there is no workspace.
