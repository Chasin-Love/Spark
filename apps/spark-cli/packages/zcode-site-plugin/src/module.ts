/**
 * zcode-site-panel module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml too (the checker verifies the two match).
 */
export const zcodeSitePanelModule = {
  id: "zcode-site-panel",
  requires: ["shared"],
  provides: ["zcode-site-panel"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
