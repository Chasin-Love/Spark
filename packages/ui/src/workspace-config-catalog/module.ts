/**
 * The workspace-config-catalog module manifest (an architecture-governance managed module).
 * Layer: ui. When changing requires, update architecture-policy.yaml in sync (the checker verifies the two are consistent).
 */
export const workspaceConfigCatalogModule = {
  id: "workspace-config-catalog",
  requires: ["services", "shared", "ui"],
  provides: ["workspace-config-catalog"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
