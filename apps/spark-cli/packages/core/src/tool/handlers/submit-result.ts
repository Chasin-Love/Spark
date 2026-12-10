// ============================================================
// submit_result Tool Handler
// ============================================================
// The workflow actor (a child AgentRuntime) uses it to submit this ask's structured final result. The handler hands the result to the
// injected WorkflowSubmitPort and blocks awaiting the engine's verdict:
//   - accept -> returns a success output; the executor hangs turnControl on the success result to end this turn.
//   - reject -> returns the violation list as a ToolHandlerFailure; it becomes an error tool_result,
//     without turnControl, the loop continues, and the model retries within the same session - this is the repair channel.
// The concrete per-ask schema does not enter the tool declaration; it ships with the ask instruction's epilogue (the frozen-tool cache
// invariant); this handler only does generic forwarding, and schema validation is done by the engine on the port side.

import {
  CoreErrorType,
  SUBMIT_RESULT_TOOL_NAME,
  SubmitResultInputJsonSchema,
  SubmitResultInputSchema,
  SubmitResultOutputJsonSchema,
  SubmitResultOutputSchema,
  createCoreError,
  typedSubmitResultInputSchema,
  type JsonSchema,
  type SubmitResultInput,
  type SubmitResultOutput,
  type SubmitViolation,
  type TraceContext,
} from "@spark/contracts";
import type { ToolEntry, ToolHandler, ToolHandlerFailure } from "../types.js";

const MAX_SUBMIT_RESULT_MODEL_BYTES = 16_000;

// A reject's violation list normalizes under this errorCode, landing in the error tool_result's code field.
const SUBMIT_RESULT_REJECTED_ERROR_CODE = 1;

const submitResultHandler: ToolHandler = async (input, context) => {
  const parsed = SubmitResultInputSchema.parse(input) as SubmitResultInput;

  // Gate: only a workflow actor session has workflowSubmitPort injected. Not judged by runtimeScope - a workflow
  // actor is taskType "workflow_child", whose runtimeScope is currently "main"; the port's presence is
  // the correct taskType-independent criterion.
  if (!context.workflowSubmitPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "Workflow submit port is not configured for submit_result",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: SUBMIT_RESULT_TOOL_NAME,
        },
        recoverable: false,
      },
    );
  }

  const verdict = await context.workflowSubmitPort.respond({
    toolCallId: context.toolCallId,
    result: parsed.result,
    trace: resolveToolTraceContext(context),
  });

  if (verdict.accept) {
    return { status: "accepted" } satisfies SubmitResultOutput;
  }

  // reject: returned as a ToolHandlerFailure, which call-runner turns into an error tool_result,
  // the violation list surviving as modelContent; no turnControl, the loop continues -> the model repairs and retries in-session.
  return submitResultRejection(verdict.violations);
};

/**
 * submit_result's tool entry. Without a schema = the generic declaration (`result` any JSON, the per-ask schema via the ask epilogue);
 * with a schema = the dwf mono subagent's typed declaration (`result` is exactly that actor's sole ask-result schema,
 * frozen for that actor and invariant across asks, so the cache prefix is unbroken), flagged `strict`-eligible for the Anthropic adapter to constrain natively.
 * The two differ only in the provider-visible declaration and description: handler, permissions, concurrency group, termination semantics, budget - byte for byte identical -
 * The engine-side validation is identical for both; the typed declaration only lets the provider see (and, where supported, enforce) that shape.
 */
export function createSubmitResultToolEntry(resultSchema?: JsonSchema): ToolEntry {
  const typed = resultSchema !== undefined;
  return {
    capability: "Submit the structured terminal result for a workflow subagent's ask",
    metadata: {
      // Standing, no shouldDefer declared: this tool registers only in actor sessions with workflowSubmitPort injected, so standing does not affect the
      // main session's catalog; and every actor must call it to deliver its result. Under deferred loading the actor would have to ToolSearch first every time,
      // and under Local also go through DeferredToolCall wrapping, with the typed declaration's strict constraint never reaching the provider.
      name: SUBMIT_RESULT_TOOL_NAME,
      description: typed
        ? "Submit the structured result for the current ask. The `result` argument must match this tool's schema."
        : "Submit the structured result for the current ask. The required JSON shape is described in the ask instructions.",
      readOnly: false,
      destructive: false,
      // Payload nature: declaring concurrentSafe:false puts it in its own serial group. So while a valid submission
      // (success requests the turn to end) executes, sibling tools scheduled after it receive the standing synthetic ToolCancelled,
      // and those before it finish first - termination semantics need no new mechanism.
      concurrentSafe: false,
      // A terminal tool: one valid submission (engine accept) is success, and it must end the actor's turn. Declarative
      // metadata expresses this intrinsic capability; the executor's generic withTerminalToolTurnStop hangs
      // turnControl on the success result accordingly, with no tool-name hardcoding at the execution point and no new stop-signal channel on the handler side.
      stopTurnOnSuccess: true,
      maxOutputBytes: MAX_SUBMIT_RESULT_MODEL_BYTES,
      sideEffectScope: "session",
      riskLevel: "low",
      needsApproval: false,
    },
    handler: submitResultHandler,
    formatModelContent: formatSubmitResultModelContent,
    inputSchema: typed ? typedSubmitResultInputSchema(resultSchema) : SubmitResultInputJsonSchema,
    ...(typed ? { strict: true } : {}),
    outputSchema: SubmitResultOutputJsonSchema,
    // The runtime zod validation is one shared copy for both (result any JSON): the per-ask shape is validated by the engine on the port side with repairable violations.
    runtimeInputSchema: SubmitResultInputSchema,
    runtimeOutputSchema: SubmitResultOutputSchema,
    permission: {
      permission: "workflow.submitResult",
      reason: "submit_result delivers the subagent's terminal result to the workflow engine",
      riskLevel: "low",
      sideEffectScope: "session",
      needsApproval: false,
      patternSources: ["toolName"],
      alwaysAllowPatternSources: ["toolName"],
      denyPriority: "beforeAsk",
    },
    resultBudget: {
      maxInlineBytes: MAX_SUBMIT_RESULT_MODEL_BYTES,
      maxModelBytes: MAX_SUBMIT_RESULT_MODEL_BYTES,
      strategy: "truncate",
      preview: {
        maxBytes: MAX_SUBMIT_RESULT_MODEL_BYTES,
        direction: "head",
      },
    },
    // The engine's verdict may take arbitrarily long; kind:"none" sets no wall-clock timeout, and cancellation is handled by aborting the tool call.
    timeout: {
      kind: "none",
    },
    cancellation: {
      supported: true,
      cleanup: "none",
      userVisibleMessage: "submit_result was cancelled before the engine returned a verdict",
    },
    trace: {
      required: true,
      propagateToAdapters: true,
      recordInput: "summary",
      recordOutput: "summary",
    },
  };
}

/** The generic declaration's entry (the copy in the built-in tool table). */
export const submitResultToolEntry: ToolEntry = createSubmitResultToolEntry();

function submitResultRejection(violations: readonly SubmitViolation[]): ToolHandlerFailure {
  return {
    result: false,
    errorCode: SUBMIT_RESULT_REJECTED_ERROR_CODE,
    message: formatSubmitViolations(violations),
  };
}

// The violation format matches the dynamic-workflow synthesis side: one per line, `<path>: expected <expected>, got <got>`,
// so the model can fix item by item.
function formatSubmitViolations(violations: readonly SubmitViolation[]): string {
  const header = "The submitted result does not match the required schema:";
  if (violations.length === 0) {
    return `${header}\n(no details provided)`;
  }
  const lines = violations.map(
    (violation) => `${violation.path}: expected ${violation.expected}, got ${violation.got}`,
  );
  return [header, ...lines].join("\n");
}

function formatSubmitResultModelContent(output: unknown): string {
  const parsed = SubmitResultOutputSchema.safeParse(output);
  if (!parsed.success) return "submit_result returned an invalid result.";
  return "The result was accepted.";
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
