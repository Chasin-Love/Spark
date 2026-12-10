import {
  CoreErrorType,
  createCoreError,
  traceContextToLogContext,
  type CollaborationMode,
  type PermissionBrokerRequest,
  type PermissionOptionsPolicy,
  type ToolResultDisplayPayload,
  type PermissionUpdate,
  type TraceContext,
} from "@spark/contracts";
import type { PermissionDecisionResult } from "../../permission/service.js";
import type { ExecutableToolCall } from "../types.js";
import { emitPermissionRequested } from "./events.js";
import { runPermissionRequestHooks } from "./hook-flow.js";
import { racePermissionResponders } from "./permission-responder-race.js";
import { linkAbortSignal } from "./timeout.js";
import type { ToolExecutorDeps } from "./types.js";

/** The same request lifecycle; a user-once and a re-judged request only close the hook responder and do not start another approval pipeline.*/
export async function requestPermissionResponse(params: {
  deps: ToolExecutorDeps;
  toolCall: ExecutableToolCall;
  input: unknown;
  decision: PermissionDecisionResult;
  mode: CollaborationMode;
  requestId: string;
  traceContext: TraceContext;
  suggestedPermissionUpdates: PermissionUpdate[];
  approval?: { display?: ToolResultDisplayPayload; optionsPolicy?: PermissionOptionsPolicy };
  runHooks: boolean;
  signal?: AbortSignal;
}) {
  const { deps, toolCall, input, decision, mode, requestId, traceContext, signal } = params;
  const controller = new AbortController();
  const unlink = linkAbortSignal(signal, controller);
  let published: Promise<void> | undefined;
  let registered: Promise<void> | undefined;
  const cancellation = Promise.withResolvers<never>();
  const onAbort = () =>
    cancellation.reject(
      createCoreError(CoreErrorType.ToolCancelled, "Permission request cancelled", {
        recoverable: true,
      }),
    );
  controller.signal.addEventListener("abort", onAbort, { once: true });
  if (controller.signal.aborted) onAbort();
  // Root cause: publishing first would let an immediate response arrive before the deferred is registered; an async broker must explicitly signal that registration is complete.
  const outcome = racePermissionResponders({
    signal: controller.signal,
    requestBroker: (brokerSignal, claimResponse) => {
      const response = deps.permissionBroker.requestPermission(
        {
          input,
          mode,
          requestId,
          requestedAt: new Date(),
          reason: decision.reason ?? "Tool requires approval",
          riskLevel: decision.riskLevel,
          ruleId: decision.ruleId,
          sessionId: deps.sessionId,
          sideEffectScope: decision.sideEffectScope,
          suggestedPermissionUpdates: params.suggestedPermissionUpdates,
          ...(decision.approvalMode ? { approvalMode: decision.approvalMode } : {}),
          ...(params.approval?.optionsPolicy
            ? { optionsPolicy: params.approval.optionsPolicy }
            : {}),
          toolCallId: toolCall.id as PermissionBrokerRequest["toolCallId"],
          toolName: toolCall.name,
          traceId: traceContext.traceId,
          turnId: traceContext.turnId ?? deps.turnId,
        },
        { signal: brokerSignal, timeoutMs: deps.permissionTimeoutMs, claimResponse },
      );
      registered = response.registered;
      const publish = async () => {
        // Registration may come later than the cancellation wrap-up; a request that has already become invalid must not be published again.
        if (controller.signal.aborted) return;
        await emitPermissionRequested(
          deps,
          toolCall,
          input,
          requestId,
          decision.riskLevel,
          decision.reason,
          params.suggestedPermissionUpdates,
          traceContext,
          { ...params.approval, approvalMode: decision.approvalMode },
        );
      };
      published = registered ? registered.then(publish) : publish();
      return response;
    },
    runHooks: async (hookSignal) => {
      if (!params.runHooks) return undefined;
      if (registered) await registered;
      if (hookSignal.aborted) return undefined;
      return runPermissionRequestHooks(
        deps,
        toolCall,
        input,
        requestId,
        decision,
        mode,
        traceContext,
        hookSignal,
      );
    },
    onHookFailure: (error) =>
      deps.logger?.warn("PermissionRequest hook chain failed; waiting for client decision", {
        // After splitting out the answer-wait module, the original trace/event is still kept, so the hook withdrawal can be correlated with the final user response.
        ...traceContextToLogContext(traceContext),
        event: "tool.permission.hook_race_forfeited",
        module: "core.tool.executor",
        requestId,
        status: "waiting",
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        errorMessage: error instanceof Error ? error.message : String(error),
      }),
  });
  try {
    // Execution is allowed only when registration/publication and the answer have both completed; on cancellation or answer failure we do not wait for slow-IO registration.
    const [, settled] = await Promise.race([
      Promise.all([published, outcome]),
      cancellation.promise,
    ]);
    if (signal?.aborted)
      throw createCoreError(CoreErrorType.ToolCancelled, "Permission request cancelled", {
        recoverable: true,
      });
    return settled;
  } finally {
    controller.signal.removeEventListener("abort", onAbort);
    controller.abort();
    unlink();
  }
}
