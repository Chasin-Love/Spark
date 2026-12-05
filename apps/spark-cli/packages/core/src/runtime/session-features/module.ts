/**
 * The session-features module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const sessionFeaturesModule = {
  id: "session-features",
  requires: ["spark-cli"],
  provides: ["session-features"],
  publicEntrypoints: ["contract.ts"],
} as const;
