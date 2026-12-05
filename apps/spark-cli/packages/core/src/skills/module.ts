/**
 * Module manifest of skill-live-catalog (an architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml at the same time (the checker verifies the two agree).
 */
export const skillLiveCatalogModule = {
  id: "skill-live-catalog",
  requires: ["spark-cli", "shared", "live-config-watch"],
  provides: ["skill-live-catalog"],
  publicEntrypoints: ["listing.ts", "listing-metadata.ts", "contract.ts"],
} as const;
