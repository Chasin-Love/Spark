/**
 * The workspace-plugin-preview module manifest (an architecture-governance managed module).
 * Layer: ui. When changing requires, update architecture-policy.yaml in sync (the checker verifies the two are consistent).
 */
export const workspacePluginPreviewModule = {
  id: "workspace-plugin-preview",
  requires: ["shared", "ui"],
  provides: ["workspace-plugin-preview"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
