/**
 * The composer-toolbar-layout module manifest (an architecture-governance managed module).
 * Layer: ui. When changing requires, update architecture-policy.yaml in step (the checker validates that the two agree).
 */
export const composerToolbarLayoutModule = {
  id: "composer-toolbar-layout",
  requires: [],
  provides: ["composer-toolbar-layout"],
  publicEntrypoints: ["../prompt-editor/useComposerToolbarFit.ts", "contract.ts"],
} as const;
