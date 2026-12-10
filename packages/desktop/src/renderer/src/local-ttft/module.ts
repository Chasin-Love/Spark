/**
 * The local-ttft-desktop module manifest (architecture-governance managed module).
 * Layer: ui. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const localTtftDesktopModule = {
  id: "local-ttft-desktop",
  requires: ["shared", "ui"],
  provides: ["local-ttft-desktop"],
  publicEntrypoints: ["contract.ts"],
} as const;
