import { CoreErrorType, createCoreError, isCoreError } from "@spark/contracts";
import {
  projectExecutionErrorPayload,
  selectExecutionErrorMessage,
} from "../../errors/error-payload.js";
import { isBashOutputProviderError } from "../handlers/bash-model-content.js";
import { truncateMiddleForModel } from "../result-persistence-format.js";
import type { ExecutableToolCall, ToolExecutionResult, ToolHandlerFailure } from "../types.js";
import { isRecord } from "./utils.js";
import { getInitialInputValidationModelContent } from "./validation.js";

export function createErrorResult(
  toolCall: ExecutableToolCall,
  error: Error,
  durationMs?: number,
  options?: {
    /** Extra explanation the tool gives the model, appended after the model-visible original text; does not change `error.message`. */
    modelNote?: string;
    preserveReasonFormatting?: boolean;
  },
): ToolExecutionResult {
  const handlerFailure =
    isCoreError(error) && isToolHandlerFailure(error.context?.toolHandlerFailure)
      ? error.context.toolHandlerFailure
      : undefined;
  // subagent/turn/model errors often wrap the real provider cause in a cause chain;
  // the tool result is the shared source for the parent model and the UI hover, so it must be projected into a readable summary here, in one place.
  const projectedError = projectExecutionErrorPayload(error);
  const reasonSource =
    isCoreError(error) &&
    (error.context?.reasonSource === "plan_approval_feedback" ||
      error.context?.reasonSource === "workflow_refine_feedback")
      ? error.context.reasonSource
      : undefined;
  const preservesReason = reasonSource !== undefined || options?.preserveReasonFormatting === true;
  // ExitPlanMode / workflow Refine user feedback is staged in PermissionDenied.message
  // and later converted as-is into steer input; it must not be truncated by the display summarizer here, or overlong feedback would not trigger input_too_large.
  // Free-text feedback attached to an ordinary denial (preserveReasonFormatting) is likewise kept as-is.
  const message = preservesReason ? error.message : projectedError.message;
  // Root cause: a generic error layer that concatenates provider text by tool name would depend backwards on specific tools.
  // The handler returns only its own code/message; the envelope is assembled here in one place, and the bare message is kept for the UI and logs.
  // For other errors the model gets the original text of the same frame: newlines kept, and only the middle is cut past 10 thousand characters; it is not stored separately when identical to the summary.
  // Fix reason: when the model received the UI summary, whitespace was collapsed and it was cut at 500 characters, so the details of multi-line errors were lost.
  const errorText = preservesReason
    ? undefined
    : truncateMiddleForModel(selectExecutionErrorMessage(error));
  const errorModelContent =
    getInitialInputValidationModelContent(error) ??
    (handlerFailure ? `<tool_use_error>${handlerFailure.message}</tool_use_error>` : undefined) ??
    (errorText !== undefined && errorText !== message ? errorText : undefined);
  // The tool's extra explanation is appended after the model-visible original text: with no separate model original, what the model sees is the message.
  const modelContent = options?.modelNote
    ? `${errorModelContent ?? message}\n\n${options.modelNote}`
    : errorModelContent;
  return {
    toolCallId: toolCall.id,
    toolName: toolCall.name,
    success: false,
    output: null,
    error: {
      type: isCoreError(error) ? error.type : error.name,
      message,
      ...(handlerFailure
        ? { code: String(handlerFailure.errorCode) }
        : projectedError.code
          ? { code: projectedError.code }
          : {}),
      ...(projectedError.detail ? { detail: projectedError.detail } : {}),
      ...(reasonSource ? { reasonSource } : {}),
      stack: error.stack,
    },
    ...(modelContent === undefined ? {} : { modelContent }),
    durationMs: durationMs ?? 0,
    startedAt: new Date(),
    completedAt: new Date(),
  };
}

/**
 * Spec 0.15: append the tool-provided reconciliation note to timeout and in-flight cancellation errors.
 *
 * Only these two error kinds qualify: only they interrupt the handler after "the request may already have been accepted". Errors the handler throws itself occur at a
 * point where it could return a structured result, so they are excluded. Create a new error of the same type and copy the original's fields without modifying the original object (an error
 * thrown by the handler may be shared), and do not wrap another cause around it, since that would put two copies of the same text in the error details.
 */
export function annotateUnsettledCall(
  error: Error,
  entry: { describeUnsettledCall?: (input: unknown, toolCallId: string) => string | undefined },
  input: unknown,
  toolCallId: string,
): Error {
  if (!isCoreError(error)) return error;
  if (error.type !== CoreErrorType.ToolTimeout && error.type !== CoreErrorType.ToolCancelled) {
    return error;
  }
  const note = entry.describeUnsettledCall?.(input, toolCallId);
  if (!note) return error;
  const annotated = createCoreError(error.type, `${error.message} ${note}`, {
    ...(error.cause instanceof Error ? { cause: error.cause } : {}),
    ...(error.context ? { context: error.context } : {}),
    recoverable: error.recoverable,
    retryable: error.retryable,
  });
  annotated.stack = error.stack;
  return annotated;
}

export function createToolHandlerFailureError(
  toolCall: ExecutableToolCall,
  failure: ToolHandlerFailure,
): Error {
  return createCoreError(CoreErrorType.ToolExecutionFailed, failure.message, {
    context: {
      code: failure.errorCode,
      toolHandlerFailure: failure,
      toolCallId: toolCall.id,
      toolName: toolCall.name,
    },
    recoverable: true,
  });
}

export function isToolHandlerFailure(value: unknown): value is ToolHandlerFailure {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Partial<ToolHandlerFailure>;
  return (
    candidate.result === false &&
    typeof candidate.errorCode === "number" &&
    Number.isFinite(candidate.errorCode) &&
    typeof candidate.message === "string"
  );
}

export function isToolHandlerFailureError(error: unknown): boolean {
  return isCoreError(error) && isToolHandlerFailure(error.context?.toolHandlerFailure);
}

/**
 * Whether the output the handler returned normally is an error result. The tool_result is_error flag and the choice between PostToolUse / PostToolUseFailure
 * both use this one rule (hooks.md "definition of failure").
 * Fix reason: only is_error used to follow this rule, while hooks picked the event by "whether it threw"; a non-zero Bash exit or an MCP isError
 * does not throw, so the model received is_error: true while the hook ran PostToolUse.
 */
export function isToolOutputError(toolName: string, output: unknown): boolean {
  if (!isRecord(output)) return false;

  const explicitIsError = output.isError ?? output.is_error;
  if (typeof explicitIsError === "boolean") return explicitIsError;

  // Bash is judged by command semantics: exit 1 from grep, rg and similar means no match and is not an error; timeout and cancellation count as errors.
  if (toolName === "Bash" && typeof output.interrupted === "boolean") {
    return isBashOutputProviderError(output) || output.interrupted;
  }

  return false;
}

export function createPermissionErrorResult(
  toolCall: ExecutableToolCall,
  reason: string | undefined,
  context: Record<string, unknown>,
  options?: {
    preserveReasonFormatting?: boolean;
  },
): ToolExecutionResult {
  return createErrorResult(
    toolCall,
    createCoreError(
      CoreErrorType.PermissionDenied,
      reason ?? `Permission denied for ${toolCall.name}`,
      {
        context: {
          ...context,
          toolName: toolCall.name,
        },
        recoverable: true,
      },
    ),
    undefined,
    options,
  );
}
