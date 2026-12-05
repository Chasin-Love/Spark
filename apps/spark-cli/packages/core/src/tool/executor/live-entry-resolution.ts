import {
  CoreErrorType,
  createCoreError,
  traceContextToLogContext,
  type ToolExecutionSpanWriter,
  type TraceContext,
} from "@spark/contracts";
import type { ExecutableToolCall, ToolEntry, ToolExecutionResult } from "../types.js";
import { createErrorResult } from "./errors.js";
import { emitToolCallError } from "./events.js";
import type { ToolExecuteOptions, ToolExecutorDeps } from "./types.js";

/** An empty name is not looked up and goes through the registry-miss lifecycle; the lookup and the error report share this one judgment.*/
export function isEmptyToolName(toolName: string): boolean {
  return toolName.trim().length === 0;
}

export type LiveEntryResolution =
  | { status: "ready"; entry: ToolEntry }
  | { status: "failed"; error: Error; cancelled: boolean; cause?: unknown };

/**
 * This step's registry entry; if there is none, leave it to the runtime to resolve late (an MCP server that connects after the step, or is still on its first connection).
 * When the wait is cancelled, give a cancel result; a resolution error is only logged and treated as an unregistered tool, without interrupting the whole batch of calls.
 */
export async function lookupToolEntry(
  deps: ToolExecutorDeps,
  toolCall: ExecutableToolCall,
  options: ToolExecuteOptions | undefined,
  traceContext: TraceContext,
  telemetry: ToolExecutionSpanWriter | undefined,
): Promise<{ entry?: ToolEntry; cancelled?: ToolExecutionResult }> {
  if (isEmptyToolName(toolCall.name)) return {};
  const registered = deps.registry.get(toolCall.name);
  if (registered || !deps.resolveUnregisteredTool) return { entry: registered };
  try {
    const { signal, responseId } = options ?? {};
    return { entry: await deps.resolveUnregisteredTool(toolCall.name, { signal, responseId }) };
  } catch (error) {
    if (!options?.signal?.aborted) {
      deps.logger?.warn("Unregistered tool resolution failed", {
        ...traceContextToLogContext(traceContext),
        event: "tool.call.late_resolution_failed",
        module: "core.tool.executor",
        error: error instanceof Error ? error.message : String(error),
        toolCallId: toolCall.id,
        toolName: toolCall.name,
      });
      return {};
    }
    const result = createErrorResult(
      toolCall,
      createCoreError(CoreErrorType.ToolCancelled, "Tool execution cancelled"),
    );
    const turnId = traceContext.turnId ?? deps.turnId;
    await emitToolCallError(deps, toolCall.id, traceContext, turnId, result.error);
    telemetry?.finishCancelled("abort_signal");
    return { cancelled: result };
  }
}

/**
 * Swap the cached advertisement entry for the live entry before execution; unavailable/exception cases all converge into a retryable tool error.
 * The caller is responsible for reapplying this turn's model contract projection to the returned live entry.
 */
export async function resolveLiveToolEntry(
  resolveForExecution: NonNullable<ToolEntry["resolveForExecution"]>,
  toolCall: ExecutableToolCall,
  signal: AbortSignal | undefined,
): Promise<LiveEntryResolution> {
  try {
    const resolution = await resolveForExecution({ signal });
    if (resolution.status === "ready") return resolution;
    return {
      status: "failed",
      cancelled: false,
      error: createLiveEntryUnavailableError(toolCall, resolution.message),
    };
  } catch (error) {
    const cancelled = signal?.aborted === true;
    return {
      status: "failed",
      cancelled,
      cause: error,
      error: cancelled
        ? createCoreError(CoreErrorType.ToolCancelled, "Tool execution cancelled")
        : createLiveEntryUnavailableError(toolCall, "Tool is not available", error),
    };
  }
}

function createLiveEntryUnavailableError(
  toolCall: ExecutableToolCall,
  message: string,
  cause?: unknown,
): Error {
  return createCoreError(CoreErrorType.ToolExecutionFailed, message, {
    ...(cause === undefined
      ? {}
      : { cause: cause instanceof Error ? cause : new Error(String(cause)) }),
    context: { toolCallId: toolCall.id, toolName: toolCall.name },
    recoverable: true,
    retryable: true,
  });
}
