/**
 * plugin-api module manifest (architecture-governance managed module).
 * contract layer: the plugin-author type package `@spark-dev/plugin-api`, only re-exporting extension-host-protocol and v4 protocol types,
 * with no runtime code (docs/plugins/extension-host.md §17.9).
 */
export const pluginApiModule = {
  id: "plugin-api",
  requires: ["extension-host-protocol", "shared"],
  provides: ["plugin-api"],
  publicEntrypoints: ["contract.ts", "manifest.ts", "sessions.ts", "protocol-v4.ts"],
} as const;
