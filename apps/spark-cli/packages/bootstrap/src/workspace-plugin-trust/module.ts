/**
 * The workspace-plugin-trust module manifest (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in step (the checker validates the two agree).
 */
export const workspacePluginTrustModule = {
  id: "workspace-plugin-trust",
  requires: ["shared", "spark-cli"],
  provides: ["workspace-plugin-trust"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
