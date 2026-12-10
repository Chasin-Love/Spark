/**
 * web-share-manage module manifest (architecture-governance managed module).
 * layer: ui. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const webShareManageModule = {
  id: "web-share-manage",
  requires: ["shared", "ui", "web", "web-auth"],
  provides: ["web-share-manage"],
  publicEntrypoints: ["index.ts", "contract.ts", "mockConversationShareManageClient.ts"],
} as const;
