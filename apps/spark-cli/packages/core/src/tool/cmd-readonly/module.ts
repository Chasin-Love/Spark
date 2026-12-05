/**
 * The bash-cmd-readonly-policy module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const bashCmdReadonlyPolicyModule = {
  id: "bash-cmd-readonly-policy",
  requires: ["spark-cli"],
  provides: ["bash-cmd-readonly-policy"],
  publicEntrypoints: ["../handlers/bash-cmd-readonly-policy.ts", "contract.ts"],
} as const;
