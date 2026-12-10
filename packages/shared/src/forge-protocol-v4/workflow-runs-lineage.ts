// How to read lineage fields: two narrow readers the reducer uses when carrying
// `resumedFrom` / `supersededBy` and the stop reason from progress payloads. They are a separate file because the reducer itself has already hit
// oxlint's 400-line limit.

import { WORKFLOW_RUN_STOP_REASONS } from "./workflow-observation-display.js";
import type { WorkflowRunState } from "./workflow-runs.js";

/** The run id field on a payload: only a non-empty string counts as present. */
export function readRunIdField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The stop reason on a payload: anything outside the allowlist (a new word an old CLI does not recognize, or a corrupted payload) reads as absent, rather than the whole frame being dropped. */
export function readWorkflowRunStopReason(value: unknown): WorkflowRunState["stopReason"] {
  return typeof value === "string" &&
    (WORKFLOW_RUN_STOP_REASONS as readonly string[]).includes(value)
    ? (value as WorkflowRunState["stopReason"])
    : undefined;
}
