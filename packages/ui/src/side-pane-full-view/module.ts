/**
 * The side-pane-full-view module manifest (an architecture-governance managed module).
 * Layer: ui. When modifying requires, update architecture-policy.yaml in sync (the checker verifies the two are consistent).
 */
export const sidePaneFullViewModule = {
  id: "side-pane-full-view",
  requires: ["shared", "ui"],
  provides: ["side-pane-full-view"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
