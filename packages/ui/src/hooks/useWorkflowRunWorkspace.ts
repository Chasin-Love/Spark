import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkflowRunWorkspaceNode } from "@spark/shared/zcode-protocol-v4";
import { logger } from "@/logger.js";
import { useV4Conversation } from "@/v4/V4ConversationContext.js";

/**
 * The script transcript list of a workflow run.
 *
 * ```
 * live projection run.lastEventSequence rises ──┐ (refresh signal: every node event raises it)
 *                                               ├─▶ workflowRunWorkspace({sessionId, runId}) ─▶ nodes[]
 * tab opens / switch run ───────────────────────┘
 * ```
 *
 * The list **carries no body**, so a requery is cheap; the body is fetched on demand in `useWorkflowRunNodeResult`. After the signal rises
 * it merges for 250 ms and then queries: around the settling of one `world.run` there are three events, queued / dispatched / settled,
 * and requerying for each would only read the same list three times.
 */

const REFRESH_DEBOUNCE_MS = 250;

interface WorkflowRunWorkspaceState {
  nodes: readonly WorkflowRunWorkspaceNode[];
  /** Has been read successfully at least once (placeholders and landing points both wait for it). */
  loaded: boolean;
  loading: boolean;
  /** The list was cut off by the gateway (over maxNodes). */
  truncated: boolean;
  /** The session does not support workspace queries (old CLI). */
  unavailable: boolean;
  error: string | null;
}

/** The criterion for a missing capability is the same as the artifact hook: after crossing JSON-RPC only the message is reliable. */
function isWorkflowRunWorkspaceCapabilityMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("capabilityUnsupported") || message.includes("WorkspaceNodes");
}

export function useWorkflowRunWorkspace(options: {
  sessionId: string;
  runId: string;
  /** Refresh signal: the run's `lastEventSequence` in the live projection; absent when the run is not in the projection (queried only once). */
  refreshSignal?: number;
  enabled?: boolean;
}): WorkflowRunWorkspaceState {
  const { workflowRunWorkspace } = useV4Conversation();
  const [nodes, setNodes] = useState<readonly WorkflowRunWorkspaceNode[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Request version number: a late response after switching run / switching session must be dropped.
  const requestVersionRef = useRef(0);

  const { runId, sessionId } = options;
  const enabled = options.enabled !== false && sessionId.length > 0 && runId.length > 0;

  const fetchNodes = useCallback(async () => {
    const requestVersion = ++requestVersionRef.current;
    setLoading(true);
    try {
      const result = await workflowRunWorkspace({ sessionId, runId });
      if (requestVersion !== requestVersionRef.current) return;
      setNodes(result.nodes);
      setTruncated(result.truncated === true);
      setUnavailable(false);
      setError(null);
      setLoaded(true);
      setLoading(false);
    } catch (caught) {
      if (requestVersion !== requestVersionRef.current) return;
      setLoading(false);
      if (isWorkflowRunWorkspaceCapabilityMissing(caught)) {
        setUnavailable(true);
        setLoaded(true);
        return;
      }
      const message = caught instanceof Error ? caught.message : String(caught);
      logger.warn("[workflow-workspace] Failed to read the workspace list", { error: message, runId, sessionId });
      setError(message);
    }
  }, [runId, sessionId, workflowRunWorkspace]);

  // Switching run / switching session: drop the old list first, then requery.
  useEffect(() => {
    requestVersionRef.current += 1;
    setNodes([]);
    setLoaded(false);
    setTruncated(false);
    setUnavailable(false);
    setError(null);
    if (!enabled) {
      setLoading(false);
      return;
    }
    void fetchNodes();
  }, [enabled, fetchNodes]);

  // Signal rises: merge and requery. The first-mount frame is handled by the effect above; undefined is skipped here.
  const signal = options.refreshSignal;
  const lastSignalRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!enabled || signal === undefined) return;
    if (lastSignalRef.current === undefined) {
      lastSignalRef.current = signal;
      return;
    }
    if (signal <= lastSignalRef.current) return;
    lastSignalRef.current = signal;
    const timer = window.setTimeout(() => {
      void fetchNodes();
    }, REFRESH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, fetchNodes, signal]);

  return useMemo(
    () => ({ nodes, loaded, loading, truncated, unavailable, error }),
    [error, loaded, loading, nodes, truncated, unavailable],
  );
}
