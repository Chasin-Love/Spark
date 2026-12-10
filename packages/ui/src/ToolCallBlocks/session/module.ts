/**
 * The session-tool-presentation module manifest (an architecture-governance managed module).
 * Layer: ui. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const sessionToolPresentationModule = {
  id: "session-tool-presentation",
  requires: ["ui"],
  provides: ["session-tool-presentation"],
  publicEntrypoints: ["contract.ts"],
} as const;
