import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { applySubmissionExecutionState, sameModelSelection } from "./turn-model.js";
import { rebuildContextPrefix } from "./context-refresh.js";
import { appendTurnRequestEntries } from "./turn-output-token-continuation.js";
import { applyRuntimeExecutionState } from "../execution-state.js";
import { throwIfTurnAborted } from "../helpers/turn-errors.js";

/**
 * At a legal model-step boundary consume all waiting guides at once in FIFO order, and prepare the next provider request.
 * SendMessage may arrive while the child's model request is in progress; if that step closes out
 * normally as text-only, waiting for a future tool batch would leave the coordinator input forever in a queue no one wakes.
 */
export async function drainInlineGuideForNextRequest(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<boolean> {
  // A stopped round no longer consumes pending input and ends directly; guides are returned to the queue by the cancel path.
  throwIfTurnAborted(state.turnAbortSignal);
  const activeTurn = state.activeTurn;
  if (!activeTurn || !runtime.hasInlineGuidePendingInput(activeTurn)) return false;

  const drained = await runtime.drainPendingInput({
    activeTurn,
    events: state.events,
    traceContext: state.turnTraceContext,
  });
  if (!drained || drained.pendingInputIds.length === 0) return false;

  state.drainedSteerForNextRequest = drained;
  appendTurnRequestEntries(state.turnRequestState, drained.runtimeEntries ?? []);
  // A fixed execution model only forbids switching models, and should not also drop the permission/Plan intent of the Guide.
  if (state.modelSelectionScope === "execution" && drained.intent) {
    await applyRuntimeExecutionState(runtime, drained.intent, {
      source: "command",
      traceContext: state.turnTraceContext,
    });
  }
  const guideModel =
    state.modelSelectionScope === "execution"
      ? undefined
      : await applySubmissionExecutionState(runtime, drained?.intent, state.turnTraceContext);
  if (guideModel) {
    // Config re-resolution is not a model switch; compare the Loop's execution selection, not the Session that may have been updated externally.
    const selectionChanged = !sameModelSelection(state.model, guideModel);
    state.model = guideModel;
    if (selectionChanged) {
      state.turnRequestState.entries = rebuildContextPrefix(runtime, {
        model: guideModel,
        turnRequestEntries: state.turnRequestState.entries,
      });
    }
  }
  state.currentUserMessageId = drained?.latestMessageId ?? state.currentUserMessageId;
  const nextQueryId = drained?.queryIds?.at(-1);
  if (nextQueryId) {
    // A guide continues the current active turn with the user role; later requests are attributed to the query of the last input.
    state.turnTraceContext = { ...state.turnTraceContext, queryId: nextQueryId };
  }
  // An old client's guide merged into the same round cannot borrow the original attachment capability; for a batch of several inputs take the intersection.
  state.pluginDiscoveryUi = state.pluginDiscoveryUi && drained.pluginDiscoveryUi === true;
  if ((drained.toolDisallowlist?.length ?? 0) > 0) {
    // An automation guide does not start a turn again, and the restrictions must be merged into the current loop state.
    state.toolDisallowlist = [
      ...new Set([...(state.toolDisallowlist ?? []), ...(drained.toolDisallowlist ?? [])]),
    ];
  }
  state.repeatedToolCallSignature = undefined;
  state.repeatedToolCallStreakCount = 0;
  return true;
}
