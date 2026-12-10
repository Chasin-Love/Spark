/**
 * tool-result-settlement module manifest (architecture-governance managed module).
 * Layer: app. When requires changes, update architecture-policy.yaml in sync (the checker validates the two agree).
 */
export const toolResultSettlementModule = {
  id: "tool-result-settlement",
  requires: ["spark-cli", "session-features"],
  provides: ["tool-result-settlement"],
  publicEntrypoints: ["../methods/tool-result-settlement.ts", "contract.ts"],
} as const;
