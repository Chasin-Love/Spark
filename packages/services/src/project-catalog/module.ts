/**
 * The project-catalog module manifest (an architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in sync (the checker validates that the two agree).
 */
export const projectCatalogModule = {
  id: "project-catalog",
  requires: ["project", "remote-projects"],
  provides: ["project-catalog"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
