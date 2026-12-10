import { CREATE_WORKFLOW_TOOL_NAME, type TraceContext } from "@spark/contracts";
import type { ExecutableToolCall } from "../../tool/types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { activateDynamicWorkflowTools } from "./dynamic-workflow-activation.js";

/**
 * Bring a **resumed** dwf run back under background tracking.
 *
 * On the submit path, tracking is done automatically by the tool executor when CreateWorkflow returns backgrounded; resume
 * is a v4 command with no in-flight tool call, so four things would go undone: runtime-task registry registration (the **session
 * reclamation guardrail** - miss it and a session running a run is reclaimed as idle and completion notifications have nowhere to go), BackgroundTaskStarted
 * (the backgroundWorks panel + the cancellable flag), the polling/terminal-state waiter, and the settlement notification. This method synthesizes a
 * tool descriptor and takes the executor's same trackBackgroundTask, getting all four back at once.
 *
 * Descriptor field choices:
 *   - `id` uses the **original toolCallId** (restored from dwf_run.tool_call_id) - it is the
 *     tool-card -> details-page join key and the registry's parentToolCallId; for old runs where it is absent, a resume-prefixed id is synthesized (observable,
 *     impersonating no real tool row).
 *   - `name` is always CreateWorkflow: per-tool lifecycle dispatch (snapshot/wait/cancel/notification format) is all looked up by it.
 *   - `input.name` feeds the display-name fallback chain (workflowTaskSubject) - the resume command can carry it, and when absent the
 *     tracker falls back to taskId, which the UI treats via fallbackName (same semantics as the submit path).
 *
 * turnId is deliberately absent: resume is initiated by a UI command and belongs to no model turn (same argument as the run progress events'
 * rootTraceContext; see dynamic-workflow-run-progress.ts).
 */
export async function trackResumedDynamicWorkflowRun(
  this: AgentRuntimeInternal,
  input: { runId: string; toolCallId?: string; name?: string; traceContext?: TraceContext },
): Promise<void> {
  const traceContext = input.traceContext ?? this.rootTraceContext;
  const toolCall: ExecutableToolCall = {
    id: input.toolCallId ?? `resume-${input.runId}`,
    name: CREATE_WORKFLOW_TOOL_NAME,
    input: input.name === undefined ? {} : { name: input.name },
  };
  await this.executor.trackExternalBackgroundTask(
    toolCall,
    { backgroundTaskId: input.runId, status: "backgrounded" },
    traceContext,
    undefined,
  );
  // A successful GUI Resume activates the tool surface immediately (launch.md 'On demand: activation'): the run's terminal-state notification makes the model
  // call GetWorkflowRun, and without that tool it is stuck.
  await activateDynamicWorkflowTools.call(this, { source: "run_control", traceContext });
}
