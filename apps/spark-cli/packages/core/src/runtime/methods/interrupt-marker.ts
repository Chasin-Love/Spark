import { CoreErrorType, type TraceContext } from "@spark/contracts";
import { traceContextToLogContext, type ToolExecutionResult } from "../deps.js";
import { INTERRUPT_MARKER_SOURCE, type RuntimeMessageEntry } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { buildProjectionAnchor } from "./projection-anchor.js";
import { persistRuntimeReminderMessage } from "./runtime-reminder-persistence.js";
import { commitTurnRequestEntries } from "./turn-output-token-continuation.js";

/** The marker the model sees in the next request after the user stops this round: the model request phase and the tool execution phase have different text. */
const INTERRUPT_MARKER = "[Request interrupted by user]";
const TOOL_USE_INTERRUPT_MARKER = "[Request interrupted by user for tool use]";

/** When the user stops, cancelled tools (not started, running, waiting for permission) uniformly give the model this text. */
export const USER_STOPPED_TOOL_RESULT_CONTENT =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";

/**
 * A tool batch stopped by the user: cancelled tool results use the fixed text above instead.
 * Only the modelContent given to the model is replaced (cold resume replays the same text from part metadata); error.message is unchanged,
 * and tool cards still show each tool's own cancel reason. Results completed before the stop stay as they are.
 * send-now preemption does not replace it: it is to deliver the next input, keeping each tool's own cancel text.
 */
export function withUserStoppedToolResultContent(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  results: ToolExecutionResult[],
): ToolExecutionResult[] {
  if (!state.turnAbortSignal.aborted) return results;
  if (runtime.activeForegroundExecution?.preserveQueueAutoDrainOnCancel === true) return results;
  return results.map((result) =>
    result.error?.type === CoreErrorType.ToolCancelled
      ? { ...result, modelContent: USER_STOPPED_TOOL_RESULT_CONTENT }
      : result,
  );
}

/**
 * A stopped round appends an ordinary user text marker after the committed assistant / tool result.
 * It is written into history only after persistence succeeds; cold resume restores the same entry by runtimeMessage.source.
 * The same kind of hidden reminder record as dynamic announcements, and no top-level source is written: old-version Apps validate that field against a closed list.
 */
export async function appendInterruptMarker(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  traceContext: TraceContext,
): Promise<void> {
  const text = state.interruptedDuringToolBatch ? TOOL_USE_INTERRUPT_MARKER : INTERRUPT_MARKER;
  let entry: RuntimeMessageEntry = {
    message: { role: "user", content: text },
    metadata: { source: INTERRUPT_MARKER_SOURCE },
  };
  try {
    // Like other hidden reminders it does not move the conversation pointer.
    entry = await persistRuntimeReminderMessage.call(runtime, entry, traceContext, {
      anchor: buildProjectionAnchor(traceContext, "synthetic"),
    });
  } catch (error) {
    // A cancel error must still be thrown upward; a marker write failure only lacks this one piece of context, and must not replace the cancel result.
    runtime.logger?.warn("Failed to persist interrupt marker", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "turn.interrupt_marker.persist_failed",
      module: "core.runtime",
    });
    return;
  }
  commitTurnRequestEntries(runtime, state.turnRequestState, [entry]);
}
