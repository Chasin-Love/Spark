// The SessionsIndexStore registry reused by endpoint + workspaceKey (reference counted) - the foundation for multiple panes / multiple list
// consumers subscribing in parallel: multiple consumers of the same endpoint and the same workspace share one sessions-index subscription
// (when the sidebar switches data source, consumers such as useGlobalTaskList that handle an array of workspace scopes and cannot call a hook per scope
// go through here). Isomorphic with SessionDataLayer's per-session acquire/release.
// The reuse key adds the endpoint dimension - the sessions-index of a remote shard (web/phone remote/SSH workspace)
// goes through the agentService proxy of its own endpoint, and the same workspaceKey with different endpoints cannot share a store.
import type { ISparkAgentService } from "@spark/services";
import { logger } from "@/logger.js";
import { remoteAgentServiceGeneration } from "@/lib/remoteAgentServiceGeneration.js";
import { findRemoteWorkspaceSessionIdForAgentService } from "@/store/remoteWorkspaceSessionStore.js";
import { createAgentSessionsIndexTransport } from "@/v4/agentSessionsIndexTransport.js";
import { SessionsIndexStore } from "@/v4/sessionsIndexStore.js";

/** The narrow surface of agentService the registry needs (= the dependency surface of the transport, for easy test injection). */
export type SessionsIndexAgentService = Pick<
  ISparkAgentService,
  | "subscribeSessionsIndexV4"
  | "resyncSessionsIndexV4"
  | "helloConversationV4"
  | "initializeConversationV4"
  | "unsubscribeSessionsIndexV4"
  | "onDynamicSessionsIndexFrame"
  | "onAgentRuntimeRestarted"
>;

interface RegistryEntry {
  key: string;
  agentService: SessionsIndexAgentService;
  agentServiceGeneration: number;
  store: SessionsIndexStore;
  refCount: number;
}

const registry = new Map<string, RegistryEntry>();
const entriesByStore = new WeakMap<SessionsIndexStore, RegistryEntry>();
/** Endpoint-inconsistent scopes already reported; repeated acquire of the same scope (re-render / multiple consumers) lands only one log line. */
const reportedScopeEndpointMismatches = new Set<string>();

/** The reserved key of the local endpoint (consistent with the task list shardKey convention). */
export const LOCAL_SESSIONS_INDEX_ENDPOINT = "__base__";

export interface SessionsIndexScope {
  /** The workspace reuse key (= the services resolveWorkspaceKey convention: workspaceIdentity ?? workspacePath). */
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  /** The endpoint dimension: the remoteSessionId of a remote shard; default = local __base__. */
  endpointKey?: string;
}

/**
 * Diagnostics: the endpoint the scope declares must agree with the remote session the agentService actually belongs to, otherwise the same
 * remote workspace would be registered as two entries and send two subscriptions for the same topic, while the CLI keeps only the
 * latest one for the same connection/topic - the earlier subscription is silently replaced, and the sidebar receives no frames from then on with no error at all. Such key inconsistencies
 * (for example Root dropping remoteSessionId when the Settings tab covers it) leave no renderer trace in production logs, and could only be inferred back from the
 * RPC fingerprint; here the lifecycle channel is used to write to disk, so that this kind of key inconsistency is directly visible in the user's logs. Only record, never change the key.
 */
function reportScopeEndpointMismatch(
  scope: SessionsIndexScope,
  agentService: SessionsIndexAgentService,
): void {
  const remoteSessionId = findRemoteWorkspaceSessionIdForAgentService(agentService);
  if (!remoteSessionId) return;
  const endpointKey = scope.endpointKey ?? LOCAL_SESSIONS_INDEX_ENDPOINT;
  if (endpointKey === remoteSessionId) return;
  const reportKey = `${endpointKey}\0${scope.workspaceKey}\0${remoteSessionId}`;
  if (reportedScopeEndpointMismatches.has(reportKey)) return;
  reportedScopeEndpointMismatches.add(reportKey);
  logger.lifecycle.warn("[v4-sessions-index] The scope endpoint does not match the remote proxy ownership", {
    event: "v4.sessions_index.scope_endpoint_mismatch",
    endpointKey,
    remoteSessionId,
    workspaceKey: scope.workspaceKey,
    workspacePath: scope.workspacePath,
  });
}

export function resetSessionsIndexScopeEndpointMismatchReportsForTest(): void {
  reportedScopeEndpointMismatches.clear();
}

function createSessionsIndexTransport(
  scope: SessionsIndexScope,
  agentService: SessionsIndexAgentService,
) {
  const workspaceIdentity = scope.workspaceIdentity?.trim();
  return createAgentSessionsIndexTransport(agentService, {
    workspacePath: scope.workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
}

/** The registry entry key = endpoint + workspaceKey (the same workspaceKey with different endpoints does not share). */
export function buildSessionsIndexEntryKey(
  scope: Pick<SessionsIndexScope, "workspaceKey" | "endpointKey">,
  agentService?: SessionsIndexAgentService,
): string {
  const entryKey = `${scope.endpointKey ?? LOCAL_SESSIONS_INDEX_ENDPOINT}\0${scope.workspaceKey}`;
  return agentService
    ? `${entryKey}\0service-generation:${remoteAgentServiceGeneration(agentService)}`
    : entryKey;
}

/** Get/create the shared sessions-index store of some endpoint+workspace, refCount++ (the first acquire initiates the subscription). */
export function acquireSessionsIndex(
  scope: SessionsIndexScope,
  agentService: SessionsIndexAgentService,
): SessionsIndexStore {
  reportScopeEndpointMismatch(scope, agentService);
  const entryKey = buildSessionsIndexEntryKey(scope);
  const incomingServiceGeneration = remoteAgentServiceGeneration(agentService);
  const existing = registry.get(entryKey);
  if (existing?.agentService === agentService) {
    existing.refCount += 1;
    return existing.store;
  }
  if (
    existing &&
    (scope.endpointKey ?? LOCAL_SESSIONS_INDEX_ENDPOINT) !== LOCAL_SESSIONS_INDEX_ENDPOINT
  ) {
    existing.refCount += 1;
    // While the remote RPC proxy changes generation, different React consumers may briefly hold the old and new service.
    // The CLI keeps only the later subscription for the same connection/topic; if a second store were created in parallel here, the old store
    // it would keep showing a live/empty snapshot yet never receive frames. A remote scope always reuses the same store, and switches the transport one-way and serially by service
    // generation; a late old consumer is not allowed to switch the transport back.
    if (incomingServiceGeneration > existing.agentServiceGeneration) {
      existing.agentService = agentService;
      existing.agentServiceGeneration = incomingServiceGeneration;
      const transport = createSessionsIndexTransport(scope, agentService);
      // The subscribe of any intermediate proxy may stay pending forever, so a generation change must not queue up waiting for
      // the previous I/O. The store generation synchronously detaches the old transport and lets the late result invalidate itself.
      void existing.store.replaceTransport(transport).catch((error) => {
        logger.warn("[v4-sessions-index] remote transport replacement failed", error);
      });
    }
    return existing.store;
  }
  if (existing) {
    // The local __base__ keeps its original lifecycle: a new store is created when the service instance changes generation; the old consumer's
    // later cleanup still releases precisely by store identity, and must not wrongly decrement the refCount of the new entry.
    registry.delete(entryKey);
    if (existing.refCount <= 0) {
      existing.store.close();
      entriesByStore.delete(existing.store);
    }
  }
  const store = new SessionsIndexStore();
  const transport = createSessionsIndexTransport(scope, agentService);
  // The initial subscribe may stay pending forever after the old RPC proxy is destroyed. The generation-change queue must not
  // wait for this old I/O; replaceTransport invalidates its late result with the store generation.
  void store.connect(transport, { forceSnapshot: true });
  const entry: RegistryEntry = {
    key: entryKey,
    agentService,
    agentServiceGeneration: incomingServiceGeneration,
    store,
    refCount: 1,
  };
  registry.set(entryKey, entry);
  entriesByStore.set(store, entry);
  return store;
}

/** refCount--, and when it reaches zero close + remove (unsubscribe + unlisten). */
export function releaseSessionsIndex(
  scope: Pick<SessionsIndexScope, "workspaceKey" | "endpointKey">,
  store: SessionsIndexStore,
): void {
  const entryKey = buildSessionsIndexEntryKey(scope);
  const entry = entriesByStore.get(store);
  if (!entry || entry.key !== entryKey) return;
  entry.refCount -= 1;
  if (entry.refCount <= 0) {
    entry.store.close();
    entriesByStore.delete(entry.store);
    if (registry.get(entryKey) === entry) registry.delete(entryKey);
  }
}

/** For tests/diagnostics only: the number of currently registered endpoint+workspaceKey entries. */
export function sessionsIndexRegistrySize(): number {
  return registry.size;
}
