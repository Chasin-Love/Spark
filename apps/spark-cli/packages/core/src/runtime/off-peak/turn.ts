import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "../methods/turn-loop-state.js";
import { rebuildContextPrefix } from "../methods/context-refresh.js";
import { createTurnModel, sameModelSelection } from "../methods/turn-model.js";
import { getOffPeakModelBinding } from "./model-binding.js";
import { getOffPeakExecution } from "./runtime.js";

/** User acceptance changes attribution only; the main turn applies the new selection at a full request boundary, and child turns do not call this hook.*/
export function refreshOffPeakTurnAfterTakeover(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): boolean {
  if (!state.offPeakExecutionId) return false;
  const execution = getOffPeakExecution(runtime);
  if (!execution?.lifecycle.ownedByUser || execution.executionId !== state.offPeakExecutionId)
    return false;
  const model = createTurnModel(runtime);
  getOffPeakModelBinding(state.subagentModelOverride?.requestDependencies)?.release();
  // Fix reason: the Context Prefix's Harness copy is generated for the request model's mid-conversation system capability;
  // switching only state.model leaves the post-takeover request carrying the idle-time model's copy, inconsistent with the actual reminder channel.
  const selectionChanged = !sameModelSelection(state.model, model);
  state.model = model;
  if (selectionChanged) {
    state.turnRequestState.entries = rebuildContextPrefix(runtime, {
      model,
      turnRequestEntries: state.turnRequestState.entries,
    });
  }
  state.modelSelectionScope = undefined;
  state.subagentModelOverride = undefined;
  state.offPeakTaskId = undefined;
  state.offPeakExecutionId = undefined;
  return true;
}

export function isOffPeakUserTakeover(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "off_peak_user_takeover"
  );
}
