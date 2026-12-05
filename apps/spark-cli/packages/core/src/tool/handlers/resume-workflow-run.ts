// ============================================================
// ResumeWorkflowRun Tool Handler
// ============================================================
// Resumes a stopped dwf run (the model-side entry; the resumable set = `stopped`, whatever the reason). See the port contract.
// `DynamicWorkflowRunPort.resume`（contracts/src/interfaces/dynamic-workflow-run.port.ts）。
//
// The handler is deliberately **thin**: the gate (resumable-set check), registry replacement, compileOnce/scriptHash re-verification all live
// on the port.resume server side; here only three things: take the port, pass through run_id, project the result into the contract shape.
// The output's backgrounded shape lets the executor take CreateWorkflow's same auto-tracking
// (call-runner -> trackBackgroundTask); snapshot/wait/cancel/notification need zero new code.
//
// resume is pinned by scriptHash
// to the same script approved at submit, the same risk tier as the UI Resume button; a model call executes directly.
// PreToolUse deny and project deny rules can still intercept. No prepareApproval either: there is no synchronous way to validate runId,
// and a bad id still returns run_not_found after approval - a popup would cut nothing.

import {
  RESUME_WORKFLOW_RUN_TOOL_NAME,
  ResumeWorkflowRunInputJsonSchema,
  ResumeWorkflowRunInputSchema,
  ResumeWorkflowRunOutputJsonSchema,
  ResumeWorkflowRunOutputSchema,
  type ModelMessageContent,
  type ResumeWorkflowRunInput,
  type ResumeWorkflowRunOutput,
} from "@spark/contracts";
import type {
  ToolEntry,
  ToolExecutionContext,
  ToolHandler,
  ToolHandlerFailure,
} from "../types.js";
import { workflowRunNotFoundFailure } from "./workflow-run-introspection.js";

const RESUME_WORKFLOW_RUN_TIMEOUT_MS = 15_000;
/** Following CreateWorkflow: the output is a single guidance line; 24k is ample. */
const RESUME_WORKFLOW_RUN_MODEL_BYTES = 24_000;

/**
 * The local failure-code table. The numbers themselves never reach the model (the executor projects errorCode into `code: "N"` strings);
 * the sole authoritative discriminant key is the message prefix - the two number spaces' ownership is stated in the comment:
 *
 *   - `not_found` **reuses the introspection table** (workflow-run-introspection.ts)'s RUN_NOT_FOUND code and its
 *     message (same key, same code), so it is not in this table;
 *   - this table's other four codes and the introspection table's number space are **mutually independent; cross-table comparison is forbidden** - deliberately numbered from 11 to avoid
 *     visual collision with the introspection table (1/2), but the real anti-confusion device is "numbers are only log positions; the discriminant key is the message prefix".
 *     Comment ownership was chosen over merging into a shared table: making the introspection module the master table of dwf failure codes would saddle a
 *     read-only introspection toolset with the execution surface's failure semantics.
 */
const RESUME_WORKFLOW_RUN_ERROR_CODE = {
  RESUME_UNAVAILABLE: 11,
  NOT_RESUMABLE: 12,
  ALREADY_RUNNING: 13,
  SCRIPT_MISSING: 14,
  SCRIPT_MISMATCH: 15,
  SUPERSEDED: 16,
  COMPILE_FAILED: 17,
} as const;

const RESUME_WORKFLOW_RUN_DESCRIPTION = [
  "Resumes a dynamic-workflow run whose status is `stopped` — the user cancelled it, you stopped it with TaskStop, a provider-side error stopped it (expired sign-in, model not in the plan, quota cap), or the process that owned it exited (`interrupted`). The run continues under the same run ID: finished steps are replayed from the journal without spending tokens, unfinished steps are dispatched again. The one stopped run that is NOT resumable is a `superseded` one: an AmendWorkflow replaced it, and its successor is the live run.",
  "",
  "- Takes run_id — from CreateWorkflow's or AmendWorkflow's result, from a completion notification, or from GetWorkflowRun / ListWorkflowRuns.",
  "- The resumed run is backgrounded: you will be notified with the final output when it completes. Do not wait for it or poll it with TaskOutput; continue with other work unless the user asked you to wait.",
  "- An `errored` run (the script itself failed) is NOT resumable — replaying it would fail the same way. Fix the script and submit it with AmendWorkflow instead. A completed run is not resumable either; a `superseded` run is refused with the successor's ID.",
  "- Stop reason `user` means the user stopped it on purpose: resume it only when the user asks you to; never resume a run the user just cancelled on your own initiative. Reason `model` is your own TaskStop. Reason `provider` means a provider-side error stopped it: resolve the cause with the user first (the stop notification names it), then resume. The exception is a usage cap with a known reset time: the host resumes that run by itself after the reset, so do not resume it before then. Reason `interrupted` (the process died) is different: continuing it is usually what the user wants.",
].join("\n");

/**
 * "This session has no resume capability." Port absence (journal unavailable -> the run service is never constructed) and method
 * absence (a stub without resume) return the same failure: to the model it is the same thing (following listRuns/getRunDetail's
 * typeof probe precedent). Never silently degrade - the model would then wait for a notification that never comes.
 */
function workflowResumeUnavailableFailure(): ToolHandlerFailure {
  return {
    result: false,
    errorCode: RESUME_WORKFLOW_RUN_ERROR_CODE.RESUME_UNAVAILABLE,
    message:
      "workflow_resume_unavailable: this session cannot resume workflow runs — workflow execution is not available here. This is a capability gap, not a status problem.",
  };
}

/** The port's reasons -> structured failures each with actionable copy (the discriminant key is the message prefix). */
function resumeFailureFor(reason: string, runId: string, detail?: string): ToolHandlerFailure {
  switch (reason) {
    // A saved script may no longer fit the current facade; on compile failure the script must be revised first, not replayed as-is.
    case "compile_failed":
      return {
        result: false,
        errorCode: RESUME_WORKFLOW_RUN_ERROR_CODE.COMPILE_FAILED,
        message: `workflow_run_compile_failed: the stored script of run ${runId} no longer compiles against the current workflow facade, so it cannot be replayed as-is. Rewrite it for the current facade and submit it with AmendWorkflow, which keeps the finished work of this run.${detail === undefined ? "" : `\n${detail}`}`,
      };
    case "not_resumable":
      return {
        result: false,
        errorCode: RESUME_WORKFLOW_RUN_ERROR_CODE.NOT_RESUMABLE,
        message:
          "workflow_run_not_resumable: this run is not in the resumable set — only a `stopped` run can be resumed (any stop reason except `superseded`). An `errored` run needs a corrected script submitted with AmendWorkflow; a completed run has nothing to resume. Check the status with GetWorkflowRun.",
      };
    case "superseded":
      return {
        result: false,
        errorCode: RESUME_WORKFLOW_RUN_ERROR_CODE.SUPERSEDED,
        message: `workflow_run_superseded: run ${runId} was stopped by an AmendWorkflow and superseded; its unfinished work belongs to the successor run (see GetWorkflowRun's <superseded_by>). Read or amend the successor instead of resuming this run.`,
      };
    // already_running's gate scope is the in-flight registry within **this run service instance** (per-app/per-session):
    // a cross-session concurrent resume of the same journal run is not blocked - the standing open semantics; the copy here describes only this instance's semantics and promises nothing cross-instance.
    case "already_running":
      return {
        result: false,
        errorCode: RESUME_WORKFLOW_RUN_ERROR_CODE.ALREADY_RUNNING,
        message:
          "workflow_run_already_running: this run is already in flight in this session's workflow runtime. Wait for its completion notification instead of resuming it again.",
      };
    case "script_missing":
      return {
        result: false,
        errorCode: RESUME_WORKFLOW_RUN_ERROR_CODE.SCRIPT_MISSING,
        message:
          "workflow_run_script_missing: this run's journal record has no stored script text (it predates script persistence), so there is nothing to re-run. Start a fresh run with CreateWorkflow instead.",
      };
    case "script_mismatch":
      return {
        result: false,
        errorCode: RESUME_WORKFLOW_RUN_ERROR_CODE.SCRIPT_MISMATCH,
        message: `workflow_run_script_mismatch: the stored script hash for run ${runId} no longer matches the stored script text — the journal record was modified by an outside force. Start a fresh run with CreateWorkflow instead.`,
      };
    default:
      // A reason outside the port contract: still a structured failure (no throw - that is the wiring-fault channel), with a
      // reserved prefix as the discriminant key, the copy carrying the original word for log diagnosis.
      return {
        result: false,
        errorCode: RESUME_WORKFLOW_RUN_ERROR_CODE.NOT_RESUMABLE,
        message: `workflow_run_not_resumable: the workflow runtime refused to resume run ${runId} (reason: ${reason}).`,
      };
  }
}

const resumeWorkflowRunHandler: ToolHandler = async (input, context: ToolExecutionContext) => {
  const parsed = ResumeWorkflowRunInputSchema.parse(input) as ResumeWorkflowRunInput;

  const port = context.dynamicWorkflowRunPort;
  if (port === undefined || typeof port.resume !== "function") {
    return workflowResumeUnavailableFailure();
  }

  const result = await port.resume(parsed.run_id);
  if (!result.ok) {
    // not_found reuses the introspection tool's run_not_found key (same key, same code, same message).
    return result.reason === "not_found"
      ? workflowRunNotFoundFailure(parsed.run_id)
      : resumeFailureFor(result.reason, parsed.run_id, result.message);
  }

  return {
    ok: true,
    runId: result.runId,
    // The copy follows CreateWorkflow's backgrounded guidance (create-workflow.ts): give the id, say it is still
    // running, make clear the result comes back as a notification, and explicitly discourage default polling (measured: without that line the model immediately uses
    // TaskOutput to turn the async run into a synchronous wait).
    response: `The workflow run ${result.runId} has been resumed and is running in the background. It is still running — you will be notified with the final output when it completes. Do not wait for it or poll it with TaskOutput; continue with other work unless the user asked you to wait.`,
    status: "backgrounded",
    // backgroundTaskId ≡ runId (the same identity as CreateWorkflow's backgrounded output):
    // cancel, TaskOutput query and terminal notification all share this one key.
    backgroundTaskId: result.runId,
  } satisfies ResumeWorkflowRunOutput;
};

function formatResumeWorkflowRunModelContent(output: unknown): ModelMessageContent {
  const parsed = ResumeWorkflowRunOutputSchema.safeParse(output);
  if (!parsed.success) return "ResumeWorkflowRun returned an invalid result.";
  return parsed.data.response;
}

export const resumeWorkflowRunToolEntry: ToolEntry = {
  capability: "Resume a stopped dynamic-workflow run under the same run ID",
  metadata: {
    shouldDefer: true,
    name: RESUME_WORKFLOW_RUN_TOOL_NAME,
    description: RESUME_WORKFLOW_RUN_DESCRIPTION,
    // Resuming = restarting the executor subprocess and actor sessions (finished nodes replay, unfinished re-dispatch), the
    // same tier as CreateWorkflow; a read-only claim does not hold.
    readOnly: false,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: RESUME_WORKFLOW_RUN_TIMEOUT_MS,
    maxOutputBytes: RESUME_WORKFLOW_RUN_MODEL_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    // Confirmation-free: pinned to the already-approved same script, no popup.
    needsApproval: false,
  },
  handler: resumeWorkflowRunHandler,
  inputSchema: ResumeWorkflowRunInputJsonSchema,
  outputSchema: ResumeWorkflowRunOutputJsonSchema,
  runtimeInputSchema: ResumeWorkflowRunInputSchema,
  runtimeOutputSchema: ResumeWorkflowRunOutputSchema,
  formatModelContent: formatResumeWorkflowRunModelContent,
  permission: {
    permission: "resumeWorkflowRun",
    reason: "resumeWorkflowRun.runConfirmation: resuming continues executing a stopped workflow run",
    riskLevel: "low",
    sideEffectScope: "none",
    // resume is pinned by
    // scriptHash to the same script approved at submit; finished nodes are pure replay, the same
    // risk tier as the UI button - a model call executes directly. The interception surface remains: PreToolUse deny (call-runner, before execution) and
    // project deny rules (denyPriority:"beforeAsk") apply as usual.
    needsApproval: false,
    // run_id enters the pattern-match surface (following TaskOutput's task_id), so project rules can bind to a specific run.
    patternSources: ["toolName", "input"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: RESUME_WORKFLOW_RUN_MODEL_BYTES,
    maxModelBytes: RESUME_WORKFLOW_RUN_MODEL_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: RESUME_WORKFLOW_RUN_MODEL_BYTES,
      direction: "head",
    },
  },
  timeout: {
    kind: "timed",
    defaultMs: RESUME_WORKFLOW_RUN_TIMEOUT_MS,
    maxMs: RESUME_WORKFLOW_RUN_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: false,
    cleanup: "none",
    userVisibleMessage: "ResumeWorkflowRun resumes the run synchronously and cannot be cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
