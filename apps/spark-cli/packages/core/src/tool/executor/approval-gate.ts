import {
  traceContextToLogContext,
  type PermissionOptionsPolicy,
  type ToolResultDisplayPayload,
  type TraceContext,
} from "@spark/contracts";
import type { ExecutableToolCall, ToolEntry } from "../types.js";
import type { ToolExecutorDeps } from "./types.js";

interface ResolvedToolApproval {
  gate: "ask" | "proceed";
  display?: ToolResultDisplayPayload;
  optionsPolicy?: PermissionOptionsPolicy;
}

/**
 * After the permission service has decided ask, call the tool's self-reported `prepareApproval` and fold its answer together with the option
 * policy the tool declared into "what this ask should carry".
 *
 * The direction only narrows: the hook can only let an ask proceed or add a preview to it, and can never turn an allow into an ask.
 * Tools that declare no hook prompt as before.
 */
function resolveOptionsPolicy(
  allowAlways: false | "session" | undefined,
): PermissionOptionsPolicy | undefined {
  switch (allowAlways) {
    case false:
      return "no-always-allow";
    case "session":
      return "session-always-allow";
    default:
      return undefined;
  }
}

export function resolveToolApproval(
  deps: ToolExecutorDeps,
  toolCall: ExecutableToolCall,
  entry: ToolEntry,
  executionInput: unknown,
  traceContext: TraceContext,
): ResolvedToolApproval {
  // `permission` is required on the type, but the executor is also driven by entries that declare only some fields
  // (test stubs, dynamically registered tools). Surrounding code tolerates this by spreading rather than reading fields, and the gate does the same.
  const optionsPolicy = resolveOptionsPolicy(entry.permission?.askOptions?.allowAlways);

  if (!entry.prepareApproval) {
    return { gate: "ask", ...(optionsPolicy ? { optionsPolicy } : {}) };
  }

  try {
    // The working directory comes from the same source as the one the handler gets (deps' getWorkingDirectory already folds the
    // static workingDirectory in, in impl.ts); otherwise the preview would look at one directory and execution would write to another.
    const gate = entry.prepareApproval(executionInput);
    if (gate.gate === "proceed") return { gate: "proceed" };
    return {
      gate: "ask",
      ...(gate.display ? { display: gate.display } : {}),
      ...(optionsPolicy ? { optionsPolicy } : {}),
    };
  } catch (error) {
    // Bug prevention: the hook that generates the preview must never decide "whether the user is asked". Failing open toward the execution side
    // would silently run a tool that was never approved, so the ask still stands here and only the preview degrades.
    deps.logger?.warn("Tool approval preview failed; asking without a preview", {
      ...traceContextToLogContext(traceContext),
      error: error instanceof Error ? error.message : String(error),
      event: "tool.permission.approval_preview_failed",
      module: "core.tool.executor",
      status: "failed",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
    });
    return { gate: "ask", ...(optionsPolicy ? { optionsPolicy } : {}) };
  }
}
