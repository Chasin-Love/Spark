# Plugin MCP Session Runtime Merge

## Background

The Spark Dev settings page shows the merged result of plugin MCPs and user MCPs through `zcode/mcp/list`, but when the desktop creates or restores a session, the `mcpServers` the UI passes to the protocol come only from user config with `source === "zcodeagentmcp"`.

## Problem

`resolveAppRuntimeConfig` used to treat `runtimeConfig.mcp.servers` as a complete override. Once the protocol passed in user MCPs, plugin MCPs were no longer merged into the runtime config, so the model side only saw successfully connected servers from user MCPs; for example local user MCPs like `context7`, `exa` and `playwright` were kept, but plugin MCPs like `plugin:chrome-devtools-mcp:chrome-devtools` and `plugin:ios-simulator:ios-simulator` were lost.

## Fix

When resolving the session runtime config, always inject plugin MCPs first, then merge explicit user MCPs:

```ts
{
  ...pluginMcpServers,
  ...(options.runtimeConfig?.mcp?.servers ?? configResult.config.mcp.servers),
}
```

This keeps user config's priority to override a same-named MCP while guaranteeing that plugin-registered MCPs enter the new session's runtime.
