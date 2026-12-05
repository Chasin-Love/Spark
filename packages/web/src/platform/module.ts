/**
 * web-platform module manifest (architecture-governance managed module).
 * layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const webPlatformModule = {
  id: "web-platform",
  requires: ["shared", "ui", "web"],
  provides: ["web-platform"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
