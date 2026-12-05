/**
 * The settings-search module manifest (architecture-governance managed module).
 * Layer: ui. When changing requires, update architecture-policy.yaml in sync (the checker validates that the two agree).
 */
export const settingsSearchModule = {
  id: "settings-search",
  requires: ["ui"],
  provides: ["settings-search"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
