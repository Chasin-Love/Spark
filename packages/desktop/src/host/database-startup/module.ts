/**
 * host-database-startup module manifest (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const hostDatabaseStartupModule = {
  id: "host-database-startup",
  requires: ["project-storage", "shared", "desktop"],
  provides: ["host-database-startup"],
  publicEntrypoints: [
    "contract.ts",
    "tasksStorageWorker.ts",
    "hostDatabaseStartup.ts",
    "storagePreparationProcesses.ts",
  ],
} as const;
