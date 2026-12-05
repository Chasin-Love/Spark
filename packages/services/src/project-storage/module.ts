/**
 * project-storage module manifest (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates they agree).
 */
export const projectStorageModule = {
  id: "project-storage",
  requires: ["shared", "sqlite-migrations", "services", "session", "task-groups"],
  provides: ["project-storage"],
  publicEntrypoints: ["index.ts", "contract.ts", "startup.ts", "startup-entry.ts"],
} as const;
