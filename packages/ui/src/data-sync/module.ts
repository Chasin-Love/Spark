/**
 * The data-sync module manifest (an architecture-governance managed module).
 * Layers: contract < domain (comparison pure functions) < app (category adapters, dialog state) < ui (settings page and dialog, index).
 * When changing requires, update architecture-policy.yaml in step (the checker validates that the two agree).
 */
export const dataSyncModule = {
  id: "data-sync",
  requires: ["services", "shared", "ui", "conversation-workspace-target"],
  provides: ["data-sync"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
