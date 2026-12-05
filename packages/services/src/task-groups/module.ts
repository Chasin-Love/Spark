/**
 * task-groups module manifest (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates they agree).
 */
export const taskGroupsModule = {
  id: "task-groups",
  requires: ["services", "session", "shared"],
  provides: ["task-groups"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
