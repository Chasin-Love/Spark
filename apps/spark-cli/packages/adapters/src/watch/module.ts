/**
 * The live-config-watch module manifest (an architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml at the same time (the checker verifies the two are consistent).
 */
export const liveConfigWatchModule = {
  id: "live-config-watch",
  requires: ["spark-cli", "plugin-discovery", "workspace-plugin-declaration"],
  provides: ["live-config-watch"],
  publicEntrypoints: ["watched-source.ts", "contract.ts", "../plugins/live-inventory.ts"],
} as const;
