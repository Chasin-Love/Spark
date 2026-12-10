/**
 * Module manifest of browser-local-preview (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const browserLocalPreviewModule = {
  id: "browser-local-preview",
  requires: ["shared"],
  provides: ["browser-local-preview"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
