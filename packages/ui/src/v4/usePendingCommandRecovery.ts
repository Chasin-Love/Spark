import { useEffect, useState } from "react";
import type { ConversationSnapshot } from "@spark/shared/forge-protocol-v4";
import { logger } from "@/logger.js";
import { pendingCommandRegistry, type PendingCommandEntry } from "@/v4/pendingCommandRegistry.js";
import { isPendingCommandForWorkspace } from "@/v4/pendingCommandWorkspace.js";
import type { SessionDataLayer } from "@/v4/sessionDataLayer.js";

export interface UsePendingCommandRecoveryOptions {
  layer: SessionDataLayer;
  sessionId: string | null;
  snapshot: ConversationSnapshot | null;
  status: "connecting" | "live" | "error" | "closed";
  subscriptionId: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
}

/**
 * The React seam of the pending registry: projection settles with queue/guided/transcript anchor; the remote query
 * runs only when the subscription generation enters live, and does not rerun at high frequency following streaming snapshots.
 */
export function usePendingCommandRecovery({
  layer,
  sessionId,
  snapshot,
  status,
  subscriptionId,
  workspacePath,
  workspaceIdentity,
}: UsePendingCommandRecoveryOptions): readonly PendingCommandEntry[] {
  const [version, setVersion] = useState(0);

  useEffect(() => pendingCommandRegistry.subscribe(() => setVersion((current) => current + 1)), []);

  useEffect(() => {
    if (snapshot) pendingCommandRegistry.reconcileSnapshot(snapshot);
  }, [snapshot]);

  useEffect(() => {
    if (status !== "live" || subscriptionId === null) return;
    // The current session and createSession (null bucket) can be queried in parallel; the registry is single-flight for each internally.
    const targets: Array<string | null> = sessionId === null ? [null] : [sessionId, null];
    void Promise.all(
      targets.map((target) =>
        pendingCommandRegistry.reconcileSession(
          target,
          (params) => layer.queryCommands(params),
          workspaceIdentity?.trim() || workspacePath,
        ),
      ),
    ).catch((error) => {
      logger.warn("[v4-pending-command] The reconnect reconciliation failed, keeping the ledger for the next connection", error);
    });
  }, [layer, sessionId, status, subscriptionId, workspacePath, workspaceIdentity]);

  // version is the registry's narrow subscription signal; the whole ledger is not copied into React state.
  void version;
  const scoped = pendingCommandRegistry.listRecoverable(sessionId);
  const recoverableCreates = pendingCommandRegistry
    .listRecoverable(null)
    .filter((entry) => isPendingCommandForWorkspace(entry, workspacePath, workspaceIdentity));
  // The null bucket only means createSession is not yet bound to a session, not that it has no workspace.
  // Every pane subscribes to the same registry, so it must be isolated by workspace identity before display/consumption.
  return sessionId === null ? recoverableCreates : [...scoped, ...recoverableCreates];
}
