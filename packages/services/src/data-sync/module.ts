/**
 * Manifest of the data-sync-service module (a module managed by architecture-governance).
 * Layer: app. When modifying requires, update architecture-policy.yaml at the same time (the checker verifies the two are consistent).
 */
export const dataSyncServiceModule = {
  id: "data-sync-service",
  requires: ["services", "shared"],
  provides: ["data-sync-category-service", "device-sync-state-service", "user-config-sync-service"],
  publicEntrypoints: ["index.ts", "contract.ts", "node.ts"],
} as const;
