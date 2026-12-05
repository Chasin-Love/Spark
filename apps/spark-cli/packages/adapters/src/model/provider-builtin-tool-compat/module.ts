/**
 * The provider-builtin-tool-compat module manifest (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const providerBuiltinToolCompatModule = {
  id: "provider-builtin-tool-compat",
  requires: [],
  provides: ["provider-builtin-tool-compat"],
  publicEntrypoints: ["contract.ts"],
} as const;
