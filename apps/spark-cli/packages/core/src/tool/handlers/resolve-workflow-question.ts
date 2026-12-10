// ============================================================
// ResolveWorkflowQuestion Tool Handler
// ============================================================
// The main agent uses it to answer a blocking question an actor escalated from a **running** workflow. See port `DynamicWorkflowRunPort.resolveQuestion`.
//
// The handler is deliberately **thin**: qid lookup, driver settlement and the dual-track event all live on the port server side; here only three things:
// take the port (typeof probe, following resume/listRuns precedent), pass through qid and answer, project the result into the contract shape.
//
// The refusal copy passes through **verbatim** from the server-side message: that text is written by the layer that owns the registry (stating the situation and the next step);
// keeping the discriminant key and the copy in separate places means the two would eventually disagree, and the reader here is the model - what it reads is its next step.
// So this file's three refusal branches only pick one stable errorCode each, and rewrite not a word.

import {
  RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
  ResolveWorkflowQuestionInputJsonSchema,
  ResolveWorkflowQuestionInputSchema,
  ResolveWorkflowQuestionOutputJsonSchema,
  ResolveWorkflowQuestionOutputSchema,
  type ModelMessageContent,
  type ResolveWorkflowQuestionInput,
  type ResolveWorkflowQuestionOutput,
} from "@spark/contracts";
import type {
  ToolEntry,
  ToolExecutionContext,
  ToolHandler,
  ToolHandlerFailure,
} from "../types.js";

const RESOLVE_WORKFLOW_QUESTION_TIMEOUT_MS = 15_000;
/** The output is a single confirmation line; 24k is ample (following ResumeWorkflowRun). */
const RESOLVE_WORKFLOW_QUESTION_MODEL_BYTES = 24_000;

/**
 * The local failure-code table. The numbers are only log positions (the executor projects them into `code: "N"` strings); what the model truly reads is the
 * message, and the three refusal branches' messages are written server-side. Deliberately numbered from 21, visually apart from the introspection table (1/2) and the
 * ResumeWorkflowRun table (11-15) - the three tables' number spaces are mutually independent; cross-table comparison is forbidden.
 */
const RESOLVE_WORKFLOW_QUESTION_ERROR_CODE = {
  ANSWERING_UNAVAILABLE: 21,
  UNKNOWN_QUESTION: 22,
  ALREADY_RESOLVED: 23,
  RUN_NOT_IN_FLIGHT: 24,
} as const;

const RESOLVE_WORKFLOW_QUESTION_DESCRIPTION = [
  "Answers a blocking question that a subagent escalated from inside a RUNNING dynamic-workflow run.",
  "",
  "- Takes question_id — the ID from the escalation notification (it looks like `dwfq-...`). If that notification was lost, GetWorkflowRun lists the questions a run still owes an answer to.",
  "- The run keeps running the whole time: only the subagent that asked is parked on its call, while every other subagent and the script's control flow keep going. Your answer becomes that call's result verbatim and the subagent continues from there.",
  "- Answer directly and actionably. If you are not sure, look at the run first with GetWorkflowRun, or ask the user with AskUserQuestion, then come back and answer — nothing answers on your behalf, and the subagent waits indefinitely.",
  "- If the question reveals the SCRIPT is structurally broken (a broken gate, wrong control flow), a sentence cannot fix that: cancel the run and continue with a revised script via CreateWorkflow's `resume_from`.",
].join("\n");

/**
 * "This session has no answering capability." Port absence (journal unavailable -> the run service is never constructed) and method absence
 * (a stub without resolveQuestion) return the same failure: to the model it is the same thing (following resume's typeof probe
 * precedent). Never silently succeed - that would leave an actor waiting forever while the model believes it already answered.
 */
function resolveQuestionUnavailableFailure(): ToolHandlerFailure {
  return {
    result: false,
    errorCode: RESOLVE_WORKFLOW_QUESTION_ERROR_CODE.ANSWERING_UNAVAILABLE,
    message:
      "workflow_question_answering_unavailable: this session cannot answer workflow escalations — workflow execution is not available here. This is a capability gap, not a bad question ID.",
  };
}

/** The port's three reasons -> their own stable error codes; the message comes verbatim from the server side. */
function resolveQuestionFailureFor(reason: string, message: string): ToolHandlerFailure {
  switch (reason) {
    case "unknown_question":
      return {
        result: false,
        errorCode: RESOLVE_WORKFLOW_QUESTION_ERROR_CODE.UNKNOWN_QUESTION,
        message,
      };
    case "already_resolved":
      return {
        result: false,
        errorCode: RESOLVE_WORKFLOW_QUESTION_ERROR_CODE.ALREADY_RESOLVED,
        message,
      };
    case "run_not_in_flight":
      return {
        result: false,
        errorCode: RESOLVE_WORKFLOW_QUESTION_ERROR_CODE.RUN_NOT_IN_FLIGHT,
        message,
      };
    default:
      // A reason outside the port contract: still a structured failure (throw is the wiring-fault channel), the copy carries the original word for diagnosis.
      return {
        result: false,
        errorCode: RESOLVE_WORKFLOW_QUESTION_ERROR_CODE.UNKNOWN_QUESTION,
        message: `${message} (reason: ${reason})`,
      };
  }
}

const resolveWorkflowQuestionHandler: ToolHandler = async (
  input,
  context: ToolExecutionContext,
) => {
  const parsed = ResolveWorkflowQuestionInputSchema.parse(
    input,
  ) as ResolveWorkflowQuestionInput;

  const port = context.dynamicWorkflowRunPort;
  if (port === undefined || typeof port.resolveQuestion !== "function") {
    return resolveQuestionUnavailableFailure();
  }

  const result = await port.resolveQuestion(parsed.question_id, parsed.answer);
  if (!result.ok) {
    return resolveQuestionFailureFor(result.reason, result.message);
  }

  return {
    ok: true,
    qid: result.qid,
    // Says two things: the answer was delivered, and the run did not stop for it - the main agent need not babysit it.
    response: `Answer delivered for question ${result.qid}. The subagent that asked has resumed its turn with your answer; the run keeps going as before.`,
  } satisfies ResolveWorkflowQuestionOutput;
};

function formatResolveWorkflowQuestionModelContent(output: unknown): ModelMessageContent {
  const parsed = ResolveWorkflowQuestionOutputSchema.safeParse(output);
  if (!parsed.success) return "ResolveWorkflowQuestion returned an invalid result.";
  return parsed.data.response;
}

export const resolveWorkflowQuestionToolEntry: ToolEntry = {
  capability: "Answer a blocking question escalated by a subagent inside a running workflow run",
  metadata: {
    shouldDefer: true,
    name: RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
    description: RESOLVE_WORKFLOW_QUESTION_DESCRIPTION,
    // Answering sets a parked actor back to work carrying this text - not read-only.
    readOnly: false,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: RESOLVE_WORKFLOW_QUESTION_TIMEOUT_MS,
    maxOutputBytes: RESOLVE_WORKFLOW_QUESTION_MODEL_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    // Confirmation-free: answering only sends text into an already-approved run (the run itself passed CreateWorkflow's confirmation window),
    // the same risk tier as ResumeWorkflowRun. A popup would also keep an actor waiting on its answer parked even longer.
    needsApproval: false,
  },
  handler: resolveWorkflowQuestionHandler,
  inputSchema: ResolveWorkflowQuestionInputJsonSchema,
  outputSchema: ResolveWorkflowQuestionOutputJsonSchema,
  runtimeInputSchema: ResolveWorkflowQuestionInputSchema,
  runtimeOutputSchema: ResolveWorkflowQuestionOutputSchema,
  formatModelContent: formatResolveWorkflowQuestionModelContent,
  permission: {
    permission: "resolveWorkflowQuestion",
    reason: "resolveWorkflowQuestion answers a blocked subagent inside a running workflow run",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    // question_id enters the pattern-match surface (following ResumeWorkflowRun's run_id).
    patternSources: ["toolName", "input"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: RESOLVE_WORKFLOW_QUESTION_MODEL_BYTES,
    maxModelBytes: RESOLVE_WORKFLOW_QUESTION_MODEL_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: RESOLVE_WORKFLOW_QUESTION_MODEL_BYTES,
      direction: "head",
    },
  },
  timeout: {
    kind: "timed",
    defaultMs: RESOLVE_WORKFLOW_QUESTION_TIMEOUT_MS,
    maxMs: RESOLVE_WORKFLOW_QUESTION_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: false,
    cleanup: "none",
    userVisibleMessage:
      "ResolveWorkflowQuestion delivers the answer synchronously and cannot be cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
