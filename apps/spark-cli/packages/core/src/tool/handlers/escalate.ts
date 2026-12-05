// ============================================================
// escalate Tool Handler
// ============================================================
// A workflow actor (child AgentRuntime) uses it to escalate a **true blocker** to the main agent that created the workflow, parking
// in its own ask to await the answer. The handler hands the question to the injected WorkflowEscalatePort and blocks awaiting the outcome:
//   - answered -> returns the answer text the main agent gave; the actor's turn continues in place and the ask settles as usual.
//   - refused  -> returns the copy the port wrote (budget exhausted / no in-flight ask).
//
// Both branches are **ordinary tool results**, not ToolHandlerFailure. This parts ways with submit_result's reject:
// there, an error tool_result is the 'repair channel' (the model should retry), while here there is nothing to repair - rendering
// 'escalation budget exhausted' as an error would only send the model ramming the same wall, and speculative bypass is exactly the behavior this feature exists to kill.
//
// A missing port still throws ConfigurationError (like submit_result): this tool registers only in actor sessions with the port injected,
// so reaching here is a wiring fault, not an outcome.

import {
  CoreErrorType,
  ESCALATE_TOOL_NAME,
  EscalateInputJsonSchema,
  EscalateInputSchema,
  EscalateOutputJsonSchema,
  EscalateOutputSchema,
  createCoreError,
  type EscalateInput,
  type EscalateOutput,
  type TraceContext,
} from "@spark/contracts";
import type { ToolEntry, ToolHandler } from "../types.js";

/** The answer may be a whole stretch of explanation; the same model-facing cap tier as submit_result.*/
const MAX_ESCALATE_MODEL_BYTES = 16_000;

/**
 * The tool description = the actor-side **usage discipline**, which matters more than this tool's mechanism: the mechanism only lets the actor ask,
 * the discipline makes it ask when it should. The copy's four constraints: last resort (not curiosity),
 * one focused question at a time, the block may last long, per-ask cap 3.
 */
const ESCALATE_DESCRIPTION = [
  "Escalates a question that is BLOCKING you to the main agent that created this workflow, and waits here for the answer.",
  "",
  "This is a LAST RESORT, for when you are genuinely stuck on something outside your reach:",
  "- a gate that is broken or impossible to pass (a check capped at 95 when the threshold is 96);",
  "- instructions that contradict each other, so no output can satisfy both;",
  "- a fact you cannot obtain (a tradeoff, an external convention, what 'good' means here) that only whoever started this run knows.",
  "",
  "Do NOT use it for curiosity, progress reports, asking permission, confirming a conclusion you could verify yourself, or thinking out loud. None of those are blocked — keep working.",
  "",
  "Ask ONE focused question that can be answered in a sentence, and put your evidence in `context`: what you already tried, and exactly where you are stuck. The quality of the answer depends on it.",
  "",
  "The cost: this call BLOCKS until the main agent answers, which may take a long time. You get at most 3 escalations per ask; the 4th tells you the budget is spent and to proceed on your own best judgement. Do not spend them on questions not worth waiting for.",
].join("\n");

const escalateHandler: ToolHandler = async (input, context) => {
  const parsed = EscalateInputSchema.parse(input) as EscalateInput;

  // The gate is the same as submit_result's: judged by the port's presence, independent of runtimeScope / taskType.
  if (!context.workflowEscalatePort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "Workflow escalate port is not configured for escalate",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: ESCALATE_TOOL_NAME,
        },
        recoverable: false,
      },
    );
  }

  const outcome = await context.workflowEscalatePort.escalate({
    toolCallId: context.toolCallId,
    question: parsed.question,
    ...(parsed.context === undefined ? {} : { context: parsed.context }),
    trace: resolveToolTraceContext(context),
  });

  if (outcome.kind === "answered") {
    return {
      status: "answered",
      message: outcome.answer,
      qid: outcome.qid,
    } satisfies EscalateOutput;
  }

  // The refusal copy is written by the port (stating the status quo and next step) and passed through verbatim here - discriminating key and copy maintained apart,
  // two places would sooner or later say different things, and the reader here is the model.
  return {
    status: "refused",
    message: outcome.message,
    reason: outcome.reason,
  } satisfies EscalateOutput;
};

export const escalateToolEntry: ToolEntry = {
  capability: "Escalate a blocking question from a workflow subagent to the main agent and wait",
  metadata: {
    shouldDefer: true,
    name: ESCALATE_TOOL_NAME,
    description: ESCALATE_DESCRIPTION,
    readOnly: false,
    destructive: false,
    // Deliberately unlike submit_result: escalation is **not** a terminal tool. It ends no turn and excludes no sibling tools -
    // what parks is this one call, not the whole actor.
    concurrentSafe: true,
    maxOutputBytes: MAX_ESCALATE_MODEL_BYTES,
    sideEffectScope: "session",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: escalateHandler,
  formatModelContent: formatEscalateModelContent,
  inputSchema: EscalateInputJsonSchema,
  outputSchema: EscalateOutputJsonSchema,
  runtimeInputSchema: EscalateInputSchema,
  runtimeOutputSchema: EscalateOutputSchema,
  permission: {
    permission: "workflow.escalate",
    reason: "escalate asks the main agent a blocking question from inside a workflow run",
    riskLevel: "low",
    sideEffectScope: "session",
    needsApproval: false,
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: MAX_ESCALATE_MODEL_BYTES,
    maxModelBytes: MAX_ESCALATE_MODEL_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: MAX_ESCALATE_MODEL_BYTES,
      direction: "head",
    },
  },
  // The wait may be arbitrarily long (by design there is no timeout - 'judge by yourself after a timeout' reintroduces exactly the speculative bypass). The escape hatch is
  // the existing cancellation: the driver's cancelAsk rejects the parked escalation deferred along with it.
  timeout: {
    kind: "none",
  },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "escalate was cancelled before the main agent answered",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

/** The model reads only one stretch of text: the answer itself, or the refusal copy. The discriminant does not enter the model surface.*/
function formatEscalateModelContent(output: unknown): string {
  const parsed = EscalateOutputSchema.safeParse(output);
  if (!parsed.success) return "escalate returned an invalid result.";
  return parsed.data.message;
}

function resolveToolTraceContext(context: Parameters<ToolHandler>[1]): TraceContext {
  return (
    context.traceContext ?? {
      traceId: context.traceId,
      spanId: context.spanId,
      parentSpanId: context.parentSpanId,
      sessionId: context.sessionId,
      turnId: context.turnId,
    }
  );
}
