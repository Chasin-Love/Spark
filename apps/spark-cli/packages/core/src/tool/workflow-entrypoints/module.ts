/**
 * The workflow-tool-entrypoints module manifest (an architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in step (the checker validates the two agree).
 */
export const workflowToolEntrypointsModule = {
  id: "workflow-tool-entrypoints",
  requires: ["spark-cli"],
  provides: ["workflow-tool-entrypoints"],
  publicEntrypoints: [
    "../handlers/amend-workflow.ts",
    "../handlers/list-models.ts",
    "../handlers/fill-workflow-hole.ts",
    "contract.ts",
  ],
} as const;
