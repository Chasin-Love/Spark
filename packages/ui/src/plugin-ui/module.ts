/**
 * The plugin-ui module manifest (an architecture-governance managed module).
 * UI layer: the plugin UI inline card, sidebar tab, MCP Apps host state machine wiring, MessagePort transport.
 * Layer order domain → app → adapters → components: domain is pure functions, app manages lifecycle, adapters bind external capabilities, components render.
 * See this module's CONTRACT.md for behavior boundaries.
 */
export const pluginUiModule = {
  id: "plugin-ui",
  requires: ["services", "ui", "shared", "mcp-apps-protocol", "plugin-ui-bridge", "plugin-sandbox"],
  provides: ["plugin-ui-components"],
  publicEntrypoints: ["index.ts", "contract.ts", "hostPrimitives.ts"],
} as const;
