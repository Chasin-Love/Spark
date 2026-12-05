/**
 * The composer-edit-mode module manifest (an architecture-governance managed module).
 * Layer: ui. When changing requires, update architecture-policy.yaml in step (the checker validates that the two agree).
 */
export const composerEditModeModule = {
  id: "composer-edit-mode",
  requires: ["shared", "ui"],
  provides: ["composer-edit-mode"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
