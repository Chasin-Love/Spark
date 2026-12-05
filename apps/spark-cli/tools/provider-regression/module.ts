/**
 * provider-regression module manifest (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml too (the checker verifies the two match).
 */
export const providerRegressionModule = {
  id: "provider-regression",
  requires: ["spark-cli", "provider", "provider-node", "shared"],
  provides: ["provider-regression"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
