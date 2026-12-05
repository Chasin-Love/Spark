// The React binding of sessions-index: one read-only SessionsIndexStore + transport connection per consumer.
// The sidebar/task list consumes this hook to get the session summary list, replacing the zustand task state (08-phasing M5 step 2);
// when several list consumers share the same workspace subscription, go through sessionsIndexRegistry instead (reference counting reuses the store).
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { SessionSummary } from "@spark/shared/zcode-protocol-v4";
import { useServices } from "@/hooks/useServices.js";
import { createAgentSessionsIndexTransport } from "@/v4/agentSessionsIndexTransport.js";
import {
  SessionsIndexStore,
  type SessionsIndexStoreStatus,
} from "@/v4/sessionsIndexStore.js";

export interface UseSessionsIndexResult {
  sessions: SessionSummary[];
  status: SessionsIndexStoreStatus;
}

/**
 * Subscribe to the sessions-index of a workspace, returning the session summary list (by default in descending order of lastActivityAt).
 * Lifecycle: when the workspace changes, rebuild the store + reconnect; on unmount close (unsubscribe + remove listeners).
 */
export function useSessionsIndex(
  workspacePath: string,
  workspaceIdentity?: string,
): UseSessionsIndexResult {
  const { sparkAgentService } = useServices();

  const store = useMemo(
    () => new SessionsIndexStore(),
    // One store instance per workspace (dependency change -> a brand-new store cold start).
    [workspacePath, workspaceIdentity, sparkAgentService],
  );

  useEffect(() => {
    const transport = createAgentSessionsIndexTransport(sparkAgentService, {
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    });
    void store.connect(transport, { forceSnapshot: true });
    return () => store.close();
  }, [store, workspacePath, workspaceIdentity, sparkAgentService]);

  // useSyncExternalStore: store.subscribe/getState are class-field arrow functions with stable references.
  const state = useSyncExternalStore(store.subscribe, store.getState);
  // A state change means the list may have changed; getSessions caches a stable reference internally.
  const sessions = useMemo(() => store.getSessions(), [store, state]);

  return { sessions, status: store.getStatus() };
}
