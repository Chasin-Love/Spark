/**
 * The remote-connection-flow module manifest (an architecture-governance managed module).
 * Layer: app. When modifying requires, update architecture-policy.yaml in sync (the checker verifies that the two agree).
 */
export const remoteConnectionFlowModule = {
  id: "remote-connection-flow",
  requires: ["shared", "ui"],
  provides: ["remote-connection-flow"],
  publicEntrypoints: ["index.ts", "contract.ts", "ui/RemoteConnectionProgress.tsx"],
} as const;
