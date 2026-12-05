// The conversation connection registry reused by endpoint + workspaceKey (reference counting + keep-warm)
// - the connection layer of cross-workspace split-screen multi-pane.
// Multiple panes of the same workspace on the same endpoint share one transport + one SessionDataLayer
// (multiple panes of the same session are settled by the layer's internal per-topic refCount single subscription, and do not trigger the CLI's
// (connectionId, topic) resubscribe replacement). Isomorphic with sessionsIndexRegistry, with two more points:
// - 30s keep-warm: when refCount reaches zero it is not disposed immediately (guards against jitter from pane close/open and layout adjustments);
// - agentService generation change: a remote entry keeps its layer/transport identity and switches one-way to the latest proxy;
//   a local __base__ rebuilds the entry with the new service.
import type { ISparkAgentService } from "@spark/services";
import { createAgentConversationTransport } from "@/v4/agentConversationTransport.js";
import { remoteAgentServiceGeneration } from "@/lib/remoteAgentServiceGeneration.js";
import { ReplaceableConversationTransport } from "@/v4/replaceableConversationTransport.js";
import { SessionDataLayer } from "@/v4/sessionDataLayer.js";
import type { ConversationTransport } from "@/v4/transport.js";
import { logger } from "@/logger.js";

/** The narrow surface of agentService that the registry needs (= the dependency surface of the conversation transport, convenient for test injection). */
export type WorkspaceConnectionAgentService = Pick<
  ISparkAgentService,
  | "helloConversationV4"
  | "initializeConversationV4"
  | "subscribeConversationV4"
  | "resyncConversationV4"
  | "unsubscribeConversationV4"
  | "sendConversationCommandV4"
  | "queryConversationCommandsV4"
  | "conversationRowsRangeV4"
  | "conversationPlansV4"
  | "conversationWorkflowRunEventsV4"
  | "conversationWorkflowRunsV4"
  | "conversationWorkflowRunArtifactsV4"
  | "conversationWorkflowRunArtifactDataV4"
  | "conversationWorkflowRunArtifactReadV4"
  | "conversationWorkflowRunWorkspaceV4"
  | "conversationWorkflowRunNodeResultV4"
  | "conversationFileChangesV4"
  | "conversationFileRewindPreviewV4"
  | "attachmentBeginV4"
  | "attachmentChunkV4"
  | "attachmentCommitV4"
  | "attachmentAbortV4"
  | "attachmentPreviewSourceV4"
  | "attachmentReadV4"
  | "getSessionLifecycle"
  | "onDynamicSessionLifecycle"
  | "onDynamicConversationFrame"
  | "onDynamicLocalTtftFacts"
  | "onAgentRuntimeRestarted"
>;

export interface WorkspaceConnectionScope {
  /** = the primary workspace bound to the pane (the connection routing key). */
  workspacePath: string;
  workspaceIdentity?: string;
  /** The endpoint dimension: the remoteSessionId of a remote shard; default = the local __base__. */
  remoteSessionId?: string;
}

/** The connection lease a pane holds; release is idempotent. */
/**
 * The inferred return type of useSavedWorkflowLauncher includes lease, and declaration generation requires keeping a nameable export.
 * @lintignore
 */
export interface WorkspaceConnectionLease {
  readonly layer: SessionDataLayer;
  readonly transport: ConversationTransport;
  /** After the React commit, activate the remote service carried by this lease; for a local lease it is a no-op. */
  activateRemoteService(): void;
  release(): void;
}

interface RegistryEntry {
  key: string;
  agentService: WorkspaceConnectionAgentService;
  agentServiceGeneration: number;
  transport: ConversationTransport;
  replaceableTransport: ReplaceableConversationTransport | null;
  layer: SessionDataLayer;
  refCount: number;
  keepWarmTimer: ReturnType<typeof setTimeout> | null;
  /** An old entry removed from the registry after a local service generation change: disposed immediately when the last lease is released. */
  stale: boolean;
}

const registry = new Map<string, RegistryEntry>();

/** The reserved key of the local endpoint (consistent with the convention of sessionsIndexRegistry / the task list shardKey). */
export const LOCAL_WORKSPACE_CONNECTION_ENDPOINT = "__base__";

/** The delayed-release window (ms) after the reference count drops to zero; on the same scale as SessionDataLayer keep-warm. */
export const WORKSPACE_CONNECTION_KEEP_WARM_MS = 30_000;

/** Registry entry key = endpoint + workspaceKey (the same workspaceKey on different endpoints is not shared). */
export function buildWorkspaceConnectionKey(scope: WorkspaceConnectionScope): string {
  const workspaceKey = scope.workspaceIdentity?.trim() || scope.workspacePath;
  return `${scope.remoteSessionId ?? LOCAL_WORKSPACE_CONNECTION_ENDPOINT} ${workspaceKey}`;
}

function disposeEntry(entry: RegistryEntry): void {
  if (entry.keepWarmTimer !== null) {
    clearTimeout(entry.keepWarmTimer);
    entry.keepWarmTimer = null;
  }
  entry.layer.dispose();
}

function releaseEntry(entry: RegistryEntry): void {
  entry.refCount -= 1;
  if (entry.refCount > 0) {
    logger.lifecycle.info("v4 workspace connection lease released", {
      event: "v4.workspace_connection.release",
      key: entry.key,
      module: "ui.v4.workspace_connection_registry",
      refCount: entry.refCount,
      status: "completed",
    });
    return;
  }
  if (entry.stale) {
    // Already removed from the registry by a generation change: no new consumer will hit it again, so clear it immediately.
    disposeEntry(entry);
    logger.lifecycle.info("v4 stale workspace connection disposed", {
      event: "v4.workspace_connection.stale_disposed",
      key: entry.key,
      module: "ui.v4.workspace_connection_registry",
      refCount: 0,
      status: "completed",
    });
    return;
  }
  // Closing a pane != stopping the session: unsubscribe with delay, to prevent repeated connecting/unsubscribing during layout jitter.
  entry.keepWarmTimer = setTimeout(() => {
    if (registry.get(entry.key) === entry) {
      registry.delete(entry.key);
    }
    entry.layer.dispose();
    logger.lifecycle.info("v4 workspace connection keep-warm expired", {
      event: "v4.workspace_connection.keep_warm_expired",
      key: entry.key,
      module: "ui.v4.workspace_connection_registry",
      refCount: 0,
      status: "completed",
    });
  }, WORKSPACE_CONNECTION_KEEP_WARM_MS);
  logger.lifecycle.info("v4 workspace connection lease released", {
    event: "v4.workspace_connection.release",
    keepWarmMs: WORKSPACE_CONNECTION_KEEP_WARM_MS,
    key: entry.key,
    module: "ui.v4.workspace_connection_registry",
    refCount: 0,
    status: "keep_warm",
  });
}

/**
 * Get/create the shared conversation connection of an endpoint+workspace, refCount++.
 * agentService is resolved by the caller (V4PaneConversationProvider via useWorkspaceServicesResolution);
 * the caller enters this layer only when local-ready / remote-ready. remote-waiting will not take a disconnected proxy
 * to create a registry entry, while still forbidding a fallback to base services or starting a separate runtime for the pane.
 */
export function acquireWorkspaceConnection(
  scope: WorkspaceConnectionScope,
  agentService: WorkspaceConnectionAgentService,
  createLocalMediaPreviewUrl?: (path: string) => string,
): WorkspaceConnectionLease {
  const key = buildWorkspaceConnectionKey(scope);
  const existing = registry.get(key);
  const incomingServiceGeneration = remoteAgentServiceGeneration(agentService);
  const isRemote =
    (scope.remoteSessionId ?? LOCAL_WORKSPACE_CONNECTION_ENDPOINT) !==
    LOCAL_WORKSPACE_CONNECTION_ENDPOINT;
  let entry: RegistryEntry;
  if (existing && (existing.agentService === agentService || isRemote)) {
    existing.refCount += 1;
    if (existing.keepWarmTimer !== null) {
      clearTimeout(existing.keepWarmTimer);
      existing.keepWarmTimer = null;
    }
    entry = existing;
    logger.lifecycle.info("v4 workspace connection reused", {
      event: "v4.workspace_connection.reused",
      isRemote,
      key,
      module: "ui.v4.workspace_connection_registry",
      refCount: entry.refCount,
      serviceGeneration: incomingServiceGeneration,
      status: "completed",
    });
  } else {
    if (existing) {
      // Local __base__ service generation change: the old entry is invalidated and removed;
      // cleared immediately if nobody holds it, and cleared by its last release if someone does.
      registry.delete(key);
      existing.stale = true;
      if (existing.refCount <= 0) {
        disposeEntry(existing);
      }
    }
    const initialTransport = createAgentConversationTransport(agentService, {
      workspacePath: scope.workspacePath,
      ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
      ...(createLocalMediaPreviewUrl ? { createLocalMediaPreviewUrl } : {}),
    });
    const replaceableTransport = isRemote
      ? new ReplaceableConversationTransport(initialTransport)
      : null;
    const transport = replaceableTransport ?? initialTransport;
    entry = {
      key,
      agentService,
      agentServiceGeneration: incomingServiceGeneration,
      transport,
      replaceableTransport,
      layer: new SessionDataLayer({ transport }),
      refCount: 1,
      keepWarmTimer: null,
      stale: false,
    };
    registry.set(key, entry);
    logger.lifecycle.info("v4 workspace connection created", {
      event: "v4.workspace_connection.created",
      isRemote,
      key,
      module: "ui.v4.workspace_connection_registry",
      refCount: 1,
      serviceGeneration: incomingServiceGeneration,
      status: "completed",
    });
  }

  let released = false;
  return {
    layer: entry.layer,
    transport: entry.transport,
    activateRemoteService: () => {
      if (
        released ||
        !isRemote ||
        entry.stale ||
        entry.agentService === agentService ||
        incomingServiceGeneration <= entry.agentServiceGeneration
      ) {
        return;
      }
      // acquire runs inside React render; if replace were done synchronously here, it would go through the
      // runtimeRestart listener to update an external store and initiate an RPC. The lease captures only the candidate service,
      // Explicitly activated by the Provider in the commit phase, while keeping the generation switch one-way.
      if (!entry.replaceableTransport) {
        throw new Error("The remote conversation registry entry has no replaceable transport");
      }
      entry.agentService = agentService;
      entry.agentServiceGeneration = incomingServiceGeneration;
      entry.replaceableTransport.replace(
        createAgentConversationTransport(agentService, {
          workspacePath: scope.workspacePath,
          ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
        }),
      );
    },
    release: () => {
      if (released) return;
      released = true;
      releaseEntry(entry);
    },
  };
}

/** For tests/diagnostics only: the number of currently registered connection entries (excluding old entries invalidated by a generation change and waiting for existing leases to be released). */
export function workspaceConnectionRegistrySize(): number {
  return registry.size;
}

/** A permanent deletion cannot wait for keep-warm; only the corresponding session of the same endpoint + workspace is cleared. */
export function forgetWorkspaceConversation(
  scope: WorkspaceConnectionScope,
  sessionId: string,
): void {
  registry.get(buildWorkspaceConnectionKey(scope))?.layer.forget(sessionId);
}
