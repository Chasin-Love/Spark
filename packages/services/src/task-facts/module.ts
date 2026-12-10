/**
 * The task-facts module manifest (an architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in sync (the checker validates that the two agree).
 */
export const taskFactsModule = {
  id: "task-facts",
  requires: ["shared"],
  provides: ["task-facts"],
  publicEntrypoints: ["index.ts", "contract.ts", "repairSubagentTaskIndex.ts"],
} as const;
