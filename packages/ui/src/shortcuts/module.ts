/**
 * The shortcuts module manifest (an architecture-governance managed module).
 * Layer: ui. When modifying requires, update architecture-policy.yaml in sync (the checker verifies the two are consistent).
 * The public entries keep the files that were already directly referenced everywhere before registration, and registration does not change callers.
 */
export const shortcutsModule = {
  id: "shortcuts",
  requires: ["shared", "ui"],
  provides: ["shortcuts"],
  publicEntrypoints: [
    "contract.ts",
    "bindings.ts",
    "conflicts.ts",
    "label.ts",
    "useShortcutBindings.ts",
    "composerShortcuts.ts",
  ],
} as const;
