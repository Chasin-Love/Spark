/**
 * The module manifest of mcp-apps-protocol (an architecture-governance managed module).
 * Pure domain: Spark's extension constants for MCP Apps, `_meta` normalization, the `display.ui` schema and sandbox contract types, with zero IO.
 * The page <-> host wire protocol is handled by the official `@modelcontextprotocol/ext-apps`, and this module no longer holds a state machine.
 */
export const mcpAppsProtocolModule = {
  id: "mcp-apps-protocol",
  requires: [],
  provides: ["mcp-apps-protocol"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
