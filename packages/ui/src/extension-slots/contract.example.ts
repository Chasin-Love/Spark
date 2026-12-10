import type { ComposerStatusSlotProps } from "@/extension-slots/contract.js";

// The composer toolbar mounts composer.status to the left of the usage ring: pass the current workspace and session (a draft uses its warm-up session).
export const composerStatusSlotExample: ComposerStatusSlotProps = {
  workspacePath: "/Users/dev/project",
  workspaceIdentity: null,
  sessionId: "sess_00000000-0000-4000-8000-000000000000",
};
