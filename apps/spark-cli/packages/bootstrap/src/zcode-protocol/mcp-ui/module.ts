/**
 * The mcp-ui module manifest (architecture-governance managed module).
 * The app layer: the handlers of the three app -> agent protocol methods `mcp/readResource`, `mcp/uiCallTool`, `mcp/uiReadResource`,
 * plus the fail-closed serverName attribution validation (any configured MCP server can render an MCP App).
 */
export const mcpUiModule = {
  id: "mcp-ui",
  requires: ["spark-cli", "shared", "mcp-apps-protocol"],
  provides: ["mcp-ui-handlers"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
