/**
 * The provider-tool-rounds module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const providerToolRoundsModule = {
  id: "provider-tool-rounds",
  requires: ["spark-cli"],
  provides: ["provider-tool-rounds"],
  publicEntrypoints: ["contract.ts"],
} as const;
