// The real-fact adaptation and deactivation execution face of the session residency pool.

import type { SessionId } from "@spark/contracts";
import { forgeProtocolMethods } from "@spark/shared";
import { waitForSessionResidencyFinalization } from "../session-execution/index.js";
import type {
  SessionDeactivationDecision,
  SessionResidentPoolHost,
} from "./session-resident-pool.js";
import type {
  ForgeProtocolAgentServerContext,
  ForgeProtocolSessionRecord,
} from "./server-types.js";
import { SessionLifecycleController } from "../session-lifecycle/index.js";
import { activateSessionRuntime, validateSessionActivationWorkspace } from "./server-operations.js";
import { stopAiCommentWatchForSession } from "./ai-comment-watch.js";
import { abortMcpUiToolCallsForSession, clearMcpUiAppToolsForSession } from "./mcp-ui/index.js";

export function getSessionLifecycle(
  context: ForgeProtocolAgentServerContext,
): SessionLifecycleController {
  return (context.sessionLifecycle ??= new SessionLifecycleController({
    exists: async (sessionId) => {
      const persisted = await context.deps.sessionStore?.getSession(sessionId as SessionId);
      if (persisted?.time.deleted !== undefined) return false;
      return Boolean(persisted || context.sessions.has(sessionId));
    },
    hasRuntime: (sessionId) => context.sessions.has(sessionId),
    validateActivation: (sessionId, workspace) =>
      validateSessionActivationWorkspace(context, sessionId, workspace),
    activate: async (sessionId, workspace) => {
      const persistedMessages = await context.v4Gateway?.prepareSessionHistory(
        sessionId,
        workspace,
      );
      await activateSessionRuntime(
        context,
        { sessionId, workspace },
        {
          reusePersistedMessages: true,
          persistedMessages,
        },
      );
    },
    assertCanStop: (sessionId) => {
      // A proactive stop inherits no TTL/LRU busy protection; reclaiming is still pre-checked by the resident pool alone.
      void sessionId;
    },
    release: (sessionId, initializationFailed) =>
      releaseSessionRecord(context, sessionId, initializationFailed ? "discard" : "close"),
    onOperationSettled: (id) => context.sessions.get(id)?.pluginReload?.check(),
    onChange: (snapshot) => {
      context.logger?.info("Session runtime lifecycle changed", {
        event: "forge_protocol.session.lifecycle_changed",
        ...snapshot,
      });
      try {
        context.notify({ method: forgeProtocolMethods.sessionLifecycleChanged, params: snapshot });
      } catch (error) {
        // A notification-connection failure changes no completed lifecycle fact; clients reconcile through queries after reconnecting.
        context.logger?.warn("Session lifecycle notification failed", {
          sessionId: snapshot.sessionId,
          error,
        });
      }
    },
  }));
}

/** Conditional close and delete reuse the resource release; the caller keeps its own product pre-check and soft-delete ordering. */
export function closeSessionRuntime(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
  deleted = false,
): Promise<void> {
  return getSessionLifecycle(context).dispose(sessionId, () =>
    releaseSessionRecord(context, sessionId, deleted ? "delete" : "close"),
  );
}

export function discardSessionRuntime(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
): Promise<void> {
  return getSessionLifecycle(context).dispose(sessionId, () =>
    releaseSessionRecord(context, sessionId, "discard"),
  );
}

/** Wholesale exit keeps the original projection wrap-up order; an app not yet fully initialized is still collected by the process resource owner. */
export function shutdownSessionRuntime(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
): Promise<void> {
  return getSessionLifecycle(context).dispose(sessionId, () =>
    releaseSessionRecord(context, sessionId, "shutdown"),
  );
}

export {
  acquireSessionResidencyFinalization,
  runWithSessionResidencyFinalization,
  type SessionResidencyFinalizationOwner,
} from "../session-execution/index.js";

/**
 * Releases only the resident runtime, deleting no persisted session/task facts.
 *
 * The synchronous removal and the asynchronous close are composed into one transaction by the session lifecycle owner; the pool only decides when to reclaim.
 * Absence from the registry does not mean released; a new instance may be restored only after the owner confirms the close succeeded.
 */
export async function deactivateSessionRecord(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
): Promise<void> {
  const record = context.sessions.get(sessionId);
  if (!record) return;
  // A CommandInbox pin refusal once happened after unsubscribe, leaving a half-cleared record still in the registry
  // but receiving no runtime events. Every pre-checkable refusal must come before the first side effect.
  context.v4Gateway?.assertSessionRuntimeDeactivatable(sessionId);
  await getSessionLifecycle(context).dispose(sessionId, () =>
    releaseSessionRecord(context, sessionId, "deactivate"),
  );
}

async function releaseSessionRecord(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
  mode: "close" | "deactivate" | "discard" | "delete" | "shutdown",
): Promise<void> {
  const record = context.sessions.get(sessionId);
  if (!record) {
    if (mode === "close") {
      await context.v4Gateway?.releaseSessionProjection(sessionId);
      await context.v4Gateway?.finishSessionRelease(sessionId);
    } else if (mode !== "discard" && mode !== "shutdown")
      context.v4Gateway?.disposeSession(sessionId);
    return;
  }
  record.pluginReload?.dispose();
  const errors: Error[] = [];
  const failed = (stage: string, cause: unknown) => {
    const error = new Error(`${stage}: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
    errors.push(error);
    context.logger?.warn("Session release stage failed", {
      event: "forge_protocol.session.release_stage_failed",
      sessionId,
      mode,
      stage,
      error: error.message,
      code: cause && typeof cause === "object" && "code" in cause ? cause.code : undefined,
    });
  };
  let projectionReleased: Promise<void> | undefined;
  if (mode === "close") {
    // Freeze background wakes and the queue first, then pause the target and cancel execution; a restart must not auto-resume after cancellation.
    try {
      record.app.runtime.beginShutdown();
    } catch (error) {
      failed("close_admission", error);
    }
    try {
      const target = await record.app.readTarget?.();
      if (target?.status === "active") await record.app.updateTargetStatus?.("paused");
    } catch (error) {
      failed("goal_pause", error);
    }
    try {
      record.app.runtime.stopActiveForegroundExecution?.({ reason: "session runtime restarting" });
      record.activeAbortController?.abort(new Error("Session runtime restarting"));
    } catch (error) {
      failed("cancel_execution", error);
    }
  }
  try {
    record.unsubscribe?.();
  } catch (error) {
    failed("unsubscribe", error);
  }
  // Remove the old instance first, avoiding commands to a half-closed runtime during the close await window.
  // The gateway delete notification needs the workspace identity in the registry, so it must be emitted before removal.
  try {
    if (mode === "close")
      projectionReleased = context.v4Gateway
        ?.releaseSessionProjection(sessionId)
        .catch((error: unknown) => {
          failed("projection_release", error);
        });
    else if (mode === "deactivate") context.v4Gateway?.deactivateSession(sessionId);
    else if (mode !== "discard" && mode !== "shutdown")
      context.v4Gateway?.disposeSession(sessionId, { deleted: mode === "delete" });
  } catch (error) {
    failed("projection_release", error);
  }
  context.sessions.delete(sessionId);
  // Idea 2: release the workspace's AI comment watcher when its owning session goes away.
  stopAiCommentWatchForSession(sessionId);
  if (mode === "close" || mode === "delete") {
    try {
      abortMcpUiToolCallsForSession(sessionId);
      clearMcpUiAppToolsForSession(context, sessionId);
      await record.app.unsubscribeMcpResourcesForUi?.(`${sessionId}|`);
    } catch (error) {
      failed("mcp_ui_release", error);
    }
  }
  // One cleanup step failing must not skip app.close; the final error stays isolated by the lifecycle owner.
  let runtimeClosed = false;
  try {
    await record.app.close?.();
    runtimeClosed = true;
  } catch (error) {
    failed("runtime_close", error);
  }
  // The projection rejection must always be consumed; its execution queue settles only after the real runtime close completes.
  await projectionReleased;
  if (runtimeClosed) {
    try {
      await waitForSessionResidencyFinalization(record);
      if (mode === "close") await context.v4Gateway?.finishSessionRelease(sessionId);
    } catch (error) {
      failed("execution_finalization", error);
    }
  }
  try {
    if (mode !== "shutdown") await record.eventStore.deleteSession(sessionId as SessionId);
  } catch (error) {
    // A standalone in-memory projection owns no running resources; a failure does not block the replacement instance, only diagnostics are kept.
    context.logger?.warn("Session event cache cleanup failed", {
      event: "forge_protocol.session.event_cache_cleanup_failed",
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (errors.length)
    throw new AggregateError(
      errors,
      `Session runtime release failed: ${errors.map((error) => error.message).join("; ")}`,
    );
  await context.deps?.sessionStore?.unregisterSessionRuntime?.(sessionId as SessionId);
}

/**
 * Whether a session is busy: residency-blocking work, pending interactions or queued commands; unloaded returns null.
 * Thorough session-data deletion shares this judgment with `session/releaseUnderDirectory`.
 */
export function readSessionBusyState(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
): "busy" | "idle" | null {
  const facts = createSessionResidentPoolHost(context).readResidencyFacts(sessionId);
  if (!facts) return null;
  return facts.hasResidencyBlockingWork || facts.hasPendingInteractions || facts.hasQueuedCommands
    ? "busy"
    : "idle";
}

export function createSessionResidentPoolHost(
  context: ForgeProtocolAgentServerContext,
): SessionResidentPoolHost {
  return {
    deactivate: (sessionId) => deactivateSessionRecord(context, sessionId),
    onOperationsReleased: (id) => context.sessions.get(id)?.pluginReload?.check(),
    listSessionIds: () => [...context.sessions.keys()],
    readResidencyFacts: (sessionId) => {
      const record = context.sessions.get(sessionId);
      if (!record) return null;
      return {
        hasPendingInteractions: context.v4Interactions.hasPendingForSession(sessionId),
        hasQueuedCommands: context.v4Gateway?.hasResidencyBlockingCommands(sessionId) ?? false,
        hasLegacySubscriber: record.legacyStreamSubscribed === true,
        // active/queue and registry background tasks must not cover title, MCP, memory
        // and other detached work; the uniform query is runtime-maintained, and protocol finalization only adds protocol ownership.
        hasResidencyBlockingWork:
          (context.sessionLifecycle !== undefined &&
            !context.sessionLifecycle.isReady(sessionId)) ||
          record.activeAbortController !== undefined ||
          (record.residencyFinalizationCount ?? 0) > 0 ||
          record.app.runtime.hasResidencyBlockingWork(),
        hasSubscribers: context.v4Gateway?.hasConversationSubscribers(sessionId) ?? false,
        lastActivityAt: record.updatedAt,
        persisted: record.persistence === "immediate",
      };
    },
    onDeactivated: (sessionId, decision) => {
      context.logger?.info("Session resident runtime deactivated", {
        ...deactivationLogContext(decision),
        event: "forge_protocol.session.resident_deactivated",
        sessionId,
      });
    },
    onError: (sessionId, error, decision) => {
      context.logger?.warn("Session resident deactivation failed", {
        ...deactivationLogContext(decision),
        error: error instanceof Error ? error.message : String(error),
        event: "forge_protocol.session.resident_deactivation_failed",
        sessionId,
      });
    },
  };
}

function deactivationLogContext(
  decision: SessionDeactivationDecision,
): Record<string, number | string> {
  return {
    highWaterCount: decision.highWaterCount,
    idleMs: decision.idleMs,
    idleTimeoutMs: decision.idleTimeoutMs,
    reason: decision.reason,
    residentCountBefore: decision.residentCountBefore,
    targetCount: decision.targetCount,
  };
}

/** Registers only this instances intent; never awaits the end of its own round inside the install tool. */
export function requestPluginSessionReload(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
): void {
  const id = record.app.sessionId;
  if (context.sessions.get(id) !== record || record.pluginReload) return;
  const lifecycle = getSessionLifecycle(context);
  const host = createSessionResidentPoolHost(context);
  let disposed = false;
  let checking = false;
  let revision = 0;
  let waitingForFinalization = false;
  const removeWorkListener = record.app.runtime.onResidencyWorkChanged(check);
  function dispose() {
    if (disposed) return;
    disposed = true;
    delete record.pluginReload;
    removeWorkListener();
  }
  function idle() {
    const facts = host.readResidencyFacts(id);
    return (
      !disposed &&
      context.sessions.get(id) === record &&
      facts?.persisted &&
      !facts.hasResidencyBlockingWork &&
      !facts.hasPendingInteractions &&
      !facts.hasQueuedCommands &&
      !context.sessionResidentPool?.operationCount(id)
    );
  }
  function check() {
    revision++;
    if (checking || disposed) return;
    checking = true;
    queueMicrotask(() => {
      void evaluate()
        .catch((error) => {
          // Do not risk interrupting a task when reading the safety fact fails; a later explicit restart is still handled by the same lifecycle.
          dispose();
          context.logger?.warn("Plugin session reload failed", { sessionId: id, error });
        })
        .finally(() => {
          checking = false;
          if (!disposed && evaluated !== revision) check();
        });
    });
  }
  let evaluated = 0;
  async function evaluate() {
    evaluated = revision;
    if (disposed) return;
    if (record.residencyFinalizationCount && !waitingForFinalization) {
      waitingForFinalization = true;
      void waitForSessionResidencyFinalization(record).then(() => {
        waitingForFinalization = false;
        check();
      });
    }
    if (!idle()) return;
    const [goal, admitted] = await Promise.all([
      record.app.readTarget(),
      context.deps.sessionStore?.listSessionInputs?.({
        sessionID: id as SessionId,
        status: "admitted",
      }),
    ]);
    // New input can arrive during the DB read. Stale read results are dropped, and lease check + restart-flight acquisition happen in the same synchronous slice.
    if (evaluated !== revision || goal?.status === "active" || admitted?.length || !idle()) return;
    const flight = lifecycle.restartIdle(id);
    if (flight) {
      dispose();
      await flight;
    }
  }
  record.pluginReload = { check, dispose };
  check();
}
