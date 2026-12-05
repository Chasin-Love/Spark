/**
 * ui-file-menu module manifest (architecture-governance managed module).
 * Layer: ui. When changing requires, also update architecture-policy.yaml (the checker verifies that the two agree).
 */
export const uiFileMenuModule = {
  id: "ui-file-menu",
  requires: ["shared", "ui"],
  provides: ["ui-file-menu"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
