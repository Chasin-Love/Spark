/**
 * The cli-session-execution module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in step (the checker validates the two agree).
 */
export const cliSessionExecutionModule = {
  id: "cli-session-execution",
  requires: ["shared", "spark-cli"],
  provides: ["cli-session-execution"],
  publicEntrypoints: [
    "index.ts",
    "contract.ts",
    "../../../core/src/runtime/permission-full-access.ts",
  ],
} as const;
