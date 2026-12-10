/**
 * office-runtime module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml too (the checker verifies the two match).
 */
export const officeRuntimeModule = {
  id: "office-runtime",
  requires: [],
  provides: ["office-runtime"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
