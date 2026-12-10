/**
 * web-auth module manifest (architecture-governance managed module).
 * layer: app. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const webAuthModule = {
  id: "web-auth",
  requires: ["mobile-ui", "shared", "ui"],
  provides: ["web-auth"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
