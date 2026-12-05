/**
 * The remote-resident-rows-range module manifest (an architecture-governance managed module).
 * Scope: Host-side capability confirmation of the executing side for the rowsRange read-only hot session (residency="resident-only").
 * Layer: app. When changing requires, update architecture-policy.yaml in sync (the checker validates that the two agree).
 */
export const remoteResidentRowsRangeModule = {
  id: "remote-resident-rows-range",
  requires: ["shared", "services"],
  provides: ["remote-resident-rows-range"],
  publicEntrypoints: ["contract.ts"],
} as const;
