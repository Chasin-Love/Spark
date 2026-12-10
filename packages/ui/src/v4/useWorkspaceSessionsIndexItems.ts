// Aggregate the sessions-index sessions of several workspace scopes into SparkTaskMeta[] (reactive),
// as the live activity/detail input of the sidebar lists; the persistent row set is provided by tasks-index.
// Shared by multiple consumers: subscriptions of the same endpoint+workspace are reused by reference counting through sessionsIndexRegistry (groundwork).
// A scope carries the endpoint dimension and that endpoint's agentService (the product of resolveWorkspaceServices),
// and a remote shard (web/phone remote control/SSH workspace) goes through the same sessions-index chain via the @spark/rpc proxy.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SparkTaskMeta } from "@spark/shared";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { compareSparkTaskListItems } from "@/lib/taskListOrdering.js";
import { mapSessionSummaryToTaskMeta } from "@/v4/mapSessionSummaryToTaskMeta.js";
import {
  buildTaskListItemIdentityKey,
  stabilizeTaskListItems,
} from "@/v4/taskListItemStabilization.js";
import {
  LOCAL_SESSIONS_INDEX_ENDPOINT,
  buildSessionsIndexEntryKey,
  type SessionsIndexAgentService,
  type SessionsIndexScope,
} from "@/v4/sessionsIndexRegistry.js";
import type { SessionsIndexStore } from "@/v4/sessionsIndexStore.js";
import {
  WorkspaceSessionsIndexSubscriptionSet,
  type WorkspaceSessionsIndexBinding,
} from "@/v4/workspaceSessionsIndexSubscriptionSet.js";

export interface WorkspaceSessionsIndexScope {
  workspacePath: string;
  workspaceIdentity?: string;
  /** The endpoint dimension (the remoteSessionId of a remote shard); default = the local __base__. */
  endpointKey?: string;
  /** The agent service of the endpoint the scope belongs to (the product of resolveWorkspaceServices); default = base services. */
  agentService?: SessionsIndexAgentService;
}

export interface WorkspaceSessionsIndexItemsResult {
  /** Aggregated session meta (running pinned to the top; the rest by updatedAt descending; tick drives recomputation, references stable). */
  items: SparkTaskMeta[];
  /**
   * The read-only generation of each endpoint + workspace scope. Includes the service binding and the store's
   * logEpoch/seq, for the async tasks-index membership join to reject old activity snapshots precisely.
   */
  sourceRevisionByScopeKey: Readonly<Record<string, string>>;
  /**
   * Endpoints that are subscribed but have not yet received the first snapshot ("__base__" or remoteSessionId).
   * Consumers use it to keep the loading/syncing hint, avoiding treating the list as empty when the remote's first frame has not arrived.
   */
  hydratingEndpointKeys: string[];
}

/** workspace reuse key = the services resolveWorkspaceKey convention (identity ?? path). */
function workspaceKeyOf(scope: WorkspaceSessionsIndexScope): string {
  return scope.workspaceIdentity?.trim() || scope.workspacePath;
}

function entryKeyOf(scope: WorkspaceSessionsIndexScope): string {
  return buildSessionsIndexEntryKey({
    workspaceKey: workspaceKeyOf(scope),
    ...(scope.endpointKey ? { endpointKey: scope.endpointKey } : {}),
  });
}

export function buildWorkspaceSessionsIndexSourceKey(
  scope: Pick<WorkspaceSessionsIndexScope, "workspacePath" | "workspaceIdentity" | "endpointKey">,
): string {
  return entryKeyOf(scope);
}

function toRegistryScope(scope: WorkspaceSessionsIndexScope): SessionsIndexScope {
  return {
    workspaceKey: workspaceKeyOf(scope),
    workspacePath: scope.workspacePath,
    ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
    ...(scope.endpointKey ? { endpointKey: scope.endpointKey } : {}),
  };
}

function buildScopeBindingKey(
  scope: WorkspaceSessionsIndexScope,
  agentService: SessionsIndexAgentService,
): string {
  return `${buildSessionsIndexEntryKey(toRegistryScope(scope), agentService)}\0path:${scope.workspacePath}`;
}

/** The store does not yet hold any snapshot (connecting / first frame not arrived); error does not count as hydrating (to avoid permanent loading). */
function isHydratingStore(store: SessionsIndexStore): boolean {
  return (
    store.getState().workspaceId === null &&
    (store.getStatus() === "idle" || store.getStatus() === "connecting")
  );
}

/**
 * Subscribe to the sessions-index of the given workspace scopes, and aggregate SparkTaskMeta[] (running pinned to the top, the rest by updatedAt descending).
 * Lifecycle: when the scope set changes, acquire/release shared stores by reference counting; any store change triggers recomputation.
 * A sessions-index change is a conflated low-frequency list event, not a high-frequency snapshot.
 */
export function useWorkspaceSessionsIndexItems(
  scopes: WorkspaceSessionsIndexScope[],
): WorkspaceSessionsIndexItemsResult {
  const baseServices = useBaseWorkspaceServices();
  const baseAgentService = baseServices.sparkAgentService;

  // Stabilize the scope signature to avoid recomputing reconciliation on every render; effects/memos read the content-equivalent latest scopes through a ref.
  // A change of endpointKey, workspacePath or agentService generation all changes the signature.
  const signature = useMemo(
    () =>
      scopes
        .map((scope) => {
          const agentService = scope.agentService ?? baseAgentService;
          return agentService
            ? buildScopeBindingKey(scope, agentService)
            : `${entryKeyOf(scope)} ${scope.workspacePath} service-unavailable`;
        })
        .sort()
        .join("|"),
    [scopes, baseAgentService],
  );
  const scopesRef = useRef(scopes);
  scopesRef.current = scopes;

  // tick: +1 on any store change, driving recomputation of the aggregation memo.
  const [tick, setTick] = useState(0);
  const bumpTick = useCallback(() => setTick((n) => n + 1), []);
  const subscriptionSetRef = useRef<WorkspaceSessionsIndexSubscriptionSet | null>(null);
  if (subscriptionSetRef.current === null) {
    subscriptionSetRef.current = new WorkspaceSessionsIndexSubscriptionSet(bumpTick);
  }
  const subscriptionSet = subscriptionSetRef.current;

  useEffect(() => {
    const bindings: WorkspaceSessionsIndexBinding[] = [];
    for (const scope of scopesRef.current) {
      // Defensive: test/degraded environments may have no sparkAgentService (the sessions-index transport surface), in which case that scope is not subscribed.
      const agentService = scope.agentService ?? baseAgentService;
      if (!agentService) {
        continue;
      }
      bindings.push({ scope: toRegistryScope(scope), agentService });
    }
    subscriptionSet.reconcile(bindings);
    // signature covers changes to scopes, endpoint, workspacePath and service generation;
    // reconcile only acquires/releases bindings that actually changed.
  }, [signature, baseAgentService, subscriptionSet]);

  useEffect(
    () => () => {
      subscriptionSet.dispose();
    },
    [subscriptionSet],
  );

  // Aggregate sessions from each store -> SparkTaskMeta + hydration state (tick-driven recomputation, references stable).
  const previousItemsRef = useRef<SparkTaskMeta[]>([]);
  const previousHydratingRef = useRef<string[]>([]);
  return useMemo(() => {
    const metas: SparkTaskMeta[] = [];
    const hydratingEndpointKeys = new Set<string>();
    const sourceRevisionByScopeKey: Record<string, string> = {};
    const previousByKey = new Map(
      previousItemsRef.current.map((meta) => [buildTaskListItemIdentityKey(meta), meta]),
    );
    for (const scope of scopesRef.current) {
      const sourceKey = entryKeyOf(scope);
      const agentService = scope.agentService ?? baseAgentService;
      const bindingRevision = agentService
        ? buildScopeBindingKey(scope, agentService)
        : `${sourceKey} service-unavailable`;
      const store = subscriptionSet.getStore({
        workspaceKey: workspaceKeyOf(scope),
        ...(scope.endpointKey ? { endpointKey: scope.endpointKey } : {}),
      });
      if (!store) {
        sourceRevisionByScopeKey[sourceKey] = `${bindingRevision}:missing`;
        continue;
      }
      const storeState = store.getState();
      sourceRevisionByScopeKey[sourceKey] =
        `${bindingRevision}:${storeState.logEpoch ?? "none"}:${storeState.seq}:${store.getStatus()}`;
      if (isHydratingStore(store)) {
        hydratingEndpointKeys.add(scope.endpointKey ?? LOCAL_SESSIONS_INDEX_ENDPOINT);
      }
      for (const summary of store.getSessions()) {
        metas.push(
          mapSessionSummaryToTaskMeta(summary, {
            workspacePath: scope.workspacePath,
            ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
            previous: previousByKey.get(buildSummaryIdentityKey(scope, summary.sessionId)),
          }),
        );
      }
    }
    metas.sort((a, b) => compareSparkTaskListItems(a, b, "updated"));
    // Every tick rebuilds metas in full, even when the content has not changed at all (for example cold recovery swapping the seed for
    // the live projection changed only a preview field the list does not consume), and downstream would treat "a brand-new array reference" as new data:
    // the grouped view refreshes its whole tree, the workspace row cache is invalidated, and each list republishes -
    // showing up as "opening a historical task makes the whole left list reload". Here per-item reference stabilization is done:
    // equivalent content reuses the old object; an equivalent whole table reuses the old array, so effects that depend on array identity all short-circuit.
    const items = stabilizeTaskListItems(previousItemsRef.current, metas);
    previousItemsRef.current = items;
    const nextHydrating = [...hydratingEndpointKeys].sort();
    const hydrating =
      nextHydrating.length === previousHydratingRef.current.length &&
      nextHydrating.every((key, index) => key === previousHydratingRef.current[index])
        ? previousHydratingRef.current
        : nextHydrating;
    previousHydratingRef.current = hydrating;
    return {
      items,
      sourceRevisionByScopeKey,
      hydratingEndpointKeys: hydrating,
    };
  }, [signature, subscriptionSet, tick]);
}

function buildSummaryIdentityKey(scope: WorkspaceSessionsIndexScope, sessionId: string): string {
  return `${scope.workspaceIdentity?.trim() || scope.workspacePath}::${sessionId}`;
}
