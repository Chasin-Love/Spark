/**
 * forge-site-panel module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml too (the checker verifies the two match).
 */
export const forgeSitePanelModule = {
  id: "forge-site-panel",
  requires: ["shared"],
  provides: ["forge-site-panel"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
