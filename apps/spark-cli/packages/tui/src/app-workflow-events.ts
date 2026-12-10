// Bridge from session events to the workflowRuns mirror (the dwf case of app-events.ts only calls this one function).
//
// Two reasons for a separate module: keep the contracts payload types here so app-workflow-mirror.ts
// keeps the discipline of depending only on @spark/shared (the same posture as the shared reducer never depending back on contracts);
// and it also keeps the switch of app-events.ts within max-lines.
import type { DynamicWorkflowRunProgressPayload } from "@spark/contracts";
import type { WorkflowRunProgressEnvelope } from "@spark/shared/forge-protocol-v4";
import { applyWorkflowProgressToMirror, type TuiWorkflowMirror } from "./app-workflow-mirror.js";

export type WorkflowMirrorSetter = (
  updater: (current: TuiWorkflowMirror) => TuiWorkflowMirror,
) => void;

/**
 * Reduces one `dynamic_workflow_run_progress` event into the mirror.
 *
 * The projection-side counterpart is `onDynamicWorkflowRunProgress` of bootstrap - both sides call the **same** shared reducer,
 * so the TUI and the desktop cannot compute different states from the same event sequence.
 */
export function applyWorkflowProgressEvent(
  payload: unknown,
  setWorkflowMirror?: WorkflowMirrorSetter,
): void {
  if (!setWorkflowMirror) return;
  // First convert the bounded contracts payload, then assign to the structured input of shared: this assignment is the compile-time gate against
  // shape drift between the two sides (same posture as the v4 projection of bootstrap).
  const envelope: WorkflowRunProgressEnvelope = payload as DynamicWorkflowRunProgressPayload;
  // When nothing changes, applyWorkflowProgressToMirror returns the same reference, so React skips the re-render directly:
  // the shared reducer contract of null-equals-no-semantic-change is no-repaint on the UI side.
  setWorkflowMirror((current) => applyWorkflowProgressToMirror(current, envelope));
}
