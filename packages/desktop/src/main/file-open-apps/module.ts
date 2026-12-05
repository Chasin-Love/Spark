/**
 * The file-open-apps module manifest (an architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates they agree).
 */
export const fileOpenAppsModule = {
  id: "file-open-apps",
  requires: ["shared"],
  provides: ["file-open-apps"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
