/**
 * The module manifest of workspace-plugin-declaration (an architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml at the same time (the checker verifies the two are consistent).
 */
export const workspacePluginDeclarationModule = {
  id: "workspace-plugin-declaration",
  requires: ["plugin-discovery", "spark-cli"],
  provides: ["workspace-plugin-declaration"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
