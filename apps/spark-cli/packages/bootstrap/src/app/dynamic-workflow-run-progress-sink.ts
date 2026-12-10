/**
 * Workflow-run progress events -> the append sink of the parent session (create-app `onRunEvent` is exactly it).
 *
 * A file of its own instead of staying inside the create-app closure, so the three **degradation paths** below can be unit-tested directly:
 * they all belong to the "run in flight, observation face in trouble" class - any one of them letting an exception out would kill a running run,
 * while the truth of a run is the journal - the progress face is only an observation face and must never have the power to terminate it.
 */

import type { DynamicWorkflowRunProgressPayload, Logger, SessionId } from "@spark/contracts";
import type { AgentRuntime } from "@spark/core";

interface DynamicWorkflowRunProgressSinkDeps {
  /** Lazily fetch the runtime: the run service is built **before** the runtime is constructed (it is one of its dependencies). */
  getRuntime: () => AgentRuntime;
  /** The session this app belongs to. A run parentSessionId must equal it - see the identity gate below. */
  sessionId: SessionId;
  logger?: Logger;
}

/**
 * Build a progress sink. The returned function **never throws, never returns a rejected promise**.
 *
 * ## The identity gate (load-bearing)
 *
 * Events must land in **the session that launched the run**. Today that holds by construction, 1:1:
 *
 *   SparkApp ──1:1── AgentRuntime ──1:1── sessionId        （create-app：`new AgentRuntime(sessionId, …)`）
 *        └──1:1── run service (built inside this app; the port is not lent out)
 *   The CreateWorkflow handler submits with `parentSessionId = context.sessionId`
 *
 * And **only** the app top-level runtime can get `dynamicWorkflowRunPort`: neither the subagent child runtime dependency object
 * (`core/src/runtime/methods/subagent.ts`, `new AgentRuntime(...)`) nor the workflow actor runtime
 * (`script-workflow-child-runtime.ts`) **contains** that port (verified verbatim), so a child session cannot reach
 * submit at all - its CreateWorkflow falls back to the "port absent -> placeholder diagnostic" path.
 *
 * So `getRuntime()` is the right runtime. **But an invariant that is not written down gets changed by the next person**:
 * the moment anyone adds the port to a child runtime dependencies, a run launched from a child session would push its events into the **parent** session
 * transcript - a bug that reports no error and merely shows events in the wrong conversation. So we compare identities explicitly here,
 * and on a mismatch **do not append**, logging one guided line instead: rather lose one projection than pollute another session transcript.
 * (To genuinely support child-session launches, what is needed is a registry that finds runtimes by sessionId - and the bootstrap side has none;
 * child runtimes live inside core. That is a change with its own design.)
 */
export function createDynamicWorkflowRunProgressSink(
  deps: DynamicWorkflowRunProgressSinkDeps,
): (progress: DynamicWorkflowRunProgressPayload, routing?: { parentSessionId?: string }) => void {
  const warn = (message: string, runId: string, extra: Record<string, unknown> = {}): void => {
    deps.logger?.warn?.(message, {
      event: "dynamic_workflow.run_progress.append_failed",
      module: "bootstrap.app",
      runId,
      ...extra,
    });
  };

  return (progress, routing) => {
    const parentSessionId = routing?.parentSessionId;
    // Absence is legal (submit did not pass parentSessionId): this app port can only be reached by this session,
    // so absence is equivalent to "this session". Only an **explicit inequality** is a wiring error.
    if (parentSessionId !== undefined && parentSessionId !== deps.sessionId) {
      warn("Dynamic workflow run progress dropped: parent session is not this app", progress.runId, {
        event: "dynamic_workflow.run_progress.session_mismatch",
        expectedSessionId: deps.sessionId,
        parentSessionId,
        reason: "run_parent_session_not_owned_by_this_app",
      });
      return;
    }

    // getRuntime() **throws synchronously** while the runtime is not yet constructed; a closing runtime can also throw along the append chain
    // (event store / persistence / sink fan-out). Both must degrade into a "log one line" no-op.
    let appended: Promise<void>;
    try {
      appended = deps.getRuntime().recordDynamicWorkflowRunProgress(progress);
    } catch (error) {
      warn("Dynamic workflow run progress append failed", progress.runId, {
        errorMessage: error instanceof Error ? error.message : String(error),
        reason: "runtime_unavailable",
      });
      return;
    }
    void appended.catch((error: unknown) => {
      warn("Dynamic workflow run progress append failed", progress.runId, {
        errorMessage: error instanceof Error ? error.message : String(error),
        reason: "append_rejected",
      });
    });
  };
}
