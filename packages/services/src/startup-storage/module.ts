/**
 * Manifest of the startup-storage module (a module managed by architecture-governance).
 * Layer: adapters. When modifying requires, update architecture-policy.yaml at the same time (the checker verifies the two are consistent).
 */
export const startupStorageModule = {
  id: "startup-storage",
  requires: ["sqlite-migrations"],
  provides: ["startup-storage"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
