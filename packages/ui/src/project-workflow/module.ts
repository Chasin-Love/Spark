/**
 * The project-workflow module manifest (an architecture-governance managed module).
 * Layer: app. When modifying requires, update architecture-policy.yaml in sync (the checker verifies that the two agree).
 */
export const projectWorkflowModule = {
  id: "project-workflow",
  requires: ["shared", "ui", "project-sidebar"],
  provides: ["project-workflow"],
  publicEntrypoints: [
    "contract.ts",
    "useWorkflowRunSave.ts",
    "WorkflowRunSaveControls.tsx",
    "WorkflowRunPaneSaveSlots.tsx",
  ],
} as const;
