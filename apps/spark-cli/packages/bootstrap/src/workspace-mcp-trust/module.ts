/**
 * The workspace-mcp-trust module manifest (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in step (the checker validates the two agree).
 */
export const workspaceMcpTrustModule = {
  id: "workspace-mcp-trust",
  requires: ["spark-cli", "shared"],
  provides: ["workspace-mcp-trust"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
