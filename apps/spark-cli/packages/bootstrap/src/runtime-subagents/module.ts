/**
 * The cli-subagent-config module manifest (architecture-governance managed module).
 * Layer: domain. When changing requires, update architecture-policy.yaml in sync (the checker validates the two agree).
 */
export const cliSubagentConfigModule = {
  id: "cli-subagent-config",
  requires: ["shared"],
  provides: ["cli-subagent-config"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
