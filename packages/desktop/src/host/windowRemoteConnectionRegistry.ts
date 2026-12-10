/* eslint-disable max-lines -- all transport lifecycles share one registry state machine and must evolve atomically. */
import {
  buildSshRemoteHostKey,
  buildServerRemoteWorkspaceIdentity,
  stripRemoteTargetSecrets,
  type RemoteTarget,
  type SourceServerArtifactPolicy,
  type WorkspacePurpose,
  type WindowHostAttachmentScope,
  type WindowHostRemoteWorkspaceDescriptor,
} from "@spark/shared";

export interface WindowRemoteAssetDirs {
  mockCdnDir?: string;
  remoteCdnBaseUrl?: string;
  remoteCdnBaseUrls?: string[];
  remoteCacheDir?: string;
  sourceServerArtifactPolicy?: SourceServerArtifactPolicy;
}

export interface WindowRemoteConnectionCloseEvent {
  exitCode: number | null;
  signal: string | null;
  error?: string;
  recoverable?: boolean;
  recoveryAttempt?: number;
  recoveryLimit?: number;
  recoveryBudgetExhausted?: boolean;
  reasonCode?: string;
  retryable?: boolean;
}

export interface WindowRemoteConnectionHandle<TServices, TCapabilities = never> {
  services: TServices;
  reusedConnectionTarget?: RemoteTarget;
  capabilities?: TCapabilities;
  dispose(): void | Promise<void>;
  onDidClose?(listener: (event: WindowRemoteConnectionCloseEvent) => void): {
    dispose(): void;
  };
  /** Auto-reconnect of the same Source transport completed; the services/capabilities getter has switched to the new connection. */
  onDidReconnect?(listener: () => void): { dispose(): void };
}

export interface WindowRemoteConnectionConnectRequest {
  membershipIntent?: "add" | "retain";
  existingSourceServerId?: string;
  target: RemoteTarget;
  remoteAssets: WindowRemoteAssetDirs;
  signal: AbortSignal;
  confirmSourceServerInstall?: boolean;
}

export type WindowRemoteConnectionState =
  | "connecting"
  | "online"
  | "closing"
  | "failed"
  | "disconnected";

export interface WindowRemoteLogicalSessionSnapshot {
  sourceServerId?: string;
  remoteSessionId: string;
  requestId: string;
  target: RemoteTarget;
  workspacePath?: string;
  workspaceIdentity?: string;
  workspacePurpose?: WorkspacePurpose;
  generation: number;
  state: WindowRemoteConnectionState;
  sourceAvailability: "online" | "offline";
}

export class WindowRemoteConnectCancelledError extends Error {
  public readonly code = "remote-connection-canceled";
  constructor() {
    super("Remote connection canceled");
    this.name = "WindowRemoteConnectCancelledError";
  }
}

export class WindowRemoteConnectionUnavailableError extends Error {
  constructor(remoteSessionId: string) {
    super(`The remote connection is currently unavailable, remoteSessionId=${remoteSessionId}`);
    this.name = "WindowRemoteConnectionUnavailableError";
  }
}

interface ConnectionEntry<TServices, TCapabilities> {
  key: string;
  sourceServerId?: string;
  target: RemoteTarget;
  state: WindowRemoteConnectionState;
  abortController: AbortController;
  sessions: Set<string>;
  ready: Promise<WindowRemoteConnectionHandle<TServices, TCapabilities>>;
  handle?: WindowRemoteConnectionHandle<TServices, TCapabilities>;
  closeSubscription?: { dispose(): void };
  reconnectSubscription?: { dispose(): void };
  reconnectFlight?: Promise<void>;
  replacementRetryTimer?: ReturnType<typeof setTimeout>;
  recoveryReplacements?: Array<{
    previous: LogicalSession<TServices, TCapabilities>;
    current: LogicalSession<TServices, TCapabilities>;
  }>;
  closePhase: "none" | "recovering" | "terminal";
  lastRecoveryAttemptNotified?: number;
  recoveryReady?: Promise<void>;
  recoveryFailure?: Error;
  resolveRecovery?: () => void;
  rejectRecovery?: (error: Error) => void;
  disposePromise?: Promise<void>;
  disposed: boolean;
  transitionEpoch: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  idleReason: string;
  workspaceKeys: Set<string>;
  runningTaskCountByWorkspaceKey: Map<string, number>;
  workspaceRuntimeByKey: Map<string, WorkspaceRuntimeState>;
}

class WindowRemoteConnectionTransitionStaleError extends Error {
  public constructor() {
    super("The remote connection state was replaced during the async operation");
    this.name = "WindowRemoteConnectionTransitionStaleError";
  }
}

interface RemoteWorkspaceContext {
  workspacePath: string;
  workspaceIdentity?: string;
}

interface WorkspaceRuntimeState {
  context: RemoteWorkspaceContext;
  generation: number;
  pendingReleaseGeneration?: number;
  releaseInFlight?: Promise<void>;
}

interface LogicalSession<TServices, TCapabilities> {
  sourceServerId?: string;
  remoteSessionId: string;
  requestId: string;
  target: RemoteTarget;
  workspacePath?: string;
  workspaceIdentity?: string;
  workspacePurpose?: WorkspacePurpose;
  legacyWorkspaceIdentity?: string;
  generation: number;
  state: WindowRemoteConnectionState;
  sourceAvailability: "online" | "offline";
  entry: ConnectionEntry<TServices, TCapabilities>;
  workspaceKey?: string;
  workspaceGeneration?: number;
  workspaceReady: Promise<void>;
  workspaceReadyState: "pending" | "ready" | "failed";
  cancelled: boolean;
  rejectCancellation: (error: WindowRemoteConnectCancelledError) => void;
  cancellation: Promise<never>;
}

function normalizeWslSegment(value: string | undefined): string {
  return value?.trim() || "<default>";
}

function normalizeServerConnectionUrl(value: string): string {
  try {
    const url = new URL(value.trim());
    if (url.protocol === "ws:") url.protocol = "http:";
    if (url.protocol === "wss:") url.protocol = "https:";
    url.search = "";
    url.hash = "";
    const path = url.pathname.replace(/\/+$/u, "");
    url.pathname = path.endsWith("/ws/host")
      ? path.slice(0, -"/ws/host".length) || "/"
      : path.endsWith("/ws")
        ? path.slice(0, -"/ws".length) || "/"
        : path || "/";
    return url.toString().replace(/\/$/u, "");
  } catch {
    return value.trim().replace(/\/+$/u, "");
  }
}

function buildConnectionKey(target: RemoteTarget): string {
  switch (target.kind) {
    case "ssh":
      return `ssh:${buildSshRemoteHostKey(target)}`;
    case "wsl":
      return `wsl:${normalizeWslSegment(target.distro)}\0${normalizeWslSegment(target.user)}`;
    case "docker":
      return `docker:${target.container.trim()}`;
    case "server":
      return `server:${target.serverId?.trim() || normalizeServerConnectionUrl(target.url)}`;
  }
}

function toSessionSnapshot<TServices, TCapabilities>(
  session: LogicalSession<TServices, TCapabilities>,
): WindowRemoteLogicalSessionSnapshot {
  return {
    ...(session.sourceServerId ? { sourceServerId: session.sourceServerId } : {}),
    remoteSessionId: session.remoteSessionId,
    requestId: session.requestId,
    target: stripRemoteTargetSecrets(session.target),
    ...(session.workspacePath ? { workspacePath: session.workspacePath } : {}),
    ...(session.workspaceIdentity ? { workspaceIdentity: session.workspaceIdentity } : {}),
    ...(session.workspacePurpose ? { workspacePurpose: session.workspacePurpose } : {}),
    generation: session.generation,
    state: session.state,
    sourceAvailability: session.sourceAvailability,
  };
}

export function createWindowRemoteConnectionRegistry<TServices, TCapabilities = never>(options: {
  connect: (
    request: WindowRemoteConnectionConnectRequest,
  ) => Promise<WindowRemoteConnectionHandle<TServices, TCapabilities>>;
  createId: () => string;
  onConnectionChanged?: () => void;
  onSessionClosed?: (event: WindowRemoteConnectionCloseEvent & { remoteSessionId: string }) => void;
  onSessionReconnected?: (event: {
    previous: WindowRemoteLogicalSessionSnapshot;
    current: WindowRemoteLogicalSessionSnapshot;
    services: TServices;
    isCurrent: () => boolean;
    commit: () => boolean;
  }) => void | Promise<void>;
  onSessionReconnectError?: (error: unknown) => void;
  releaseWorkspace?: (services: TServices, context: RemoteWorkspaceContext) => Promise<void>;
  onWorkspaceReleaseError?: (context: RemoteWorkspaceContext, error: unknown) => void;
  resolveSourceServerId?: (
    handle: WindowRemoteConnectionHandle<TServices, TCapabilities>,
  ) => string | undefined;
  shouldKeepConnectionAlive?: (
    handle: WindowRemoteConnectionHandle<TServices, TCapabilities>,
  ) => boolean;
  prepareWorkspaceIdentity?: (
    handle: WindowRemoteConnectionHandle<TServices, TCapabilities>,
    input: {
      sourceServerId: string;
      workspacePath: string;
      stableWorkspaceIdentity: string;
      legacyRouteHint?: string;
      signal?: AbortSignal;
    },
  ) => Promise<void>;
  wslIdleTtlMs?: number;
  logicalReplacementRetryDelaysMs?: readonly number[];
}) {
  const entriesByKey = new Map<string, ConnectionEntry<TServices, TCapabilities>>();
  const entriesBySourceServerId = new Map<string, ConnectionEntry<TServices, TCapabilities>>();
  const sessionsById = new Map<string, LogicalSession<TServices, TCapabilities>>();
  const pendingSessionsByRequestId = new Map<string, LogicalSession<TServices, TCapabilities>>();
  let disposed = false;
  let disposePromise: Promise<void> | null = null;
  const wslIdleTtlMs = options.wslIdleTtlMs ?? 60_000;
  const logicalReplacementRetryDelaysMs =
    options.logicalReplacementRetryDelaysMs ?? ([500, 1_000, 2_000] as const);

  function shouldKeepConnectionAlive(entry: ConnectionEntry<TServices, TCapabilities>): boolean {
    return Boolean(entry.handle && options.shouldKeepConnectionAlive?.(entry.handle));
  }

  function removeEntryOwners(entry: ConnectionEntry<TServices, TCapabilities>): void {
    for (const [key, owner] of entriesByKey) {
      if (owner === entry) entriesByKey.delete(key);
    }
    if (entry.sourceServerId && entriesBySourceServerId.get(entry.sourceServerId) === entry) {
      entriesBySourceServerId.delete(entry.sourceServerId);
    }
  }

  function canOwnManagedSource(entry: ConnectionEntry<TServices, TCapabilities>): boolean {
    return (
      !entry.disposed &&
      !entry.abortController.signal.aborted &&
      (entry.state === "connecting" ||
        entry.state === "online" ||
        (entry.state === "disconnected" &&
          entry.closePhase === "recovering" &&
          shouldKeepConnectionAlive(entry)))
    );
  }

  function assignSessionToSourceOwner(
    session: LogicalSession<TServices, TCapabilities>,
    owner: ConnectionEntry<TServices, TCapabilities>,
    sourceServerId: string,
  ): void {
    session.entry = owner;
    session.target = owner.target;
    session.state = owner.state === "online" ? "online" : owner.state;
    session.sourceAvailability = owner.state === "online" ? "online" : "offline";
    applyStableWorkspaceIdentity(session, sourceServerId);
  }

  /**
   * Once the Source identity is known, a logical session's workspace identity/workspaceKey may only be
   * `remote:server:<sourceServerId>:<path>`; the route identity passed in by the caller is kept only as legacyRouteHint.
   * The three paths - handshake going online, Source owner handover, and direct join of an online entry - must share this one rule.
   */
  function applyStableWorkspaceIdentity(
    session: LogicalSession<TServices, TCapabilities>,
    sourceServerId: string,
  ): void {
    session.sourceServerId = sourceServerId;
    if (!session.workspacePath) return;
    session.legacyWorkspaceIdentity ??= session.workspaceIdentity;
    session.workspaceIdentity = buildServerRemoteWorkspaceIdentity({
      serverId: sourceServerId,
      workspacePath: session.workspacePath,
    });
    session.workspaceKey = session.workspaceIdentity;
    session.entry.workspaceKeys.add(session.workspaceIdentity);
  }

  function subscribeEntryHandle(
    entry: ConnectionEntry<TServices, TCapabilities>,
    handle: WindowRemoteConnectionHandle<TServices, TCapabilities>,
  ): void {
    entry.handle = handle;
    entry.closeSubscription = handle.onDidClose?.((event) => {
      handleConnectionClosed(entry, event);
    });
    entry.reconnectSubscription = handle.onDidReconnect?.(() => {
      handleConnectionReconnected(entry);
    });
  }

  async function takeOverRecoveringSourceOwner(
    provisional: ConnectionEntry<TServices, TCapabilities>,
    owner: ConnectionEntry<TServices, TCapabilities>,
    handle: WindowRemoteConnectionHandle<TServices, TCapabilities>,
    sourceServerId: string,
  ): Promise<void> {
    const previousHandle = owner.handle;
    owner.closeSubscription?.dispose();
    owner.closeSubscription = undefined;
    owner.reconnectSubscription?.dispose();
    owner.reconnectSubscription = undefined;
    if (owner.replacementRetryTimer) {
      clearTimeout(owner.replacementRetryTimer);
      owner.replacementRetryTimer = undefined;
    }
    owner.target = provisional.target;
    subscribeEntryHandle(owner, handle);

    for (const remoteSessionId of Array.from(provisional.sessions)) {
      const session = sessionsById.get(remoteSessionId);
      if (!session || session.entry !== provisional) continue;
      provisional.sessions.delete(remoteSessionId);
      owner.sessions.add(remoteSessionId);
      assignSessionToSourceOwner(session, owner, sourceServerId);
      // The current request is only a recovery waiter; replaceDisconnectedSessions must not treat it as the previous-generation
      // logical owner and rotate it again; when recovery completes it joins the real replacement session.
      session.state = "connecting";
    }
    removeEntryOwners(provisional);
    entriesByKey.set(provisional.key, owner);
    provisional.handle = undefined;
    await disposeSupersededEntryTransport(provisional);
    await Promise.resolve(previousHandle?.dispose());
    handleConnectionReconnected(owner);
  }

  async function promoteOrJoinSourceOwner(
    entry: ConnectionEntry<TServices, TCapabilities>,
    handle: WindowRemoteConnectionHandle<TServices, TCapabilities>,
    sourceServerId: string,
  ): Promise<ConnectionEntry<TServices, TCapabilities>> {
    entry.sourceServerId = sourceServerId;
    const existing = entriesBySourceServerId.get(sourceServerId);
    if (!existing || existing === entry || !canOwnManagedSource(existing)) {
      entriesBySourceServerId.set(sourceServerId, entry);
      return entry;
    }

    if (
      existing.state === "disconnected" &&
      existing.closePhase === "recovering" &&
      !existing.reconnectFlight
    ) {
      // A manual connection from a different Profile already holds the same Source's new handle, while the old wrapper has not yet received
      // reconnect (the Manager fires uniformly at the publish point; usually the old wrapper rotates first and sets the entry back to online;
      // only when it is still stuck in recovering with no generation flight does the new handle take over directly, avoiding a hung join).
      await takeOverRecoveringSourceOwner(entry, existing, handle, sourceServerId);
      return existing;
    }

    // Root cause: a route entry used to become the online owner right after the handshake, so multiple Profiles
    // of the same Source each held a logical wrapper. Once the handshake yields the stable identity, a provisional
    // entry that lost the race must hand its waiter/session over to the canonical Source entry before online is published.
    for (const remoteSessionId of Array.from(entry.sessions)) {
      const session = sessionsById.get(remoteSessionId);
      if (!session || session.entry !== entry) continue;
      entry.sessions.delete(remoteSessionId);
      existing.sessions.add(remoteSessionId);
      assignSessionToSourceOwner(session, existing, sourceServerId);
    }
    removeEntryOwners(entry);
    entriesByKey.set(entry.key, existing);
    await disposeSupersededEntryTransport(entry);
    return existing;
  }

  function clearIdleTimer(entry: ConnectionEntry<TServices, TCapabilities>): void {
    if (!entry.idleTimer) {
      return;
    }
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }

  function hasRunningTasks(entry: ConnectionEntry<TServices, TCapabilities>): boolean {
    return Array.from(entry.runningTaskCountByWorkspaceKey.values()).some((count) => count > 0);
  }

  function beginRecovery(entry: ConnectionEntry<TServices, TCapabilities>): void {
    if (entry.recoveryReady) return;
    entry.recoveryFailure = undefined;
    entry.recoveryReady = new Promise<void>((resolve, reject) => {
      entry.resolveRecovery = resolve;
      entry.rejectRecovery = reject;
    });
    // With no manual waiter, a terminal rejection must not become an unhandled rejection either.
    void entry.recoveryReady.catch(() => undefined);
  }

  function completeRecovery(entry: ConnectionEntry<TServices, TCapabilities>): void {
    entry.resolveRecovery?.();
    entry.recoveryReady = undefined;
    entry.resolveRecovery = undefined;
    entry.rejectRecovery = undefined;
    entry.closePhase = "none";
    entry.lastRecoveryAttemptNotified = undefined;
    entry.recoveryFailure = undefined;
  }

  function notifyEntrySessionsClosed(
    entry: ConnectionEntry<TServices, TCapabilities>,
    event: WindowRemoteConnectionCloseEvent,
  ): void {
    for (const remoteSessionId of entry.sessions) {
      const session = sessionsById.get(remoteSessionId);
      if (!session || pendingSessionsByRequestId.get(session.requestId) === session) continue;
      options.onSessionClosed?.({ remoteSessionId, ...event });
    }
  }

  function failRecovery(entry: ConnectionEntry<TServices, TCapabilities>, error: Error): void {
    entry.recoveryFailure = error;
    entry.rejectRecovery?.(error);
    entry.recoveryReady = undefined;
    entry.resolveRecovery = undefined;
    entry.rejectRecovery = undefined;
  }

  function createRecoveryFailure(
    entry: ConnectionEntry<TServices, TCapabilities>,
    event: WindowRemoteConnectionCloseEvent,
  ): Error {
    const error = new Error(event.error || `Remote connection recovery exhausted: ${entry.key}`);
    if (event.reasonCode) Object.assign(error, { code: event.reasonCode });
    if (event.retryable !== undefined) Object.assign(error, { retryable: event.retryable });
    if (event.recoveryAttempt !== undefined) {
      Object.assign(error, { recoveryAttempt: event.recoveryAttempt });
    }
    if (event.recoveryLimit !== undefined) {
      Object.assign(error, { recoveryLimit: event.recoveryLimit });
    }
    return error;
  }

  function rollbackRecoveryReplacements(entry: ConnectionEntry<TServices, TCapabilities>): void {
    const replacements = entry.recoveryReplacements;
    if (!replacements) return;
    entry.recoveryReplacements = undefined;
    for (const { previous, current } of replacements) {
      if (sessionsById.get(current.remoteSessionId) === current) {
        sessionsById.delete(current.remoteSessionId);
      }
      entry.sessions.delete(current.remoteSessionId);
      previous.state = "disconnected";
      previous.sourceAvailability = "offline";
      sessionsById.set(previous.remoteSessionId, previous);
      entry.sessions.add(previous.remoteSessionId);
    }
  }

  function listDisconnectedSessions(
    entry: ConnectionEntry<TServices, TCapabilities>,
  ): LogicalSession<TServices, TCapabilities>[] {
    return [...entry.sessions]
      .map((remoteSessionId) => sessionsById.get(remoteSessionId))
      .filter(
        (session): session is LogicalSession<TServices, TCapabilities> =>
          Boolean(session) &&
          session?.state === "disconnected" &&
          pendingSessionsByRequestId.get(session.requestId) !== session,
      );
  }

  function isCurrentRecoveryReplacement(
    entry: ConnectionEntry<TServices, TCapabilities>,
    current: LogicalSession<TServices, TCapabilities>,
    transitionEpoch: number,
  ): boolean {
    return (
      !entry.disposed &&
      entriesByKey.get(entry.key) === entry &&
      entry.transitionEpoch === transitionEpoch &&
      entry.state === "online" &&
      sessionsById.get(current.remoteSessionId) === current &&
      entry.recoveryReplacements?.some((replacement) => replacement.current === current) === true
    );
  }

  function sessionOwnsWorkspace(
    session: LogicalSession<TServices, TCapabilities>,
    entry: ConnectionEntry<TServices, TCapabilities>,
    workspaceKey: string,
  ): boolean {
    return (
      !session.cancelled &&
      session.entry === entry &&
      session.workspaceKey === workspaceKey &&
      sessionsById.get(session.remoteSessionId) === session
    );
  }

  function hasOtherWorkspaceOwner(
    entry: ConnectionEntry<TServices, TCapabilities>,
    workspaceKey: string,
    excludedRemoteSessionId: string,
  ): boolean {
    return Array.from(sessionsById.values()).some(
      (candidate) =>
        candidate.remoteSessionId !== excludedRemoteSessionId &&
        sessionOwnsWorkspace(candidate, entry, workspaceKey),
    );
  }

  function startWorkspaceRelease(
    entry: ConnectionEntry<TServices, TCapabilities>,
    workspaceKey: string,
    state: WorkspaceRuntimeState,
    generation: number,
  ): Promise<void> | undefined {
    if (
      entry.target.kind !== "wsl" ||
      state.generation !== generation ||
      state.releaseInFlight ||
      !entry.handle ||
      entry.state !== "online" ||
      !options.releaseWorkspace
    ) {
      return state.releaseInFlight;
    }
    state.pendingReleaseGeneration = undefined;
    const release = options
      .releaseWorkspace(entry.handle.services, state.context)
      .catch((error) => {
        options.onWorkspaceReleaseError?.(state.context, error);
        throw error;
      })
      .finally(() => {
        if (state.releaseInFlight === release) {
          state.releaseInFlight = undefined;
        }
        if (
          state.generation === generation &&
          !state.pendingReleaseGeneration &&
          !Array.from(sessionsById.values()).some((candidate) =>
            sessionOwnsWorkspace(candidate, entry, workspaceKey),
          )
        ) {
          entry.workspaceRuntimeByKey.delete(workspaceKey);
        }
      });
    // release is triggered by dispose/running-task events; failures are recorded via the structured callback while the rejecting
    // Promise is kept for the same workspace's next-generation acquire, making it fail-closed instead of stepping over unfinished cleanup.
    void release.catch(() => undefined);
    state.releaseInFlight = release;
    return release;
  }

  function requestWorkspaceRelease(params: {
    entry: ConnectionEntry<TServices, TCapabilities>;
    remoteSessionId: string;
    workspaceKey?: string;
    workspaceGeneration?: number;
  }): Promise<void> | undefined {
    const { entry, workspaceKey, workspaceGeneration } = params;
    if (
      entry.target.kind !== "wsl" ||
      shouldKeepConnectionAlive(entry) ||
      !workspaceKey ||
      !workspaceGeneration
    ) {
      return undefined;
    }
    if (hasOtherWorkspaceOwner(entry, workspaceKey, params.remoteSessionId)) {
      return undefined;
    }
    const state = entry.workspaceRuntimeByKey.get(workspaceKey);
    if (!state || state.generation !== workspaceGeneration) {
      return undefined;
    }
    if ((entry.runningTaskCountByWorkspaceKey.get(workspaceKey) ?? 0) > 0) {
      state.pendingReleaseGeneration = workspaceGeneration;
      return undefined;
    }
    return startWorkspaceRelease(entry, workspaceKey, state, workspaceGeneration);
  }

  function abortError(): Error {
    return Object.assign(new Error("Remote workspace bind was aborted"), {
      name: "AbortError",
    });
  }

  async function waitWithAbort<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return await operation;
    if (signal.aborted) throw abortError();
    let onAbort!: () => void;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(abortError());
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([operation, aborted]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  function prepareWorkspaceRuntime(
    session: LogicalSession<TServices, TCapabilities>,
    signal?: AbortSignal,
  ): Promise<void> {
    const expectedSessionGeneration = session.generation;
    const identityPreparation =
      session.entry.handle &&
      session.sourceServerId &&
      session.workspacePath &&
      session.workspaceIdentity &&
      options.prepareWorkspaceIdentity
        ? options.prepareWorkspaceIdentity(session.entry.handle, {
            sourceServerId: session.sourceServerId,
            workspacePath: session.workspacePath,
            stableWorkspaceIdentity: session.workspaceIdentity,
            ...(session.legacyWorkspaceIdentity
              ? { legacyRouteHint: session.legacyWorkspaceIdentity }
              : {}),
            ...(signal ? { signal } : {}),
          })
        : null;
    const identityReady = waitWithAbort(identityPreparation ?? Promise.resolve(), signal);
    if (session.entry.target.kind !== "wsl" || !session.workspacePath || !session.workspaceKey) {
      if (!identityPreparation) {
        session.workspaceReadyState = "ready";
        session.workspaceReady = Promise.resolve();
        return session.workspaceReady;
      }
      session.workspaceReadyState = "pending";
      session.workspaceReady = identityReady.then(
        () => {
          if (session.generation !== expectedSessionGeneration) throw abortError();
          session.workspaceReadyState = "ready";
        },
        (error) => {
          if (session.generation === expectedSessionGeneration) {
            session.workspaceReadyState = "failed";
          }
          throw error;
        },
      );
      return session.workspaceReady;
    }
    const workspaceKey = session.workspaceKey;
    const entry = session.entry;
    const existing = entry.workspaceRuntimeByKey.get(workspaceKey);
    const hasOtherOwner = hasOtherWorkspaceOwner(entry, workspaceKey, session.remoteSessionId);
    const state =
      existing ??
      ({
        context: {
          workspacePath: session.workspacePath,
          ...(session.workspaceIdentity ? { workspaceIdentity: session.workspaceIdentity } : {}),
        },
        generation: 0,
      } satisfies WorkspaceRuntimeState);
    entry.workspaceRuntimeByKey.set(workspaceKey, state);
    state.context = {
      workspacePath: session.workspacePath,
      ...(session.workspaceIdentity ? { workspaceIdentity: session.workspaceIdentity } : {}),
    };
    if (!hasOtherOwner) {
      state.generation += 1;
      // While the previous release is still waiting on a running task, the new logical owner has already taken the
      // workspace again; an old release that has not started yet must be invalidated, so it does not wrongly clear the new runtime once the tasks reach zero.
    }
    state.pendingReleaseGeneration = undefined;
    session.workspaceGeneration = state.generation;
    session.workspaceReadyState = "pending";
    const releaseToWait = state.releaseInFlight;
    const ready = Promise.all([identityReady, releaseToWait ?? Promise.resolve()])
      .then(() => {
        if (
          sessionsById.get(session.remoteSessionId) !== session ||
          session.cancelled ||
          entry.workspaceRuntimeByKey.get(workspaceKey)?.generation !== session.workspaceGeneration
        ) {
          throw new WindowRemoteConnectCancelledError();
        }
        session.workspaceReadyState = "ready";
      })
      .catch((error) => {
        session.workspaceReadyState = "failed";
        throw error;
      });
    session.workspaceReady = ready;
    return ready;
  }

  function scheduleWslIdleDispose(
    entry: ConnectionEntry<TServices, TCapabilities>,
    reason: string,
  ): void {
    clearIdleTimer(entry);
    entry.idleReason = reason;
    if (
      entry.target.kind !== "wsl" ||
      entry.disposed ||
      entry.sessions.size > 0 ||
      hasRunningTasks(entry)
    ) {
      return;
    }
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined;
      if (
        entriesByKey.get(entry.key) !== entry ||
        entry.disposed ||
        entry.sessions.size > 0 ||
        hasRunningTasks(entry)
      ) {
        return;
      }
      void disposeEntry(entry);
    }, wslIdleTtlMs);
  }

  async function disposeEntry(entry: ConnectionEntry<TServices, TCapabilities>): Promise<void> {
    if (entry.disposePromise) {
      return entry.disposePromise;
    }
    entry.disposed = true;
    clearIdleTimer(entry);
    if (entry.replacementRetryTimer) clearTimeout(entry.replacementRetryTimer);
    entry.replacementRetryTimer = undefined;
    failRecovery(entry, new WindowRemoteConnectCancelledError());
    entry.state = "closing";
    entry.abortController.abort();
    entry.closeSubscription?.dispose();
    entry.closeSubscription = undefined;
    entry.reconnectSubscription?.dispose();
    entry.reconnectSubscription = undefined;
    removeEntryOwners(entry);
    options.onConnectionChanged?.();
    entry.disposePromise = Promise.resolve(entry.handle?.dispose()).then(() => undefined);
    return entry.disposePromise;
  }

  async function disposeSupersededEntryTransport(
    entry: ConnectionEntry<TServices, TCapabilities>,
  ): Promise<void> {
    if (entry.disposePromise) return entry.disposePromise;
    // Why: the old auto-recovery entry just returned after a manual reconnect preempted the connection key,
    // and the Manager state/reconnect subscriptions on the old handle were never released. Here only the transport
    // wrapper that lost its owner is reclaimed. The old logical session is already unroutable and must retire in sync when the new owner takes over; otherwise every
    // manual reconnect accumulates a disconnected session, and after the next disconnect the workspace scope becomes ambiguous.
    for (const remoteSessionId of entry.sessions) {
      const session = sessionsById.get(remoteSessionId);
      if (
        !session ||
        session.entry !== entry ||
        session.state !== "disconnected" ||
        pendingSessionsByRequestId.get(session.requestId) === session
      ) {
        continue;
      }
      sessionsById.delete(remoteSessionId);
      entry.sessions.delete(remoteSessionId);
    }
    entry.disposed = true;
    clearIdleTimer(entry);
    if (entry.replacementRetryTimer) clearTimeout(entry.replacementRetryTimer);
    entry.replacementRetryTimer = undefined;
    // Why: abort only cancels the transport; it cannot end connect's wait on recoveryReady.
    // A preempted old entry receives no more recovery events, so its waiters must be actively rejected before releasing the subscriptions.
    failRecovery(entry, new WindowRemoteConnectCancelledError());
    entry.abortController.abort();
    entry.closeSubscription?.dispose();
    entry.closeSubscription = undefined;
    entry.reconnectSubscription?.dispose();
    entry.reconnectSubscription = undefined;
    entry.disposePromise = Promise.resolve(entry.handle?.dispose()).then(() => undefined);
    return entry.disposePromise;
  }

  function handleConnectionClosed(
    entry: ConnectionEntry<TServices, TCapabilities>,
    event: WindowRemoteConnectionCloseEvent,
  ): void {
    // Why: logical replacement retries used to survive across physical disconnects, so the timer would masquerade as a reconnect and mark the entry back online,
    // and after the budget ran out it would even release recovery waiters early. close must revoke the old transport's logical retries.
    if (entry.replacementRetryTimer) clearTimeout(entry.replacementRetryTimer);
    entry.replacementRetryTimer = undefined;
    if (entry.disposed || entry.state === "closing") return;
    if (entry.state === "disconnected") {
      if (entry.closePhase === "recovering" && event.recoverable !== false) {
        if (
          event.recoveryAttempt !== undefined &&
          event.recoveryAttempt !== entry.lastRecoveryAttemptNotified
        ) {
          // Why: the Manager publishes 1/3, 2/3, 3/3, but the registry used to drop all
          // recoverable closes after disconnected, leaving the Renderer stuck at the first round. Now dedup by attempt only and keep projecting.
          entry.lastRecoveryAttemptNotified = event.recoveryAttempt;
          notifyEntrySessionsClosed(entry, event);
        }
        return;
      }
      if (entry.closePhase !== "recovering" || event.recoverable !== false) return;
      entry.transitionEpoch += 1;
      entry.closePhase = "terminal";
      failRecovery(entry, createRecoveryFailure(entry, event));
      notifyEntrySessionsClosed(entry, event);
      return;
    }
    entry.transitionEpoch += 1;
    const hadRecoveryReplacement = Boolean(entry.recoveryReplacements?.length);
    if (hadRecoveryReplacement) {
      rollbackRecoveryReplacements(entry);
    }
    if (
      (entry.state === "connecting" || hadRecoveryReplacement || Boolean(entry.recoveryReady)) &&
      event.recoverable === false
    ) {
      // Why: recovery rotation had already published a provisional session id, and if the terminal close reused it directly,
      // the Renderer would receive a ghost id that never completed a connection; meanwhile nobody rejected recoveryReady, so join waited forever.
      // When the terminal state arrives, restore the previous-generation logical session first, then reject the recovery flight and broadcast the real offline owner.
      failRecovery(entry, createRecoveryFailure(entry, event));
    }
    entry.state = "disconnected";
    options.onConnectionChanged?.();
    entry.closePhase = event.recoverable === true ? "recovering" : "terminal";
    entry.lastRecoveryAttemptNotified = event.recoveryAttempt;
    if (entry.closePhase === "recovering") beginRecovery(entry);
    clearIdleTimer(entry);
    if (!shouldKeepConnectionAlive(entry) && entriesByKey.get(entry.key) === entry) {
      entriesByKey.delete(entry.key);
    }
    for (const remoteSessionId of entry.sessions) {
      const session = sessionsById.get(remoteSessionId);
      if (!session || pendingSessionsByRequestId.get(session.requestId) === session) continue;
      session.state = "disconnected";
      session.sourceAvailability = "offline";
      options.onSessionClosed?.({ remoteSessionId, ...event });
    }
  }

  async function replaceDisconnectedSessions(
    entry: ConnectionEntry<TServices, TCapabilities>,
  ): Promise<void> {
    if (
      entry.disposed ||
      !entry.handle ||
      (entry.state !== "disconnected" && entry.state !== "online")
    )
      return;
    const transitionEpoch = entry.transitionEpoch;
    // The physical Source has already recovered; a logical replacement's failure belongs only to its workspace and must not
    // mark the committed siblings' shared transport back to disconnected.
    entry.state = "online";
    entriesByKey.set(entry.key, entry);
    const disconnectedSessions = listDisconnectedSessions(entry);
    let firstReplacementError: unknown;
    let hasReplacementError = false;
    for (const previous of disconnectedSessions) {
      if (
        entry.disposed ||
        entriesByKey.get(entry.key) !== entry ||
        entry.transitionEpoch !== transitionEpoch ||
        entry.state !== "online"
      ) {
        throw new WindowRemoteConnectionTransitionStaleError();
      }
      if (
        sessionsById.get(previous.remoteSessionId) !== previous ||
        previous.state !== "disconnected"
      ) {
        continue;
      }
      const current: LogicalSession<TServices, TCapabilities> = {
        ...previous,
        remoteSessionId: options.createId(),
        target: entry.target,
        generation: previous.generation + 1,
        state: "connecting",
        sourceAvailability: "offline",
        sourceServerId: options.resolveSourceServerId?.(entry.handle) ?? previous.sourceServerId,
        workspaceReady: Promise.resolve(),
        workspaceReadyState: "pending",
        cancelled: false,
        rejectCancellation: () => undefined,
        cancellation: new Promise<never>(() => undefined),
      };
      entry.recoveryReplacements = [{ previous, current }];
      entry.sessions.delete(previous.remoteSessionId);
      sessionsById.delete(previous.remoteSessionId);
      sessionsById.set(current.remoteSessionId, current);
      entry.sessions.add(current.remoteSessionId);
      try {
        await prepareWorkspaceRuntime(current);
        if (!isCurrentRecoveryReplacement(entry, current, transitionEpoch)) {
          throw new WindowRemoteConnectionTransitionStaleError();
        }
        const commit = (): boolean => {
          if (!isCurrentRecoveryReplacement(entry, current, transitionEpoch)) {
            return false;
          }
          current.state = "online";
          current.sourceAvailability = "online";
          // The current workspace's external owner is already committed; a later sibling failure must not roll back this generation.
          entry.recoveryReplacements = undefined;
          return true;
        };
        if (options.onSessionReconnected) {
          await options.onSessionReconnected({
            previous: toSessionSnapshot(previous),
            current: toSessionSnapshot(current),
            services: entry.handle.services,
            isCurrent: () => isCurrentRecoveryReplacement(entry, current, transitionEpoch),
            commit,
          });
        } else {
          commit();
        }
        if (
          sessionsById.get(current.remoteSessionId) !== current ||
          current.state !== "online" ||
          current.sourceAvailability !== "online" ||
          entry.recoveryReplacements !== undefined
        ) {
          throw new WindowRemoteConnectionTransitionStaleError();
        }
      } catch (error) {
        rollbackRecoveryReplacements(entry);
        if (
          sessionsById.get(current.remoteSessionId) === current &&
          current.state === "online" &&
          current.sourceAvailability === "online" &&
          entry.recoveryReplacements === undefined
        ) {
          // commit is an irreversible boundary; a bypass log/notification exception after committing can only be reported, never push the already-published
          // generation back onto the rollback path.
          options.onSessionReconnectError?.(error);
          continue;
        }
        if (
          error instanceof WindowRemoteConnectionTransitionStaleError ||
          entry.disposed ||
          entriesByKey.get(entry.key) !== entry ||
          entry.transitionEpoch !== transitionEpoch ||
          entry.state !== "online"
        ) {
          throw new WindowRemoteConnectionTransitionStaleError();
        }
        // One workspace's replacement failure must not block later siblings on the same Source; keep committing the
        // remaining workspaces, and schedule the next retry round only for owners still disconnected at the end.
        if (!hasReplacementError) firstReplacementError = error;
        hasReplacementError = true;
      }
    }
    if (hasReplacementError) throw firstReplacementError;
    completeRecovery(entry);
  }

  function scheduleLogicalReplacementRetry(
    entry: ConnectionEntry<TServices, TCapabilities>,
    attempt: number,
    error: unknown,
  ): void {
    const delay = logicalReplacementRetryDelaysMs[attempt];
    if (entry.disposed || entry.state !== "online" || listDisconnectedSessions(entry).length === 0)
      return;
    if (delay === undefined) {
      const terminalError = error instanceof Error ? error : new Error(String(error));
      for (const session of listDisconnectedSessions(entry)) {
        options.onSessionClosed?.({
          remoteSessionId: session.remoteSessionId,
          exitCode: null,
          signal: null,
          recoverable: false,
          error: terminalError.message,
          ...("code" in terminalError && typeof terminalError.code === "string"
            ? { reasonCode: terminalError.code }
            : {}),
          ...("retryable" in terminalError && typeof terminalError.retryable === "boolean"
            ? { retryable: terminalError.retryable }
            : {}),
        });
      }
      // Exhausting the logical replacement budget must not pollute a still-online Source entry; a waiting manual join
      // keeps using the recovered transport, and its own workspace admission decides the result.
      completeRecovery(entry);
      return;
    }
    if (entry.replacementRetryTimer) clearTimeout(entry.replacementRetryTimer);
    const retryEpoch = entry.transitionEpoch;
    entry.replacementRetryTimer = setTimeout(() => {
      // A late callback belongs only to the transport that was still online when it was scheduled; validate first, so a new epoch's timer is not removed.
      if (entry.state !== "online" || entry.transitionEpoch !== retryEpoch) return;
      entry.replacementRetryTimer = undefined;
      handleConnectionReconnected(entry, attempt + 1);
    }, delay);
  }

  function handleConnectionReconnected(
    entry: ConnectionEntry<TServices, TCapabilities>,
    attempt = 0,
  ): void {
    if (
      entry.reconnectFlight ||
      entry.disposed ||
      (entry.state !== "disconnected" && entry.state !== "online")
    )
      return;
    const currentOwner = entriesByKey.get(entry.key);
    if (currentOwner && currentOwner !== entry) {
      // Why: an automatic retry and a user's manual reconnect may share the Manager's new connection. A late old entry
      // used to unconditionally set itself back onto the connection key, creating two online logical sessions that disposed each other.
      // When the connection key already has a new owner, the old recovery flight must be invalidated and left for the Host to clean up the offline session.
      void disposeSupersededEntryTransport(entry);
      return;
    }
    if (entry.closePhase === "terminal") {
      // After a new physical connection arrives, an old terminal failure must not pollute the new line's join; wait on the new barrier until the hand-back completes.
      entry.closePhase = "recovering";
      beginRecovery(entry);
    }
    let shouldRetry = false;
    let retryError: unknown;
    const flight = replaceDisconnectedSessions(entry)
      .catch((error) => {
        options.onSessionReconnectError?.(error);
        shouldRetry =
          !(error instanceof WindowRemoteConnectionTransitionStaleError) &&
          listDisconnectedSessions(entry).length > 0;
        retryError = error;
      })
      .finally(() => {
        if (entry.reconnectFlight === flight) entry.reconnectFlight = undefined;
        if (shouldRetry) scheduleLogicalReplacementRetry(entry, attempt, retryError);
      });
    entry.reconnectFlight = flight;
  }

  function createEntry(params: {
    key: string;
    membershipIntent?: "add" | "retain";
    existingSourceServerId?: string;
    target: RemoteTarget;
    remoteAssets: WindowRemoteAssetDirs;
    confirmSourceServerInstall?: boolean;
  }): ConnectionEntry<TServices, TCapabilities> {
    const abortController = new AbortController();
    const entry: ConnectionEntry<TServices, TCapabilities> = {
      key: params.key,
      target: params.target,
      state: "connecting" as const,
      abortController,
      sessions: new Set<string>(),
      ready: Promise.resolve(undefined as never),
      disposed: false,
      transitionEpoch: 0,
      closePhase: "none",
      idleReason: "wsl-host-idle",
      workspaceKeys: new Set(),
      runningTaskCountByWorkspaceKey: new Map(),
      workspaceRuntimeByKey: new Map(),
    };
    entry.ready = options
      .connect({
        target: params.target,
        membershipIntent: params.membershipIntent,
        existingSourceServerId: params.existingSourceServerId,
        remoteAssets: params.remoteAssets,
        signal: abortController.signal,
        ...(params.confirmSourceServerInstall ? { confirmSourceServerInstall: true } : {}),
      })
      .then(async (handle) => {
        // The close may arrive before the uninterruptible handshake returns; when disposePromise already completed, the late socket must still be released.
        if (entry.disposed) {
          await handle.dispose();
          return handle;
        }
        entry.handle = handle;
        if (entry.disposed || (entry.sessions.size === 0 && !shouldKeepConnectionAlive(entry))) {
          // Reason for the fix: the underlying SSH/WSL connector may be unable to interrupt authentication or deployment.
          // After the last logical owner cancels, a late success must be released immediately and must not resurrect the old connection.
          await disposeEntry(entry);
          return handle;
        }
        const sourceServerId = options.resolveSourceServerId?.(handle);
        if (params.existingSourceServerId && sourceServerId !== params.existingSourceServerId) {
          await disposeEntry(entry);
          throw new WindowRemoteConnectionUnavailableError(params.existingSourceServerId);
        }
        const sourceOwner = sourceServerId
          ? await promoteOrJoinSourceOwner(entry, handle, sourceServerId)
          : entry;
        if (sourceOwner !== entry) return handle;
        entry.target = handle.reusedConnectionTarget ?? entry.target;
        entry.state = "online";
        subscribeEntryHandle(entry, handle);
        options.onConnectionChanged?.();
        for (const remoteSessionId of entry.sessions) {
          const session = sessionsById.get(remoteSessionId);
          if (!session || session.cancelled) {
            continue;
          }
          session.target = entry.target;
          session.state = "online";
          session.sourceAvailability = "online";
          if (sourceServerId) {
            applyStableWorkspaceIdentity(session, sourceServerId);
          }
        }
        return handle;
      })
      .catch((error) => {
        entry.state = "failed";
        removeEntryOwners(entry);
        options.onConnectionChanged?.();
        for (const remoteSessionId of Array.from(entry.sessions)) {
          const session = sessionsById.get(remoteSessionId);
          if (!session) {
            continue;
          }
          session.state = "failed";
          session.sourceAvailability = "offline";
          sessionsById.delete(remoteSessionId);
          pendingSessionsByRequestId.delete(session.requestId);
        }
        entry.sessions.clear();
        throw error;
      });
    entriesByKey.set(entry.key, entry);
    options.onConnectionChanged?.();
    return entry;
  }

  function resolveEntry(params: {
    key: string;
    membershipIntent?: "add" | "retain";
    existingSourceServerId?: string;
    target: RemoteTarget;
    remoteAssets: WindowRemoteAssetDirs;
    confirmSourceServerInstall?: boolean;
  }): ConnectionEntry<TServices, TCapabilities> {
    const existing = entriesByKey.get(params.key);
    if (
      existing &&
      !existing.disposed &&
      !existing.abortController.signal.aborted &&
      (existing.state !== "disconnected" ||
        (existing.closePhase === "recovering" && shouldKeepConnectionAlive(existing)))
    ) {
      clearIdleTimer(existing);
      return existing;
    }
    const created = createEntry(params);
    if (existing && existing !== created) {
      // Why: after a terminal entry was overwritten by a new owner, it kept the Manager close/reconnect subscriptions,
      // leaking one wrapper generation per manual reconnect. The physical Source is still held by the Manager; only the wrapper is reclaimed.
      void disposeSupersededEntryTransport(existing);
    }
    return created;
  }

  async function connect(
    params: {
      requestId: string;
      target: RemoteTarget;
      remoteAssets: WindowRemoteAssetDirs;
      workspacePath?: string;
      workspaceIdentity?: string;
      workspacePurpose?: WorkspacePurpose;
      confirmSourceServerInstall?: boolean;
    },
    admission?: {
      entry: ConnectionEntry<TServices, TCapabilities>;
      services: TServices;
      assertCurrent(): Promise<void>;
    },
  ): Promise<WindowHostRemoteWorkspaceDescriptor> {
    if (disposed) {
      throw new Error("The remote connection registry of the window Host was released");
    }
    if (pendingSessionsByRequestId.has(params.requestId)) {
      throw new Error(`Duplicate remote connection requestId, requestId=${params.requestId}`);
    }

    const remoteSessionId = options.createId();
    const key = buildConnectionKey(params.target);
    const previousEntry = entriesByKey.get(key);
    const initialEntry =
      admission?.entry ??
      resolveEntry({
        key,
        target: params.target,
        remoteAssets: params.remoteAssets,
        ...(params.confirmSourceServerInstall ? { confirmSourceServerInstall: true } : {}),
      });
    let reusedConnectionTarget =
      initialEntry.state === "online" ? stripRemoteTargetSecrets(initialEntry.target) : undefined;
    let rejectCancellation!: (error: WindowRemoteConnectCancelledError) => void;
    const cancellation = new Promise<never>((_resolve, reject) => {
      rejectCancellation = reject;
    });
    const sourceServerId = initialEntry.handle
      ? options.resolveSourceServerId?.(initialEntry.handle)
      : undefined;
    // Reusing an already-online Host triggers no handshake callback, but the stable workspace identity must still be bound first.
    const workspaceIdentity =
      sourceServerId && params.workspacePath
        ? buildServerRemoteWorkspaceIdentity({
            serverId: sourceServerId,
            workspacePath: params.workspacePath,
          })
        : params.workspaceIdentity;
    const session: LogicalSession<TServices, TCapabilities> = {
      ...(sourceServerId ? { sourceServerId } : {}),
      remoteSessionId,
      requestId: params.requestId,
      target: initialEntry.target,
      ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      ...(params.workspacePurpose ? { workspacePurpose: params.workspacePurpose } : {}),
      ...(params.workspaceIdentity ? { legacyWorkspaceIdentity: params.workspaceIdentity } : {}),
      generation: 1,
      state: initialEntry.state === "online" ? "online" : "connecting",
      sourceAvailability: initialEntry.state === "online" ? "online" : "offline",
      entry: initialEntry,
      workspaceReady: Promise.resolve(),
      workspaceReadyState: "pending",
      cancelled: false,
      rejectCancellation,
      cancellation,
    };
    initialEntry.sessions.add(remoteSessionId);
    if (sourceServerId) {
      // Why: when the entry was already online, connect could get sourceServerId directly but did not normalize the identity to remote:server:* the way
      // handshake-online, Source owner handover, and bindWorkspaceContext do. When the Renderer manually reconnects an unrotated
      // legacy entry, or the Host fills in a route identity for a context-less connect, owner dedup compares by the raw value,
      // which never matches, publishing a second online logical session for the same workspace and returning the legacy identity
      // as authoritative; the later bind then rewrites it to stable, leaving two sessions with the same key and findSessionForWorkspace ambiguous.
      applyStableWorkspaceIdentity(session, sourceServerId);
    }
    if (!session.workspaceKey) {
      const initialWorkspaceKey = params.workspaceIdentity?.trim() || params.workspacePath;
      if (initialWorkspaceKey) {
        initialEntry.workspaceKeys.add(initialWorkspaceKey);
        session.workspaceKey = initialWorkspaceKey;
      }
    }
    sessionsById.set(remoteSessionId, session);
    pendingSessionsByRequestId.set(params.requestId, session);
    const preparationController = new AbortController();

    try {
      const initialTransitionEpoch = initialEntry.transitionEpoch;
      const readyHandle = await Promise.race([initialEntry.ready, cancellation]);
      reusedConnectionTarget ??= readyHandle.reusedConnectionTarget;
      // Joining someone else's connecting entry also does not use this call's credentials; project the result by the final owner's actual target.
      if (previousEntry === initialEntry) {
        reusedConnectionTarget = stripRemoteTargetSecrets(session.entry.target);
      }
      const entry = session.entry;
      const transitionEpoch =
        entry === initialEntry ? initialTransitionEpoch : entry.transitionEpoch;
      if (entry.recoveryFailure) throw entry.recoveryFailure;
      if (entry.recoveryReady) {
        await Promise.race([entry.recoveryReady, cancellation]);
      }
      if (entry.recoveryFailure) throw entry.recoveryFailure;
      await Promise.race([
        prepareWorkspaceRuntime(session, preparationController.signal),
        cancellation,
      ]);
      if (admission) await Promise.race([admission.assertCurrent(), cancellation]);
      if (
        session.cancelled ||
        sessionsById.get(remoteSessionId) !== session ||
        entry.disposed ||
        entriesByKey.get(entry.key) !== entry ||
        entry.transitionEpoch !== transitionEpoch ||
        entry.state !== "online" ||
        (admission && entry.handle?.services !== admission.services)
      ) {
        if (!session.cancelled && sessionsById.get(remoteSessionId) === session) {
          throw new WindowRemoteConnectionUnavailableError(remoteSessionId);
        }
        throw new WindowRemoteConnectCancelledError();
      }
      const existingWorkspaceOwner =
        session.workspaceKey && session.workspacePath && session.workspaceIdentity
          ? Array.from(sessionsById.values()).find(
              (candidate) =>
                candidate !== session &&
                // Root cause: the Manager already reuses the physical connection by sourceServerId, but the Registry used to look up the workspace owner only
                // within the same-route entry. After different Profiles handshake onto the same Source,
                // they must converge by stable Source identity; an unrecognized Source still only allows same-entry reuse.
                (candidate.entry === entry ||
                  (session.sourceServerId !== undefined &&
                    candidate.sourceServerId === session.sourceServerId)) &&
                candidate.workspaceKey === session.workspaceKey &&
                candidate.workspacePath === session.workspacePath &&
                candidate.workspaceIdentity === session.workspaceIdentity &&
                candidate.state === "online" &&
                candidate.sourceAvailability === "online" &&
                // Why: entry-online used to mark the logical session online first, while workspace identity
                // preparation might still be running. join may only reuse an owner whose scoped services are already safe to expose.
                candidate.workspaceReadyState === "ready",
            )
          : undefined;
      if (existingWorkspaceOwner) {
        // Why: the recovery replacement and a Bot/manual join used to each create an online logical
        // session. When the workspace owner has already recovered, the join caller reuses the single owner and publishes no second session.
        sessionsById.delete(remoteSessionId);
        entry.sessions.delete(remoteSessionId);
        if (existingWorkspaceOwner.entry !== entry && entry.sessions.size === 0) {
          // The provisional wrapper created by a different Profile has lost its last logical owner; only the
          // wrapper/Manager subscriptions are reclaimed, and handle.dispose does not drop the Manager-held physical Source connection.
          await disposeEntry(entry);
        }
        return {
          ...(existingWorkspaceOwner.sourceServerId
            ? { sourceServerId: existingWorkspaceOwner.sourceServerId }
            : {}),
          ...(reusedConnectionTarget ? { reusedConnectionTarget } : {}),
          remoteSessionId: existingWorkspaceOwner.remoteSessionId,
          target: stripRemoteTargetSecrets(existingWorkspaceOwner.target),
          workspacePath: existingWorkspaceOwner.workspacePath,
          workspaceIdentity: existingWorkspaceOwner.workspaceIdentity,
          ...(existingWorkspaceOwner.workspacePurpose
            ? { workspacePurpose: existingWorkspaceOwner.workspacePurpose }
            : {}),
          generation: existingWorkspaceOwner.generation,
        };
      }
      session.state = "online";
      session.sourceAvailability = "online";
      return {
        ...(reusedConnectionTarget ? { reusedConnectionTarget } : {}),
        ...(session.sourceServerId ? { sourceServerId: session.sourceServerId } : {}),
        remoteSessionId,
        target: stripRemoteTargetSecrets(session.target),
        ...(session.workspacePath ? { workspacePath: session.workspacePath } : {}),
        ...(session.workspaceIdentity ? { workspaceIdentity: session.workspaceIdentity } : {}),
        ...(session.workspacePurpose ? { workspacePurpose: session.workspacePurpose } : {}),
        generation: session.generation,
      };
    } catch (error) {
      const entry = session.entry;
      if (sessionsById.get(remoteSessionId) === session) {
        sessionsById.delete(remoteSessionId);
        entry.sessions.delete(remoteSessionId);
        session.state = "failed";
        session.sourceAvailability = "offline";
        if (
          entry.sessions.size === 0 &&
          !shouldKeepConnectionAlive(entry) &&
          (entry.target.kind === "docker" || entry.target.kind === "server")
        ) {
          await disposeEntry(entry);
        }
      }
      throw error;
    } finally {
      // After the logical caller cancels or has ended, a late remote stat must not enter identity binding; the signal belongs only
      // to this preparation and must not abort the physical connection shared by other workspaces of the same Source.
      preparationController.abort();
      if (pendingSessionsByRequestId.get(params.requestId) === session) {
        pendingSessionsByRequestId.delete(params.requestId);
      }
    }
  }

  function cancelConnect(requestId: string): void {
    const session = pendingSessionsByRequestId.get(requestId);
    if (!session || session.cancelled) {
      return;
    }
    session.cancelled = true;
    pendingSessionsByRequestId.delete(requestId);
    sessionsById.delete(session.remoteSessionId);
    session.entry.sessions.delete(session.remoteSessionId);
    const workspaceRelease = requestWorkspaceRelease({
      entry: session.entry,
      remoteSessionId: session.remoteSessionId,
      workspaceKey: session.workspaceKey,
      workspaceGeneration: session.workspaceGeneration,
    });
    void workspaceRelease?.catch(() => undefined);
    session.rejectCancellation(new WindowRemoteConnectCancelledError());
    if (session.entry.sessions.size === 0) {
      if (session.entry.target.kind === "ssh" && session.entry.state === "connecting") {
        // Root cause: after the last waiter canceled, the old entry stayed in the reuse table as connecting; an immediate reconnect would
        // keep waiting on the already-aborted readiness and reuse the previous credentials. Retire the old entry by object identity first,
        // then trigger the underlying cancel; a late old completion must not delete or resurrect the new connection of the same key.
        if (entriesByKey.get(session.entry.key) === session.entry) {
          entriesByKey.delete(session.entry.key);
        }
        session.entry.state = "closing";
        session.entry.abortController.abort();
      } else if (
        (session.entry.target.kind === "docker" || session.entry.target.kind === "server") &&
        session.entry.state === "connecting"
      ) {
        // Root cause: Docker/Server pending transports cannot be interrupted by a logical cancel, but they also must not keep
        // occupying the connection key, or the next dedicated connect would wrongly reuse an old flight that no longer has a waiter.
        if (entriesByKey.get(session.entry.key) === session.entry) {
          entriesByKey.delete(session.entry.key);
        }
      } else if (shouldKeepConnectionAlive(session.entry)) {
        // A Managed Source's physical connection belongs to the Manager; the registry handle only holds the logical wrapper/subscriptions.
        void disposeEntry(session.entry);
      } else if (session.entry.target.kind === "wsl" && session.entry.state === "online") {
        scheduleWslIdleDispose(session.entry, "cancelled-logical-connect");
      } else if (session.entry.target.kind === "ssh" && session.entry.state === "online") {
        // A ready SSH connection is a window cache; canceling one logical attach must not destroy the reusable connection
        // of later workspaces too; it is released uniformly at real window Host shutdown.
        clearIdleTimer(session.entry);
      } else if (session.entry.handle) {
        void disposeEntry(session.entry);
      }
    }
  }

  function bindWorkspaceContext(params: {
    remoteSessionId: string;
    workspacePath: string;
    workspaceIdentity: string;
    workspacePurpose?: WorkspacePurpose;
    legacyWorkspaceIdentity?: string;
    signal?: AbortSignal;
  }): Promise<void> {
    const session = sessionsById.get(params.remoteSessionId);
    if (!session) {
      throw new Error(`Remote logical session not found, remoteSessionId=${params.remoteSessionId}`);
    }
    const previousOwnership = {
      entry: session.entry,
      remoteSessionId: session.remoteSessionId,
      workspaceKey: session.workspaceKey,
      workspaceGeneration: session.workspaceGeneration,
    };
    const previousSession = {
      workspacePath: session.workspacePath,
      legacyWorkspaceIdentity: session.legacyWorkspaceIdentity,
      workspaceIdentity: session.workspaceIdentity,
      workspacePurpose: session.workspacePurpose,
      generation: session.generation,
      workspaceKey: session.workspaceKey,
      workspaceGeneration: session.workspaceGeneration,
      workspaceReady: session.workspaceReady,
      workspaceReadyState: session.workspaceReadyState,
    };
    session.workspacePath = params.workspacePath;
    session.legacyWorkspaceIdentity = params.legacyWorkspaceIdentity ?? params.workspaceIdentity;
    session.workspaceIdentity = session.sourceServerId
      ? buildServerRemoteWorkspaceIdentity({
          serverId: session.sourceServerId,
          workspacePath: params.workspacePath,
        })
      : params.workspaceIdentity;
    session.workspacePurpose = params.workspacePurpose ?? session.workspacePurpose;
    session.generation += 1;
    // Why: a managed Source replaces the route identity in params with the stable identity,
    // so if workspaceKey still took its value from the original params, the session would hold two identity sources at once.
    session.workspaceKey = session.workspaceIdentity.trim() || params.workspacePath;
    session.entry.workspaceKeys.add(session.workspaceKey);
    const nextWorkspaceKey = session.workspaceKey;
    const ready = prepareWorkspaceRuntime(session, params.signal);
    return ready.then(
      () => {
        if (previousOwnership.workspaceKey !== nextWorkspaceKey) {
          const release = requestWorkspaceRelease(previousOwnership);
          void release?.catch(() => undefined);
        }
      },
      (error) => {
        const failedOwnership = {
          entry: session.entry,
          remoteSessionId: session.remoteSessionId,
          workspaceKey: nextWorkspaceKey,
          workspaceGeneration: session.workspaceGeneration,
        };
        session.workspacePath = previousSession.workspacePath;
        session.legacyWorkspaceIdentity = previousSession.legacyWorkspaceIdentity;
        session.workspaceIdentity = previousSession.workspaceIdentity;
        session.workspacePurpose = previousSession.workspacePurpose;
        session.generation = previousSession.generation;
        session.workspaceKey = previousSession.workspaceKey;
        session.workspaceGeneration = previousSession.workspaceGeneration;
        session.workspaceReady = previousSession.workspaceReady;
        session.workspaceReadyState = previousSession.workspaceReadyState;
        if (
          nextWorkspaceKey &&
          !Array.from(sessionsById.values()).some(
            (candidate) => candidate !== session && candidate.workspaceKey === nextWorkspaceKey,
          )
        ) {
          session.entry.workspaceKeys.delete(nextWorkspaceKey);
        }
        const release = requestWorkspaceRelease(failedOwnership);
        void release?.catch(() => undefined);
        throw error;
      },
    );
  }

  function resolveScopedHandle(
    scope: WindowHostAttachmentScope,
  ): WindowRemoteConnectionHandle<TServices, TCapabilities> {
    if (scope.kind !== "remote") {
      throw new Error("The remote connection registry cannot resolve a local attachment scope");
    }
    const session = sessionsById.get(scope.remoteSessionId);
    if (!session) {
      throw new WindowRemoteConnectionUnavailableError(scope.remoteSessionId);
    }
    if (
      session.workspacePath !== scope.workspacePath ||
      session.workspaceIdentity !== scope.workspaceIdentity
    ) {
      throw new Error(
        `The remote attachment scope does not match the logical session, remoteSessionId=${scope.remoteSessionId}`,
      );
    }
    if (
      session.state !== "online" ||
      session.sourceAvailability !== "online" ||
      session.workspaceReadyState !== "ready" ||
      !session.entry.handle
    ) {
      throw new WindowRemoteConnectionUnavailableError(scope.remoteSessionId);
    }
    return session.entry.handle;
  }

  function resolveScopedServices(scope: WindowHostAttachmentScope): TServices {
    return resolveScopedHandle(scope).services;
  }

  function resolveScopedCapabilities(scope: WindowHostAttachmentScope): TCapabilities | undefined {
    return resolveScopedHandle(scope).capabilities;
  }

  async function disposeSession(remoteSessionId: string): Promise<void> {
    const session = sessionsById.get(remoteSessionId);
    if (!session) {
      return;
    }
    sessionsById.delete(remoteSessionId);
    pendingSessionsByRequestId.delete(session.requestId);
    session.entry.sessions.delete(remoteSessionId);
    const workspaceRelease = requestWorkspaceRelease({
      entry: session.entry,
      remoteSessionId,
      workspaceKey: session.workspaceKey,
      workspaceGeneration: session.workspaceGeneration,
    });
    if (session.entry.sessions.size === 0) {
      if (shouldKeepConnectionAlive(session.entry)) {
        // Why: "physical Source resident" was mistaken for "logical wrapper resident", so after the last tab closed,
        // close/reconnect subscriptions would remain forever. handle.dispose does not drop the Manager's physical connection.
        await disposeEntry(session.entry);
      } else if (session.entry.target.kind === "wsl" && session.entry.state === "online") {
        scheduleWslIdleDispose(session.entry, "last-logical-session-disposed");
      } else if (session.entry.target.kind === "ssh" && session.entry.state === "online") {
        // R1 only migrates the SSH pool's owner: the ready connection stays a window-scoped cache,
        // and clearing the logical session does not mean the connection exits; it is released uniformly at real window Host shutdown.
        clearIdleTimer(session.entry);
      } else {
        await disposeEntry(session.entry);
      }
    }
    await workspaceRelease?.catch(() => undefined);
  }

  function getOnlineSource(sourceServerId: string) {
    const entry = entriesBySourceServerId.get(sourceServerId);
    return entry && !entry.disposed && entry.state === "online" ? entry.handle : undefined;
  }

  return {
    async connectSource(params: {
      target: RemoteTarget;
      remoteAssets: WindowRemoteAssetDirs;
      membershipIntent?: "add" | "retain";
      existingSourceServerId?: string;
    }) {
      if (disposed) throw new WindowRemoteConnectCancelledError();
      if (params.existingSourceServerId) {
        const current = getOnlineSource(params.existingSourceServerId);
        if (current) return { sourceServerId: params.existingSourceServerId, handle: current };
      }
      const entry = resolveEntry({ ...params, key: buildConnectionKey(params.target) });
      await entry.ready;
      const owner = entry.sourceServerId
        ? entriesBySourceServerId.get(entry.sourceServerId)
        : entry;
      if (
        !owner ||
        owner.disposed ||
        owner.state !== "online" ||
        !owner.sourceServerId ||
        !owner.handle
      )
        throw new WindowRemoteConnectionUnavailableError("host-connection");
      return { sourceServerId: owner.sourceServerId, handle: owner.handle };
    },
    getOnlineSource,
    listConnections() {
      return Array.from(new Set(entriesByKey.values()), (entry) => ({
        sourceServerId: entry.sourceServerId,
        target: stripRemoteTargetSecrets(entry.target),
        state: entry.state,
      }));
    },
    connect: (params: Parameters<typeof connect>[0]) => connect(params),
    async openWorkspaceOnSource(params: {
      requestId: string;
      sourceServerId: string;
      workspacePath: string;
      workspaceIdentity?: string;
      workspacePurpose?: WorkspacePurpose;
      assertCurrent(): Promise<void>;
    }): Promise<WindowHostRemoteWorkspaceDescriptor> {
      const entry = entriesBySourceServerId.get(params.sourceServerId);
      // Phone project navigation only takes already-online connections; it does not go through resolveEntry/connector and does not wait for background recovery.
      if (!entry || entry.disposed || entry.state !== "online" || !entry.handle)
        throw new WindowRemoteConnectionUnavailableError(params.sourceServerId);
      return connect(
        { ...params, target: entry.target, remoteAssets: {} },
        {
          entry,
          services: entry.handle.services,
          assertCurrent: params.assertCurrent,
        },
      );
    },
    cancelConnect,
    bindWorkspaceContext,
    resolveScopedServices,
    resolveScopedCapabilities,
    getSession(remoteSessionId: string): WindowRemoteLogicalSessionSnapshot | null {
      const session = sessionsById.get(remoteSessionId);
      return session ? toSessionSnapshot(session) : null;
    },
    listSessions(): WindowRemoteLogicalSessionSnapshot[] {
      return Array.from(sessionsById.values(), toSessionSnapshot);
    },
    /**
     * Ready, unreleased connections (deduped by connection; multiple logical sessions on the same SSH connection appear only once).
     * Used to broadcast window-level facts to every remote Host, e.g. the dynamic workflow user choice (launch.md "The user's choice").
     */
    listReadyConnections(): Array<{ target: RemoteTarget; services: TServices }> {
      return Array.from(entriesByKey.values()).flatMap((entry) =>
        entry.handle && !entry.disposed
          ? [{ target: entry.target, services: entry.handle.services }]
          : [],
      );
    },
    findSessionForWorkspace(params: {
      workspacePath: string;
      workspaceIdentity?: string;
    }): WindowRemoteLogicalSessionSnapshot | null {
      const matches = Array.from(sessionsById.values()).filter(
        (session) =>
          session.workspacePath === params.workspacePath &&
          session.workspaceIdentity === params.workspaceIdentity,
      );
      const onlineMatches = matches.filter(
        (session) => session.state === "online" && session.sourceAvailability === "online",
      );
      if (onlineMatches.length > 1 || (onlineMatches.length === 0 && matches.length > 1)) {
        throw new Error(
          `The remote workspace scope matches more than one logical session, workspacePath=${params.workspacePath}`,
        );
      }
      const match = onlineMatches[0] ?? matches[0];
      return match ? toSessionSnapshot(match) : null;
    },
    getStats(): { connectionCount: number; logicalSessionCount: number } {
      return {
        connectionCount: new Set(entriesByKey.values()).size,
        logicalSessionCount: sessionsById.size,
      };
    },
    setWorkspaceRunningTaskCount(params: {
      workspacePath: string;
      workspaceIdentity?: string;
      runningTaskCount: number;
    }): void {
      const workspaceKey = params.workspaceIdentity?.trim() || params.workspacePath;
      // The same Source entry may be referenced by multiple route aliases; workspace lifecycle side effects run only once.
      for (const entry of new Set(entriesByKey.values())) {
        if (entry.target.kind !== "wsl" || !entry.workspaceKeys.has(workspaceKey)) {
          continue;
        }
        if (params.runningTaskCount > 0) {
          entry.runningTaskCountByWorkspaceKey.set(workspaceKey, params.runningTaskCount);
          clearIdleTimer(entry);
        } else {
          entry.runningTaskCountByWorkspaceKey.delete(workspaceKey);
          const state = entry.workspaceRuntimeByKey.get(workspaceKey);
          if (state?.pendingReleaseGeneration) {
            void startWorkspaceRelease(
              entry,
              workspaceKey,
              state,
              state.pendingReleaseGeneration,
            )?.catch(() => undefined);
          }
          scheduleWslIdleDispose(entry, entry.idleReason);
        }
      }
    },
    async waitForScopedServices(scope: WindowHostAttachmentScope): Promise<TServices> {
      if (scope.kind !== "remote") {
        throw new Error("The remote connection registry cannot resolve a local attachment scope");
      }
      const session = sessionsById.get(scope.remoteSessionId);
      if (!session) {
        throw new WindowRemoteConnectionUnavailableError(scope.remoteSessionId);
      }
      await session.workspaceReady;
      return resolveScopedServices(scope);
    },
    disposeSession,
    async dispose(): Promise<void> {
      if (disposePromise) {
        return disposePromise;
      }
      disposed = true;
      for (const requestId of Array.from(pendingSessionsByRequestId.keys())) {
        cancelConnect(requestId);
      }
      const entries = new Set(Array.from(sessionsById.values(), (session) => session.entry));
      for (const entry of entriesByKey.values()) {
        entries.add(entry);
      }
      sessionsById.clear();
      pendingSessionsByRequestId.clear();
      disposePromise = Promise.all(Array.from(entries, disposeEntry)).then(() => undefined);
      return disposePromise;
    },
  };
}
