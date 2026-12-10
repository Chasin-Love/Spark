/**
 * The local-ttft-cli module manifest (an architecture-governance managed module).
 * Layer: adapters. When modifying requires, update architecture-policy.yaml in sync (the checker validates both agree).
 */
export const localTtftCliModule = {
  id: "local-ttft-cli",
  requires: ["shared", "spark-cli"],
  provides: ["local-ttft-cli"],
  publicEntrypoints: ["contract.ts"],
} as const;
