# MCP Config Compatibility Parsing and Diagnostics

## Background

`~/.spark/cli/config.json` may come from an old version, an external Agent import, or the user's own hand editing. Historical configs contain two common kinds of MCP fields:

- stdio servers use `environment` for environment variables.
- HTTP remote servers use `type: "remote"`.

The current runtime schema only accepts `env` and `type: "http" | "sse" | "stdio"`. If any single MCP server failed validation, the old implementation failed the whole user config load, losing unrelated config like `plugins.enabledPlugins` and leaving the plugin management UI in an abnormal state.

## Goals

- Accept `environment -> env` at the config entry.
- Accept `type: "remote" -> "http"` at the config entry.
- Parse MCP servers with per-server fault tolerance: skip an invalid single server and record diagnostics.
- Other non-MCP config keeps its original strict validation, never silently passing unknown runtime structures into the system.

## Behavior contract

- A valid legacy MCP server is normalized and enters `RuntimeConfigPatch.mcp.servers`.
- An invalid single MCP server never blocks the whole `config.json`.
- A skipped MCP server is written into config parsing diagnostics, with the JSON path and the concrete schema problem.
- `createConfig()` writes config file load failures and MCP server skip diagnostics into warn logs, so the user can locate migration problems after exporting logs.
- A top-level config error still marks that config file `loaded=false`, so invalid provider/model/UI config is never partially applied.
- `type: "remote"` is normalized to HTTP per the external import convention; if the target endpoint is actually SSE, it must be written explicitly as `type: "sse"`.
- The diagnostic doc and the built-in diagnosing-mcp skill must distinguish two paths:
  - When the CLI reads config directly, it goes through config entry normalization, accepting `environment -> env`, `http_headers -> headers`, `enable -> enabled`, `type: "remote" -> "http"`.
  - When desktop Settings / an app-managed session delivers MCP, the UI first reads the user directory and then converts to Spark Protocol `mcpServers`. This path should not let users rely on legacy fields; when troubleshooting, first suggest switching to the canonical fields: `env`, `headers`, `enabled`, `type: "http"`.
- When pasting external MCP config into the JSON editor, it must hint that `command` must be a string, and the OpenCode config format `command: ["npx", "-y", "server"]` needs splitting into `command: "npx"` and `args: ["-y", "server"]`, otherwise the settings form treats `command` as a string and triggers a runtime error.

## Verification

- Regression tests cover legacy `environment`, legacy `remote`, and a single bad server not affecting `plugins.enabledPlugins`.
- The diagnosing-mcp skill covers the desktop app-managed path's compatibility differences and the user self-repair wording.
- `pnpm typecheck` and `pnpm lint` serve as boundary checks.
