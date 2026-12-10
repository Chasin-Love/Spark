import { createContext, useContext, useEffect } from "react";
import type { SessionSummary } from "@spark/shared/zcode-protocol-v4";
import { useServices } from "@/hooks/useServices.js";
import {
  acquireSessionsIndex,
  releaseSessionsIndex,
  type SessionsIndexScope,
} from "@/v4/sessionsIndexRegistry.js";

export const MarketingRefreshContext = createContext<(() => void) | null>(null);

/** Only observes task-completion edges; campaign queries are still scheduled by the window's single poller. */
export function useMarketingTaskCompletionRefresh({
  workspacePath,
  workspaceIdentity,
  endpointKey,
  rpcReady,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  endpointKey?: string;
  rpcReady: boolean;
}): void {
  const refresh = useContext(MarketingRefreshContext);
  const { sparkAgentService } = useServices();
  useEffect(() => {
    if (!refresh || !rpcReady) return;
    const identity = workspaceIdentity?.trim();
    const scope: SessionsIndexScope = {
      workspaceKey: identity || workspacePath,
      workspacePath,
      ...(identity ? { workspaceIdentity: identity } : {}),
      ...(endpointKey ? { endpointKey } : {}),
    };
    const store = acquireSessionsIndex(scope, sparkAgentService);
    let previous: Map<string, SessionSummary["phase"]> | null = null;
    const observe = () => {
      // Initial history and reconnect recovery only establish a baseline, so old completion states are not mistaken for new completion events.
      if (store.getStatus() !== "live") {
        previous = null;
        return;
      }
      const sessions = store.getSessions();
      const completed = sessions.some((session) => {
        const phase = previous?.get(session.sessionId);
        return (
          phase !== undefined &&
          phase !== "completedSuccess" &&
          session.phase === "completedSuccess"
        );
      });
      previous = new Map(sessions.map((session) => [session.sessionId, session.phase]));
      if (completed) refresh();
    };
    const unsubscribe = store.subscribe(observe);
    observe();
    return () => {
      unsubscribe();
      releaseSessionsIndex(scope, store);
    };
  }, [endpointKey, refresh, rpcReady, workspaceIdentity, workspacePath, sparkAgentService]);
}
