/**
 * The local-ttft-renderer module manifest (an architecture-governance managed module).
 * Layer: ui. When changing requires, update architecture-policy.yaml in sync (the checker verifies the two are consistent).
 */
export const localTtftRendererModule = {
  id: "local-ttft-renderer",
  requires: ["shared", "ui"],
  provides: ["local-ttft-renderer"],
  publicEntrypoints: ["contract.ts"],
} as const;
