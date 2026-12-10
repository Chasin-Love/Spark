/**
 * The module manifest of protocol-session-data (an architecture-governance managed module).
 * Layer: domain. When modifying requires, update architecture-policy.yaml in sync (the checker verifies the two agree).
 */
export const protocolSessionDataModule = {
  id: "protocol-session-data",
  requires: [],
  provides: ["protocol-session-data"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
