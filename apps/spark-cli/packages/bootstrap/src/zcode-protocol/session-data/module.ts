/**
 * The cli-session-data module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in step (the checker validates the two agree).
 */
export const cliSessionDataModule = {
  id: "cli-session-data",
  requires: ["shared", "spark-cli"],
  provides: ["cli-session-data"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
