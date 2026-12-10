/**
 * The session-lifecycle module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in step (the checker validates the two agree).
 */
export const sessionLifecycleModule = {
  id: "session-lifecycle",
  requires: ["shared"],
  provides: ["session-lifecycle"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
