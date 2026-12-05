import { useCallback, useEffect, useReducer, useRef } from "react";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";

/**
 * Upper bound of the rebuild window. Measured agent start -> ready is about 550-650ms and createSession takes a few hundred ms more, so 5s leaves ample margin.
 * A timeout only lifts the gate and does not cancel the rebuild - a late binding still updates effectiveSessionId normally and wakes the attachment re-upload.
 */
export const DRAFT_RUNTIME_REBUILD_TIMEOUT_MS = 5000;

export interface DraftRuntimeRebuildGateState {
  rebuilding: boolean;
  /** The prewarm session id at the time of the generation change; a different non-empty id means the rebuild has finished. */
  pendingFrom: string | null;
  /** Monotonically increasing, used only to make the timer effect restart its count when "another generation change happens during a rebuild". */
  epoch: number;
}

export type DraftRuntimeRebuildGateEvent =
  | { type: "runtimeRestart"; prewarmSessionId: string | null }
  | { type: "prewarmSessionChanged"; prewarmSessionId: string | null }
  | { type: "rebuildTimeout" };

export const DRAFT_RUNTIME_REBUILD_GATE_IDLE: DraftRuntimeRebuildGateState = {
  epoch: 0,
  pendingFrom: null,
  rebuilding: false,
};

export function reduceDraftRuntimeRebuildGate(
  state: DraftRuntimeRebuildGateState,
  event: DraftRuntimeRebuildGateEvent,
): DraftRuntimeRebuildGateState {
  switch (event.type) {
    case "runtimeRestart":
      return {
        epoch: state.epoch + 1,
        pendingFrom: event.prewarmSessionId,
        rebuilding: true,
      };
    case "prewarmSessionChanged":
      if (!state.rebuilding) return state;
      // Between retire and rebuild completion the binding is null, and the gate must not be lifted on that basis.
      if (event.prewarmSessionId === null) return state;
      if (event.prewarmSessionId === state.pendingFrom) return state;
      return { epoch: state.epoch, pendingFrom: null, rebuilding: false };
    case "rebuildTimeout":
      if (!state.rebuilding) return state;
      return { ...state, rebuilding: false };
  }
}

export interface DraftRuntimeRebuildGate {
  /** The prewarm session is being rebuilt; when true sending must be forbidden, otherwise attachments would hang on a vanished session. */
  rebuilding: boolean;
}

/**
 * Reasons such as the CUA Helper becoming ready or liveness recovering reclaim the agent runtime (workspace-dispose), flushing away the draft-state
 * prewarm session that has not yet been persisted. On a runtime generation change this hook increments draftRuntimeInvalidationVersion
 * to trigger a rebuild, and within the rebuild window gives rebuilding=true for the send gate.
 *
 * The generation-change signal prefers the unavailable of onRuntimeLifecycle: it arrives on the spot at dispose. onRuntimeRestart
 * is only emitted when a new agent process is spawned, and the agent starts lazily - with no request it does not spawn, so the generation-change notice
 * never arrives, the prewarm session is never rebuilt, and the attachment stays stuck in waitingSession until the user manually clicks send once to kick it alive
 * (measured in production: helper ready to rebuild gaps of 2.3s/6.0s/26.3s, all equal to the moment of the user's click).
 *
 * Not enabled in the formal session state (sessionId !== null): that path is handled by the CLI's cold-session-resume.
 */
export function useDraftRuntimeRebuildGate(params: {
  /** Enabled only in draft state (sessionId === null). */
  enabled: boolean;
  workspacePath: string;
  workspaceIdentity?: string;
  /** The current prewarm session id; a new non-empty value means the rebuild has finished. */
  prewarmSessionId: string | null;
  onRuntimeRestart?: (listener: () => void) => () => void;
  /** When the hosting transport exposes the runtime liveness state, prefer it, replacing onRuntimeRestart. */
  onRuntimeLifecycle?: (listener: (state: "available" | "unavailable") => void) => () => void;
  timeoutMs?: number;
}): DraftRuntimeRebuildGate {
  const {
    enabled,
    onRuntimeLifecycle,
    onRuntimeRestart,
    prewarmSessionId,
    timeoutMs = DRAFT_RUNTIME_REBUILD_TIMEOUT_MS,
    workspaceIdentity,
    workspacePath,
  } = params;
  const [state, dispatch] = useReducer(
    reduceDraftRuntimeRebuildGate,
    DRAFT_RUNTIME_REBUILD_GATE_IDLE,
  );

  // enabled / prewarmSessionId go through refs: if handleRuntimeRestart depended on them, every session id change
  // would unsubscribe and resubscribe, and the transport disposes upstream when listeners are emptied - a generation-change event
  // arriving in that window would be dropped.
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const prewarmSessionIdRef = useRef(prewarmSessionId);
  prewarmSessionIdRef.current = prewarmSessionId;

  const handleRuntimeRestart = useCallback(() => {
    if (!enabledRef.current) return;
    dispatch({ prewarmSessionId: prewarmSessionIdRef.current, type: "runtimeRestart" });
    useSparkSessionStore.getState().invalidateDraftRuntime(workspacePath, workspaceIdentity);
  }, [workspaceIdentity, workspacePath]);

  useEffect(() => {
    // Subscribe to one of the two: subscribing to both channels would process the same generation change twice, building a prewarm session for nothing and uploading the attachment once more.
    if (onRuntimeLifecycle) {
      return onRuntimeLifecycle((state) => {
        // available needs no handling: the rebuild was already started by unavailable, and lifting the gate is left to prewarmSessionChanged.
        if (state === "unavailable") handleRuntimeRestart();
      });
    }
    if (!onRuntimeRestart) return;
    return onRuntimeRestart(handleRuntimeRestart);
  }, [handleRuntimeRestart, onRuntimeLifecycle, onRuntimeRestart]);

  useEffect(() => {
    dispatch({ prewarmSessionId, type: "prewarmSessionChanged" });
  }, [prewarmSessionId]);

  // Depend on epoch rather than rebuilding: when another generation change happens during a rebuild rebuilding stays true,
  // and only an epoch change can make the timer restart its count.
  useEffect(() => {
    if (!state.rebuilding) return;
    const timer = setTimeout(() => dispatch({ type: "rebuildTimeout" }), timeoutMs);
    return () => clearTimeout(timer);
  }, [state.epoch, state.rebuilding, timeoutMs]);

  return { rebuilding: state.rebuilding };
}
