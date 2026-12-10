// ============================================================
// The background stop branch of a workflow run (the local_dynamic_workflow dispatch of runtime.stopBackgroundTask)
// ============================================================
//
// is the end of the **only cancel path**. Two entries converge on the same implementation:
//   1. GUI：v4 `cancelBackgroundWork {workId}` → `app.cancelBackgroundTask`
//      → `runtime.cancelBackgroundTask` → `runtime.stopBackgroundTask`（lenient）
//   2. The model: the `TaskStop` tool -> `backgroundTaskControlPort.stopBackgroundTask`
//      (runtime-tools.ts binds it to the same `runtime.stopBackgroundTask`, strict: true)
// The two differ only in strict (strict makes an already finished task return not_running instead of a lenient success),
// and dispatch and the behavior after this module are exactly the same: there is no second cancel semantics.
//
// A separate module is to limit the size of background.ts and avoid adding more branch complexity.
// On the background.ts side only one import and one dispatch line remain.

import type { AgentRuntimeInternal } from "../internal.js";
import type {
  RuntimeBackgroundStopInitiator,
  RuntimeBackgroundStopResult,
  TypedRuntimeBackgroundStopTarget,
} from "./background-stop-types.js";

/**
 * Stop a workflow run: hand taskId (== runId == workId, no identity mapping table) to the AbortController
 * `DynamicWorkflowRunPort.cancel`。
 *
 * in the port's internal abort registry: abort the in-flight ask, kill the sandbox child process, and let the engine settle the run through
 * `stop(initiator)` as `stopped(user | model)` (**not** `errored`: the journal is a persistent record read by the app,
 * the two states differ in both semantics and resume UX, and the harness never encodes a failure as a stop).
 *
 * Both degradations return a structured result instead of pretending to succeed:
 *   - the port is entirely absent (an unwired host) -> capability unsupported;
 *   - the port returns false for an unknown/already settled run -> not_found.
 */
export async function stopDynamicWorkflowBackgroundTask(
  this: AgentRuntimeInternal,
  target: TypedRuntimeBackgroundStopTarget,
  unsupported: (target: TypedRuntimeBackgroundStopTarget) => RuntimeBackgroundStopResult,
  initiator?: RuntimeBackgroundStopInitiator,
): Promise<RuntimeBackgroundStopResult> {
  const port = this.dynamicWorkflowRunPort;
  if (!port) {
    return unsupported(target);
  }
  // Record "who stopped it" first and then abort: the final-state notification is minted later when the waiter settles, and the registry entry is the only
  // shared state between the two. Write it before the abort,
  // otherwise settlement could read an empty value first.
  if (initiator !== undefined && target.registryTask !== undefined) {
    this.runtimeTaskRegistry.update(target.taskId, (current) => ({
      ...current,
      stopInitiator: initiator,
    }));
  }
  // The reason is persisted with the cancel: the run settles as `stopped(user|model)`,
  // and the final-state notification and GetWorkflowRun read "who stopped it" from the journal, no longer relying only on the registry fallback above.
  // The fact that the user stopped it by hand is also the one bit read by the AmendWorkflow no-confirmation rule: the user just expressed "stop", and if the model then revises it should ask again.
  const cancelled = await port.cancel(target.taskId, initiator);
  if (!cancelled) {
    return {
      ok: false,
      reason: "background_task_not_found",
      status: "lost",
      taskId: target.taskId,
      type: "local_dynamic_workflow",
    };
  }
  return {
    ok: true,
    status: "cancelled",
    taskId: target.taskId,
    type: "local_dynamic_workflow",
  };
}
