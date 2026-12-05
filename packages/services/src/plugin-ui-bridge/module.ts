/**
 * plugin-ui-bridge module manifest (architecture-governance managed module).
 * Host-side service: reads and validates plugin `ui://` resources, registers sandboxes with main, proxies UI-initiated tool calls,
 * and the registration / claim / return channel of App-Provided Tools (appToolsContract.ts).
 */
export const pluginUiBridgeModule = {
  id: "plugin-ui-bridge",
  requires: ["services", "shared", "mcp-apps-protocol"],
  provides: ["plugin-ui-bridge-service"],
  publicEntrypoints: ["index.ts", "contract.ts", "appToolsContract.ts", "samplingContract.ts"],
} as const;
