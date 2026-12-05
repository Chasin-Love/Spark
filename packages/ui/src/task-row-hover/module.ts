/**
 * The task-row-hover module manifest (an architecture-governance managed module).
 * Layer: ui. When modifying requires, update architecture-policy.yaml in sync (the checker verifies the two are consistent).
 */
export const taskRowHoverModule = {
  id: "task-row-hover",
  requires: ["managed-worktree-ui", "shared", "ui"],
  provides: ["task-row-hover"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
