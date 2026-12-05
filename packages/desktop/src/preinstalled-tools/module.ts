/**
 * The desktop-preinstalled-tools module manifest (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const desktopPreinstalledToolsModule = {
  id: "desktop-preinstalled-tools",
  requires: ["desktop", "services", "shared", "preinstalled-tools-contract"],
  provides: ["desktop-preinstalled-tools"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
