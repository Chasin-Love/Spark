/**
 * The module manifest of local-ttft-contract (an architecture-governance managed module).
 * Layer: contract. When modifying requires, update architecture-policy.yaml in sync (the checker verifies that the two agree).
 */
export const localTtftContractModule = {
  id: "local-ttft-contract",
  requires: [],
  provides: ["local-ttft-contract"],
  publicEntrypoints: ["contract.ts"],
} as const;
