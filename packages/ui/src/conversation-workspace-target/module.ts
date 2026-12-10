/**
 * The conversation-workspace-target module manifest (an architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in step (the checker validates that the two agree).
 */
export const conversationWorkspaceTargetModule = {
  id: "conversation-workspace-target",
  requires: ["shared", "ui"],
  provides: ["conversation-workspace-target"],
  publicEntrypoints: [
    "index.ts",
    "contract.ts",
    "purpose.ts",
    "sourceIdentity.ts",
    "workbenchTarget.ts",
    "usePluginCreator.ts",
    "PluginAddMenu.tsx",
  ],
} as const;
