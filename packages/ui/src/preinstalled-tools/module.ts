/**
 * The ui-preinstalled-tools module manifest (an architecture-governance managed module).
 * Layer: ui. When modifying requires, update architecture-policy.yaml in sync (the checker verifies that the two agree).
 */
export const uiPreinstalledToolsModule = {
  id: "ui-preinstalled-tools",
  requires: ["ui", "shared", "preinstalled-tools-contract"],
  provides: ["ui-preinstalled-tools"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
