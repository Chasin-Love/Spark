/**
 * project module manifest (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates the two match).
 */
export const projectModule = {
  id: "project",
  requires: ["project-storage", "services", "shared"],
  provides: ["project"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
