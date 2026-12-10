import {
  sourceServerRunningTasksSchema,
  type SourceServerRunningTask,
  type SourceServerRunningTasksResult,
} from "@spark/shared";
/* eslint-disable max-lines -- the Source connection state machine, retry, update, and per-connection coalescing must share one generation state. */
import { SourceServerOperationLogs } from "./sourceServerOperationLogs.js";
import { Emitter, type Event } from "@spark/rpc";
import type {
  ConnectionProfile,
  RemoteTarget,
  ServerRemoteInfo,
  CompatibilityManifest,
  SourceServerArtifactPolicy,
  SourceServerConnectionStateSnapshot,
} from "@spark/shared";
import {
  SOURCE_SERVER_INSTALL_REQUIRED_ERROR_CODE,
  SOURCE_SERVER_IDENTITY_CHANGE_PENDING_ERROR_CODE,
  SOURCE_SERVER_UPGRADE_REQUIRED_ERROR_CODE,
  SOURCE_SERVER_UPDATE_IN_PROGRESS_ERROR_CODE,
  REMOTE_RECOVERY_BUDGET_EXHAUSTED_ERROR_CODE,
  SPARK_COMPATIBILITY_MANIFEST,
  compareCompatibilityVersions,
  evaluateSourceServerCompatibility,
  isPublicSparkErrorCode,
  normalizeRemoteConnectionError,
  stripRemoteTargetSecrets,
} from "@spark/shared";
import type { IServiceAccessor } from "@spark/services";
import {
  createSourceServerTransportAdapter,
  readServerCommandResult,
  type ServerReleaseAsset,
  type SourceServerFileTransfer,
  type SourceServerIngressInfo,
  type SourceServerTransportAdapter,
  type TransportContext,
} from "@spark/server/source-server";
import {
  connectServerRemoteOverDuplex,
  type ServerRemoteConnection,
  type ServerRemoteDuplexConnectionOptions,
} from "./serverRemoteConnection.js";
import type { SourceServerDirectory } from "./sourceServerDirectory.js";
import { isSourceServerAutomaticRecoveryTerminalState } from "./sourceServerRecoveryPolicy.js";

export type {
  SourceServerConnectionState,
  SourceServerConnectionStateSnapshot,
} from "@spark/shared";

export interface ManagedSourceServerConnection {
  /** The actual redacted target when this call reused a physical connection; not written into the online owner. */
  reusedConnectionTarget?: RemoteTarget;
  sourceServerId: string;
  profileId: string;
  serverInfo: ServerRemoteInfo;
  services: IServiceAccessor;
}

/** Device-level lifecycle operations that make the remote drop the connection on purpose. */
type LifecycleOperationKind = "update" | "stop" | "restart";

/**
 * Lifecycle operations that make an online connection close of the same Source an "expected disconnect": update and restart, with reconnect taking over when done.
 * Stop deletes the recovery intent and releases the connection before executing the remote command, so it is not in this class.
 */
type ExpectedDisconnectOperationKind = Exclude<LifecycleOperationKind, "stop">;

export type SourceServerConnectionInvalidatedEvent =
  | {
      sourceServerId: string;
      /** Updating or restarting the remote service invalidates online connections; both are recoverable, and reconnect takes over when done. */
      reason: ExpectedDisconnectOperationKind;
    }
  | {
      sourceServerId: string;
      reason: "profile-removed";
      recoverable: false;
    };

export class SourceServerInstallRequiredError extends Error {
  public readonly code = SOURCE_SERVER_INSTALL_REQUIRED_ERROR_CODE;
  public readonly retryable = false;
  public constructor(public readonly profileId: string) {
    super("Source Server installation requires explicit user confirmation");
    this.name = "SourceServerInstallRequiredError";
  }
}

export class SourceServerUpgradeRequiredError extends Error {
  public readonly code = SOURCE_SERVER_UPGRADE_REQUIRED_ERROR_CODE;
  public readonly retryable = false;
  public constructor(
    public readonly profileId: string,
    public readonly upgradeTarget: "controller" | "server",
    public readonly currentVersion: string,
    public readonly minimumVersion: string,
    public readonly reason: "compatibility" | "development-archive" = "compatibility",
  ) {
    super(
      reason === "development-archive"
        ? `Source Server ${currentVersion} release archive differs from the current development build and must be updated`
        : upgradeTarget === "server"
          ? `Source Server ${currentVersion} must be upgraded to at least ${minimumVersion}`
          : `Spark Desktop ${currentVersion} must be upgraded to at least ${minimumVersion}`,
    );
    this.name = "SourceServerUpgradeRequiredError";
  }
}

export class SourceServerIdentityChangePendingError extends Error {
  public readonly code = SOURCE_SERVER_IDENTITY_CHANGE_PENDING_ERROR_CODE;
  public readonly retryable = false;
  public constructor(
    public readonly profileId: string,
    public readonly pendingSourceServerId: string,
  ) {
    super("Source Server identity changed after reinstall and requires confirmation");
    this.name = "SourceServerIdentityChangePendingError";
  }
}

class SourceServerExplicitDisconnectError extends Error {
  public readonly code = "remote-connection-canceled";
  public constructor(public readonly sourceServerId: string) {
    super(`Source Server explicitly disconnected: ${sourceServerId}`);
    this.name = "SourceServerExplicitDisconnectError";
  }
}

class SourceServerProfileRemovedError extends Error {
  public constructor(public readonly profileId: string) {
    super(`Connection Profile removed: ${profileId}`);
    this.name = "SourceServerProfileRemovedError";
  }
}

/**
 * The same device already has a stop, restart, or update in flight, or the same Profile already has an update (R3 section 8.4.5 mutex matrix); not a public error code,
 * the UI shows it with the management error copy. `subject` is only for logs, e.g. `Source Server <id>`, `Profile <id>`.
 */
class SourceServerLifecycleOperationInProgressError extends Error {
  public readonly code = "source-server-operation-in-progress";
  public readonly retryable = true;
  public constructor(subject: string) {
    super(`Another lifecycle operation is in progress for ${subject}`);
    this.name = "SourceServerLifecycleOperationInProgressError";
  }
}

/** An update is in progress on the same device, and the public connect entry is rejected (R3 section 6.3 "connecting during an update"). */
class SourceServerUpdateInProgressError extends Error {
  public readonly code = SOURCE_SERVER_UPDATE_IN_PROGRESS_ERROR_CODE;
  public readonly retryable = true;
  public constructor(public readonly profileId: string) {
    super("Source Server update is in progress; connect after the update finishes");
    this.name = "SourceServerUpdateInProgressError";
  }
}

/** The user canceled the update during the local stage (R3 section 6.3); a cancel is not a failure, and the device operation log records it as info. */
class SourceServerUpdateCanceledError extends Error {
  public readonly code = "remote-connection-canceled";
  public readonly retryable = true;
  public constructor(public readonly profileId: string) {
    super("Source Server update canceled");
    this.name = "SourceServerUpdateCanceledError";
  }
}

class SourceServerHandshakeClosedError extends Error {
  public readonly retryable = true;
  public constructor(reason: string) {
    super(`Source Server connection closed during handshake: ${reason}`);
    this.name = "SourceServerHandshakeClosedError";
  }
}

export interface SourceServerConnectionManagerOptions {
  /** Membership belongs to the persistence port; the connection manager only owns the timing of admission and handshake submission. */
  admitConnection?: (input: {
    profile: ConnectionProfile;
    intent: "add" | "retain";
    confirmIdentityChange: boolean;
  }) => Promise<(sourceServerId: string) => Promise<void>>;
  directory: {
    recordLastOnline?(sourceServerId: string, timestamp: number): Promise<void>;
    markSourceUninstalled?(profileId: string): Promise<void>;
    recordHandshake(
      profileId: string,
      handshake: Parameters<SourceServerDirectory["recordHandshake"]>[1],
      options?: Parameters<SourceServerDirectory["recordHandshake"]>[2],
    ): Promise<{
      identityChanged: boolean;
      effectiveProfile?: ConnectionProfile;
    }>;
  };
  createAdapter?: (kind: "ssh" | "wsl" | "docker") => SourceServerTransportAdapter;
  connectServer?: (options: ServerRemoteDuplexConnectionOptions) => Promise<ServerRemoteConnection>;
  now?: () => number;
  logWarn?: (message: string, error: Error) => void;
  onProjectChange?: (sourceServerId: string) => void;
  compatibilityManifest?: CompatibilityManifest;
  sourceServerArtifactPolicy?: SourceServerArtifactPolicy;
  resolveRelease?: (
    probe: Awaited<ReturnType<SourceServerTransportAdapter["probe"]>>,
    target: Exclude<RemoteTarget, { kind: "server" }>,
    options?: { metadataOnly?: boolean } & Pick<TransportContext, "signal" | "onLog">,
  ) => Promise<ServerReleaseAsset>;
}

export interface ConnectSourceServerOptions {
  membershipIntent?: "add" | "retain";
  profile: ConnectionProfile;
  target: RemoteTarget;
  release?: ServerReleaseAsset;
  allowInstall?: boolean;
  confirmIdentityChange?: boolean;
  resolveRelease?: SourceServerConnectionManagerOptions["resolveRelease"];
  context?: TransportContext;
  onDiagnosticPhase?: (phase: string) => void;
  /** Only the flight that actually runs the probe/handshake calls at the upgrade wait point; a join request must not submit another set of credentials. */
  onAuthenticatedUpgradeRequired?: () => Promise<void>;
}

export interface StartupReconnectResult {
  profileId: string;
  status: "online" | "failed";
  error?: string;
}

interface OnlineConnection extends ManagedSourceServerConnection {
  connection: ServerRemoteConnection;
  profileIds: Set<string>;
  projectSubscription?: { dispose(): void };
}

interface ReconnectInput {
  profile: ConnectionProfile;
  target: Exclude<RemoteTarget, { kind: "server" }>;
  context: TransportContext;
}

interface ConnectFlight {
  promise: Promise<ManagedSourceServerConnection>;
  sourceServerId?: string;
  controller: AbortController;
}

/**
 * Lifecycle operation flight: while an update or restart exists, an online connection close of the same Source counts as an expected disconnect; only the connection
 * is invalidated, no retry is queued; explicit disconnect, Profile removal, and dispose abort it. A Source allows multiple concurrent update flights
 * (started via sibling Profiles, at most one per Profile); stop and restart are mutually exclusive with any operation (R3 section 8.4.5).
 */
interface LifecycleOperationFlight {
  kind: LifecycleOperationKind;
  profileId: string;
  sourceServerId?: string;
  controller: AbortController;
  /**
   * Cancel for the update's local stage (R3 section 6.3); cleared before entering the remote stage, after which cancelUpdate no longer takes effect.
   * The snapshot's `updateCancelable` is derived only from it (see setState).
   */
  localStageCancel?: AbortController;
}

/** The connection and credentials that device-level operations (stop, restart, read running tasks) use to execute remote commands. */
type SourceOperationRoute = Pick<ReconnectInput, "profile" | "target">;

const ONLINE_RETRY_DELAYS_MS = [2_000, 4_000, 8_000] as const;
const OFFLINE_PROBE_INTERVAL_MS = 2 * 60_000;

/**
 * A lifecycle operation (update, stop, restart) failure writes the error field of the connection state. errorCode and retryable come from the same normalized
 * result (single source): when the error code comes from an inner cause, retryable must not be read from the outer wrapper. When the remote does not declare
 * retryable, it is uniformly treated as retryable (confirmed 2026-10-21, including stop failures).
 */
function describeLifecycleOperationFailure(
  error: unknown,
): Pick<SourceServerConnectionStateSnapshot, "error" | "errorCode" | "retryable"> {
  const normalized = normalizeRemoteConnectionError(error);
  return {
    error: normalized.message,
    ...(isPublicSparkErrorCode(normalized.code) ? { errorCode: normalized.code } : {}),
    retryable: normalized.retryable ?? true,
  };
}

/** State projection of an expected-disconnect operation on the invalidated connection: a restart shows only "connecting", never "updating" (RDLC-01). */
function expectedDisconnectProjection(
  kind: ExpectedDisconnectOperationKind,
): "updating" | "bootstrapping" {
  return kind === "restart" ? "bootstrapping" : "updating";
}

function readErrorRetryable(error: unknown): boolean | undefined {
  if (!error || typeof error !== "object" || !("retryable" in error)) {
    return undefined;
  }
  return typeof error.retryable === "boolean" ? error.retryable : undefined;
}

function isAutomaticRecoveryUserActionCode(code: unknown): boolean {
  return (
    code === SOURCE_SERVER_INSTALL_REQUIRED_ERROR_CODE ||
    code === SOURCE_SERVER_UPGRADE_REQUIRED_ERROR_CODE ||
    code === SOURCE_SERVER_IDENTITY_CHANGE_PENDING_ERROR_CODE
  );
}

function buildCompatibilityState(
  controller: CompatibilityManifest,
  server: CompatibilityManifest,
): Pick<
  SourceServerConnectionStateSnapshot,
  "updateAvailability" | "currentVersion" | "availableVersion" | "minimumVersion" | "upgradeTarget"
> {
  const result = evaluateSourceServerCompatibility(controller, server);
  if (!result.compatible && result.upgradeTarget) {
    return {
      updateAvailability: "required",
      currentVersion: result.olderVersion,
      availableVersion: result.newerVersion,
      minimumVersion: result.requiredMinimumVersion,
      upgradeTarget: result.upgradeTarget,
    };
  }
  if (result.updateAvailable) {
    return {
      updateAvailability: "available",
      currentVersion: result.olderVersion,
      availableVersion: result.newerVersion,
      minimumVersion: result.requiredMinimumVersion,
      upgradeTarget: result.newerEndpoint === "controller" ? "server" : "controller",
    };
  }
  return {
    updateAvailability: "none",
    currentVersion: server.productVersion,
    availableVersion: server.productVersion,
    minimumVersion: result.requiredMinimumVersion,
  };
}

function preserveCompatibilityState(
  snapshot: SourceServerConnectionStateSnapshot,
): Pick<
  SourceServerConnectionStateSnapshot,
  | "updateAvailability"
  | "currentVersion"
  | "availableVersion"
  | "minimumVersion"
  | "upgradeTarget"
  | "downgradedFrom"
> {
  return {
    ...(snapshot.updateAvailability ? { updateAvailability: snapshot.updateAvailability } : {}),
    ...(snapshot.currentVersion ? { currentVersion: snapshot.currentVersion } : {}),
    ...(snapshot.availableVersion ? { availableVersion: snapshot.availableVersion } : {}),
    ...(snapshot.minimumVersion ? { minimumVersion: snapshot.minimumVersion } : {}),
    ...(snapshot.upgradeTarget ? { upgradeTarget: snapshot.upgradeTarget } : {}),
    ...(snapshot.downgradedFrom ? { downgradedFrom: snapshot.downgradedFrom } : {}),
  };
}

function createConcurrencyGate(limit: number): {
  acquire(): Promise<() => void>;
} {
  let active = 0;
  const waiting: Array<() => void> = [];
  return {
    acquire: async () =>
      await new Promise<() => void>((resolve) => {
        const grant = () => {
          active += 1;
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            active -= 1;
            waiting.shift()?.();
          });
        };
        if (active < limit) grant();
        else waiting.push(grant);
      }),
  };
}

export class SourceServerConnectionManager {
  private readonly adapters = new Map<string, SourceServerTransportAdapter>();
  private readonly states = new Map<string, SourceServerConnectionStateSnapshot>();
  private readonly compatibilityByProfileId = new Map<
    string,
    ReturnType<typeof preserveCompatibilityState>
  >();
  private readonly onlineBySourceServerId = new Map<string, OnlineConnection>();
  private readonly connectFlights = new Map<string, ConnectFlight>();
  private readonly stateEmitter = new Emitter<SourceServerConnectionStateSnapshot>();
  private readonly reconnectEmitter = new Emitter<ManagedSourceServerConnection>();
  private readonly connectionInvalidatedEmitter =
    new Emitter<SourceServerConnectionInvalidatedEvent>();
  private readonly reconnectInputs = new Map<string, ReconnectInput>();
  private readonly profileIdsBySourceServerId = new Map<string, Set<string>>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly offlineProbeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly lifecycleOperationFlights = new Set<LifecycleOperationFlight>();
  public readonly onDidChangeState: Event<SourceServerConnectionStateSnapshot> =
    this.stateEmitter.event;
  public readonly onDidReconnect: Event<ManagedSourceServerConnection> =
    this.reconnectEmitter.event;
  public readonly onDidInvalidateConnection: Event<SourceServerConnectionInvalidatedEvent> =
    this.connectionInvalidatedEmitter.event;
  private readonly createAdapter: NonNullable<
    SourceServerConnectionManagerOptions["createAdapter"]
  >;
  private readonly connectServer: NonNullable<
    SourceServerConnectionManagerOptions["connectServer"]
  >;
  private readonly now: () => number;
  private readonly compatibilityManifest: CompatibilityManifest;

  private readonly operationLogs = new SourceServerOperationLogs(() => this.now());
  public readonly onDidAppendOperationLog = this.operationLogs.onDidAppend;
  public getRecentOperationLogs(profile: Pick<ConnectionProfile, "profileId" | "sourceServerId">) {
    return this.operationLogs.read(profile);
  }

  public constructor(private readonly options: SourceServerConnectionManagerOptions) {
    this.createAdapter =
      options.createAdapter ?? ((kind) => createSourceServerTransportAdapter(kind));
    this.connectServer = options.connectServer ?? connectServerRemoteOverDuplex;
    this.now = options.now ?? Date.now;
    this.compatibilityManifest = options.compatibilityManifest ?? SPARK_COMPATIBILITY_MANIFEST;
  }

  public async connect(
    options: ConnectSourceServerOptions,
  ): Promise<ManagedSourceServerConnection> {
    // Why (ZCT-2116085848489570304): during an update upload, the same wizard connected to the same device again.
    // The connection probed the old version as usual, changed updating to needs-upgrade, and replaced the device operation log; the update kept running
    // in the background while the user only saw "must upgrade". The update's internal reconnect goes through connectForSource, not here; other entries reject
    // before writing state, writing logs, or building the transport, and the original connection intent continues with the party that started the update.
    const { profile } = options;
    for (const flight of this.lifecycleOperationFlights) {
      if (
        flight.kind === "update" &&
        (flight.profileId === profile.profileId ||
          (profile.sourceServerId !== undefined &&
            flight.sourceServerId === profile.sourceServerId))
      ) {
        throw new SourceServerUpdateInProgressError(profile.profileId);
      }
    }
    try {
      return await this.connectForSource(
        { ...options, membershipIntent: options.membershipIntent ?? "add" },
        options.profile.sourceServerId,
      );
    } finally {
      // When the connection fails, is rejected, or reuses an existing connection, this target never became a recovery intent, so no idle session may be left behind.
      this.releaseTargetTransport(options.target);
    }
  }

  private reusedConnection(
    connection: ManagedSourceServerConnection,
  ): ManagedSourceServerConnection {
    const target = this.reconnectInputs.get(connection.sourceServerId)?.target;
    return {
      sourceServerId: connection.sourceServerId,
      profileId: connection.profileId,
      serverInfo: connection.serverInfo,
      services: connection.services,
      ...(target ? { reusedConnectionTarget: stripRemoteTargetSecrets(target) } : {}),
    };
  }

  private async connectForSource(
    options: ConnectSourceServerOptions,
    sourceServerId: string | undefined,
    recordOperation = true,
  ): Promise<ManagedSourceServerConnection> {
    const existingFlight = this.connectFlights.get(options.profile.profileId);
    if (existingFlight) return this.reusedConnection(await existingFlight.promise);
    const controller = new AbortController();
    const flightOptions = sourceServerId
      ? {
          ...options,
          context: {
            ...options.context,
            signal: options.context?.signal
              ? AbortSignal.any([options.context.signal, controller.signal])
              : controller.signal,
          },
        }
      : options;
    let flight!: ConnectFlight;
    const connect = (context: TransportContext) =>
      this.connectOnce({ ...flightOptions, context }, controller.signal);
    const promise = (
      recordOperation
        ? this.operationLogs.run(
            "connect",
            options.profile,
            options.target,
            flightOptions.context,
            connect,
          )
        : connect(flightOptions.context ?? {})
    ).finally(() => {
      if (this.connectFlights.get(options.profile.profileId) === flight) {
        this.connectFlights.delete(options.profile.profileId);
      }
    });
    flight = {
      promise,
      ...(sourceServerId ? { sourceServerId } : {}),
      controller,
    };
    this.connectFlights.set(options.profile.profileId, flight);
    return await promise;
  }

  public getStateByProfile(profileId: string): SourceServerConnectionStateSnapshot {
    return (
      this.states.get(profileId) ?? {
        profileId,
        state: "absent",
        updatedAt: this.now(),
      }
    );
  }

  public listStates(): SourceServerConnectionStateSnapshot[] {
    return [...this.states.values()];
  }

  public async reconnectOnStartup(
    candidates: Array<{
      profile: ConnectionProfile;
      target: Exclude<RemoteTarget, { kind: "server" }>;
    }>,
    options: { maxConcurrency?: number; timeoutMs?: number } = {},
  ): Promise<StartupReconnectResult[]> {
    if (candidates.length === 0) return [];
    const timeoutMs = options.timeoutMs ?? 10_000;
    const globalGate = createConcurrencyGate(Math.max(1, options.maxConcurrency ?? 3));
    // Why: multiple Docker Sources share this machine's Docker daemon, disk, and CPU. When three cold-start probes
    // validate a large release at the same time, a single manual connection takes about 4.6 seconds, but three concurrent ones hit the 10-second
    // limit together. Docker cold starts serialize inside the transport, while SSH can still occupy the remaining global slots.
    const dockerGate = createConcurrencyGate(1);
    const reconnectCandidate = async (
      candidate: (typeof candidates)[number],
    ): Promise<StartupReconnectResult> => {
      const releaseTransport =
        candidate.target.kind === "docker" ? await dockerGate.acquire() : undefined;
      const releaseGlobal = await globalGate.acquire();
      const abortController = new AbortController();
      const startedAt = Date.now();
      let diagnosticPhase = "queued";
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.connect({
            profile: candidate.profile,
            target: candidate.target,
            membershipIntent: "retain",
            context: { signal: abortController.signal },
            onDiagnosticPhase: (phase) => {
              diagnosticPhase = phase;
            },
          }),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              reject(new Error(`Source Server startup reconnect timed out after ${timeoutMs}ms`));
              abortController.abort();
            }, timeoutMs);
          }),
        ]);
        return { profileId: candidate.profile.profileId, status: "online" };
      } catch (error) {
        if (error instanceof Error && error.message.includes("startup reconnect timed out")) {
          this.options.logWarn?.(
            `Source Server startup reconnect timeout diagnostic profile=${
              candidate.profile.profileId
            } transport=${candidate.target.kind} phase=${diagnosticPhase} elapsedMs=${Date.now() - startedAt}`,
            error,
          );
        }
        return {
          profileId: candidate.profile.profileId,
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        if (timer) clearTimeout(timer);
        releaseGlobal();
        releaseTransport?.();
      }
    };
    // The most recently online Source maps to the workspace the user most likely still uses. The first candidate owns the startup window alone,
    // avoiding simultaneous probe/handshake with the other Sources exhausting the 10-second budget at the app's cold-start peak; once done, the remaining
    // Sources continue at the global 3-way concurrency, without changing the per-Source timeout and the try-only-once contract.
    const [firstCandidate, ...remainingCandidates] = candidates;
    const firstResult = await reconnectCandidate(firstCandidate!);
    return [firstResult, ...(await Promise.all(remainingCandidates.map(reconnectCandidate)))];
  }

  public getOnlineConnection(sourceServerId: string): ManagedSourceServerConnection | undefined {
    return this.onlineBySourceServerId.get(sourceServerId);
  }

  public getFileTransfer(sourceServerId: string): SourceServerFileTransfer {
    const online = this.onlineBySourceServerId.get(sourceServerId);
    const input = this.reconnectInputs.get(sourceServerId);
    if (!online || !input) throw new Error("Source Server file transfer is unavailable");
    const backend = this.getAdapter(input.profile.transport).createFileTransfer(input.target);
    const assertCurrent = () => {
      // Staging belongs to the current attachment generation; old capabilities must not quietly use the new line or rebuild the connection after a reconnect.
      if (this.onlineBySourceServerId.get(sourceServerId) !== online) {
        throw new Error("Source Server file transfer generation is unavailable");
      }
    };
    return {
      exec: async (command) => {
        assertCurrent();
        return backend.exec(command);
      },
      upload: async (localPath, remotePath, options) => {
        assertCurrent();
        await backend.upload(localPath, remotePath, options);
        assertCurrent();
      },
    };
  }

  public async updateServer(options: {
    profile: ConnectionProfile;
    target: Exclude<RemoteTarget, { kind: "server" }>;
    force?: boolean;
    allowDowngrade?: boolean;
    context?: TransportContext;
    release?: ServerReleaseAsset;
    resolveRelease?: SourceServerConnectionManagerOptions["resolveRelease"];
  }): Promise<ManagedSourceServerConnection> {
    const { profile } = options;
    // Must reject before writing the operation log: the log owner keeps only the latest operation per device, and a rejected update must not overwrite the stop's log.
    if (profile.sourceServerId) {
      this.assertLifecycleOperationCanStart(profile.sourceServerId, "update");
    }
    // Why (CR-01): the same Profile once allowed two concurrent updates. The later update recorded the earlier one's "updating" as the pre-update state,
    // and wrote it back when canceling or failing, so the device still showed "updating" after all updates ended; a late wrap-up of the canceled old update could also overwrite the new update's state.
    // Only one update is allowed per Profile: the flight is removed only after wrap-up, so a new update always reads a stable pre-update state.
    for (const flight of this.lifecycleOperationFlights) {
      if (flight.kind === "update" && flight.profileId === profile.profileId) {
        throw new SourceServerLifecycleOperationInProgressError(`Profile ${profile.profileId}`);
      }
    }
    // Why: updates were not in connectFlights, so a late result of an installation after disconnect could still republish the connection.
    // Registered by operation identity, so a not-yet-handshaken Profile can also be canceled; canceling removes the owner first, and the old update no longer suppresses the new connection's recovery.
    const flight = this.registerLifecycleOperation(
      "update",
      profile.profileId,
      profile.sourceServerId,
    );
    flight.localStageCancel = new AbortController();
    const signal = AbortSignal.any([
      ...(options.context?.signal ? [options.context.signal] : []),
      flight.controller.signal,
      flight.localStageCancel.signal,
    ]);
    try {
      return await this.operationLogs.run(
        "update",
        profile,
        options.target,
        { ...options.context, signal },
        (context) => this.updateServerOnce({ ...options, context }, flight),
      );
    } finally {
      this.lifecycleOperationFlights.delete(flight);
      this.releaseTargetTransport(options.target);
    }
  }

  /**
   * Cancel an update of this line that is in the local stage (probe, release resolution, and local download) (R3 section 6.3); returns whether an update was canceled.
   * A no-op returning false in the remote stage or when there is no update. Cancel is not disconnect: it does not delete the recovery intent, and updateServerOnce
   * wraps up along the failure path without writing the error field.
   */
  public cancelUpdate(profileId: string): boolean {
    let canceled = false;
    for (const flight of this.lifecycleOperationFlights) {
      if (flight.kind !== "update" || flight.profileId !== profileId || !flight.localStageCancel)
        continue;
      flight.localStageCancel.abort(new SourceServerUpdateCanceledError(profileId));
      canceled = true;
    }
    return canceled;
  }

  private async updateServerOnce(
    options: Parameters<SourceServerConnectionManager["updateServer"]>[0] & {
      context: TransportContext;
    },
    flight: LifecycleOperationFlight,
  ): Promise<ManagedSourceServerConnection> {
    const { context } = options;
    const { controller } = flight;
    const localStageSignal = flight.localStageCancel?.signal;
    const sourceServerId = options.profile.sourceServerId;
    const previousState = this.getStateByProfile(options.profile.profileId);
    const previousCompatibility = preserveCompatibilityState(previousState);
    if (sourceServerId) {
      this.clearRecoveryTimers(sourceServerId);
    }
    this.setState(options.profile.profileId, {
      state: "updating",
      ...(sourceServerId ? { sourceServerId } : {}),
      ...previousCompatibility,
    });
    let runningTasks: SourceServerRunningTask[] | undefined;
    try {
      context.signal?.throwIfAborted();
      const adapter = this.getAdapter(options.profile.transport);
      // Why: the handshaken branch once went through remote `spark update`, but the normal install chain does not configure a remote release
      // manifest URL, so production updates always failed. All Profiles resolve the same archive via Desktop and apply it through the Adapter.
      const probe = await adapter.probe(options.target, context);
      context.signal?.throwIfAborted();
      const releaseResolver = options.resolveRelease ?? this.options.resolveRelease;
      // Why (ZCT-2117527614209818624): the resolver downloads about 90MB of archive locally; it used to ignore cancellation and write no
      // progress, so the update sat at "Checking the remote device" for minutes and could not be canceled. The download now aborts immediately with the update's cancellation and writes progress.
      const release =
        options.release ??
        (releaseResolver
          ? await releaseResolver(probe, options.target, {
              signal: context.signal,
              onLog: context.onLog,
            })
          : null);
      context.signal?.throwIfAborted();
      if (!release) throw new Error("Source Server update release is unavailable");
      // The remote stage starts at installOrUpdate; canceling after that would leave a half-written remote, so the cancelable flag is removed in sync (R3 section 6.3).
      flight.localStageCancel = undefined;
      this.setState(options.profile.profileId, {
        state: "updating",
        ...(sourceServerId ? { sourceServerId } : {}),
        ...previousCompatibility,
      });
      await adapter.installOrUpdate(options.target, release, context, {
        force: options.force === true,
        ...(options.allowDowngrade ? { allowDowngrade: true } : {}),
      });
      context.signal?.throwIfAborted();
      const online = sourceServerId ? this.onlineBySourceServerId.get(sourceServerId) : undefined;
      if (sourceServerId && online) {
        this.invalidateOnlineConnectionForLifecycleOperation(sourceServerId, online, "update");
      }
      // Synchronous subscribers of the invalidation event may also submit a disconnect, so the bootstrapping state must not be entered after that terminal state.
      context.signal?.throwIfAborted();
      // The reconnect event is fired uniformly at connectOnce's publish point; it is not published again here.
      return await this.connectForSource(
        {
          profile: options.profile,
          target: options.target,
          context,
        },
        sourceServerId,
        false,
      );
    } catch (error) {
      // Terminal states are published by disconnect/delete/release operations; neither success nor failure of the old update may write back the captured old state.
      controller.signal.throwIfAborted();
      if (localStageSignal?.aborted) {
        // Local stage canceled: the remote was never written. Wrap up along the failure path restoring the pre-update state, without writing the error field (R3 section 6.3).
        const canceled: unknown = localStageSignal.reason;
        this.settleFailedLifecycleOperation({
          kind: "update",
          profileId: options.profile.profileId,
          sourceServerId,
          previousState,
          error: canceled,
          canceled: true,
        });
        throw canceled;
      }
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "source-server-update-running-tasks"
      ) {
        // An unavailable manifest must not bypass the running-tasks guard of force=false; keeping it unknown is enough.
        runningTasks = await this.readRunningTasks(
          options.profile.transport,
          options.target,
          context,
        );
      }
      // Reading running-tasks also yields execution, so a disconnect may happen during error cleanup.
      controller.signal.throwIfAborted();
      this.settleFailedLifecycleOperation({
        kind: "update",
        profileId: options.profile.profileId,
        sourceServerId,
        previousState,
        runningTasks,
        error,
      });
      throw error;
    }
  }

  /**
   * Execute the read-only `running-tasks --json` via transport. The manifest goes through a control command and does not extend the persisted status format;
   * remote output of null (Core has not reported yet), command failure, or output not matching the schema all return undefined, i.e. "manifest unavailable".
   */
  private async readRunningTasks(
    transport: ConnectionProfile["transport"],
    target: Exclude<RemoteTarget, { kind: "server" }>,
    context: TransportContext,
  ): Promise<SourceServerRunningTask[] | undefined> {
    try {
      const result = await this.getAdapter(transport).exec(
        target,
        ["running-tasks", "--json"],
        context,
      );
      if (result.exitCode !== 0) return undefined;
      const parsed = sourceServerRunningTasksSchema.safeParse(JSON.parse(result.stdout.trim()));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Read running tasks per device before a stop / restart confirmation (RDLC-01, R3 section 8.4.5). Route and credential rules match stop and restart:
   * with a recovery intent, reuse its connection and in-memory credentials; otherwise the caller resolves an offline route whose credentials are silently obtainable
   * (throws `credentials-required` when not). Read-only: registers no lifecycle operation, changes no connection state, and writes no device
   * operation log (the log keeps only the latest operation per device, and a read must not overwrite it).
   */
  public async getSourceRunningTasks(input: {
    sourceServerId: string;
    resolveOfflineRoute: () => Promise<SourceOperationRoute>;
  }): Promise<SourceServerRunningTasksResult> {
    const route = await this.resolveSourceOperationRoute(input);
    try {
      const tasks = await this.readRunningTasks(route.profile.transport, route.target, {});
      return tasks ? { available: true, tasks } : { available: false };
    } finally {
      this.releaseTargetTransport(route.target);
    }
  }

  /**
   * The only route resolution for device-level operations (stop, restart, read running tasks): when the Source has a recovery intent (online, retrying, or offline probing),
   * reuse its connection and in-memory credentials; otherwise the caller resolves an offline route with silently obtainable credentials by default connection, most recent connection.
   * Reading credentials yields execution, and a manual connection may have published a recovery intent meanwhile: the recovery intent's connection wins, guaranteeing the operation's Profile
   * is the connection that later carries the recovery. The caller re-checks mutual exclusion after yielding.
   */
  private async resolveSourceOperationRoute(input: {
    sourceServerId: string;
    resolveOfflineRoute: () => Promise<SourceOperationRoute>;
  }): Promise<SourceOperationRoute> {
    const current = this.reconnectInputs.get(input.sourceServerId);
    if (current) return current;
    const offlineRoute = await input.resolveOfflineRoute();
    return this.reconnectInputs.get(input.sourceServerId) ?? offlineRoute;
  }

  /**
   * Unified wrap-up of update and restart failures (R3 section 8.4.5). When the physical connection is gone: with a recovery intent and non-terminal, auto-recover from the first tier;
   * without a recovery intent, an update stays offline with the error, and a restart shows connection failure (`failed`). When the connection is still alive, restore the pre-operation state.
   */
  private settleFailedLifecycleOperation(input: {
    kind: ExpectedDisconnectOperationKind;
    profileId: string;
    sourceServerId?: string;
    previousState: SourceServerConnectionStateSnapshot;
    runningTasks?: SourceServerRunningTask[];
    error: unknown;
    /** User canceled the update: not a failure fact, so no error field is written, and a device still needing the upgrade keeps showing "update needed". */
    canceled?: boolean;
  }): void {
    const { profileId, sourceServerId, previousState, runningTasks, error } = input;
    const failure = {
      ...preserveCompatibilityState(previousState),
      ...(runningTasks ? { runningTasks } : {}),
      ...(input.canceled ? {} : describeLifecycleOperationFailure(error)),
    };
    if (sourceServerId && !this.onlineBySourceServerId.has(sourceServerId)) {
      // When the transport already disconnected during the operation, the captured online snapshot must not be restored, or it would produce a fake online with no connection and no timer.
      if (this.reconnectInputs.has(sourceServerId)) {
        if (!this.stopAutomaticRecoveryForTerminalFailure(sourceServerId, error)) {
          this.scheduleOnlineRetry(sourceServerId, 0);
        }
      } else {
        this.setState(profileId, {
          // A restart started from a never-connected state means "bring the device back to usable", so a failure must show connection failure rather than neutral unconnected.
          state: input.kind === "restart" ? "failed" : "offline",
          sourceServerId,
          ...failure,
        });
      }
      return;
    }
    this.setState(profileId, {
      // A failure is not a new compatibility fact; restore the pre-operation state while the real connection is still alive. A cancel has no failure and restores as-is.
      state: previousState.state === "absent" && !input.canceled ? "failed" : previousState.state,
      ...(sourceServerId ? { sourceServerId } : {}),
      ...failure,
    });
  }

  /**
   * Restart the remote service on the device (RDLC-01, R3 section 8.4.5). Register a `restart` lifecycle operation flight and clear the recovery timer,
   * with the device showing "connecting"; execute `restart --json` via transport, and an online connection close caused by the remote old process exiting counts as an expected disconnect.
   * After the remote confirms the new daemon is ready, follow the existing connection flow and emit reconnect, with the Registry rotating generations for already-open workspaces.
   *
   * Routing matches stop: when the Source has a recovery intent, reuse its connection and in-memory credentials; otherwise the caller resolves a connection
   * with silently obtainable credentials by default connection, most recent connection.
   */
  public async restartSource(input: {
    sourceServerId: string;
    resolveOfflineRoute: () => Promise<SourceOperationRoute>;
  }): Promise<ManagedSourceServerConnection> {
    const { sourceServerId } = input;
    // Must reject before writing the operation log: a rejected restart must not overwrite the in-progress operation's log.
    this.assertLifecycleOperationCanStart(sourceServerId, "restart");
    const { profile, target } = await this.resolveSourceOperationRoute(input);
    // Reading credentials on an offline route yields execution, and another lifecycle operation may have been registered meanwhile.
    this.assertLifecycleOperationCanStart(sourceServerId, "restart");
    const flight = this.registerLifecycleOperation("restart", profile.profileId, sourceServerId);
    const { controller } = flight;
    try {
      return await this.operationLogs.run(
        "restart",
        profile,
        target,
        { signal: controller.signal },
        async (context) => {
          const previousState = this.getStateByProfile(profile.profileId);
          this.clearRecoveryTimers(sourceServerId);
          // No new Host state: during a restart the projection is "connecting", never "updating", and carries no auto-retry count.
          this.setState(profile.profileId, { state: "bootstrapping", sourceServerId });
          try {
            const status = readServerCommandResult(
              await this.getAdapter(profile.transport).exec(target, ["restart", "--json"], context),
              "Remote service failed to restart",
            );
            // An old remote treats restart as an ack that only swaps Core; connection may only start once the new daemon is ready.
            if (status.state !== "ready") {
              throw new Error("Remote service did not confirm that it restarted");
            }
            controller.signal.throwIfAborted();
            // Why: after the remote old process exits, the WS close may arrive later than the command returns; the connection flow would treat the
            // still-online-registered old connection as reusable and return it directly, then the late close would queue a retry as an ordinary disconnect. Proactively invalidate before connecting.
            const online = this.onlineBySourceServerId.get(sourceServerId);
            if (online) {
              this.invalidateOnlineConnectionForLifecycleOperation(
                sourceServerId,
                online,
                "restart",
              );
            }
            // Synchronous subscribers of the invalidation event may also submit a disconnect, so the connection flow must not be entered after that terminal state.
            controller.signal.throwIfAborted();
            // The reconnect event is fired uniformly at connectOnce's publish point.
            return await this.connectForSource({ profile, target, context }, sourceServerId, false);
          } catch (error) {
            // Disconnect, removal, or release has already published the terminal state; an aborted restart must not write state back.
            controller.signal.throwIfAborted();
            this.settleFailedLifecycleOperation({
              kind: "restart",
              profileId: profile.profileId,
              sourceServerId,
              previousState,
              error,
            });
            throw error;
          }
        },
      );
    } finally {
      this.lifecycleOperationFlights.delete(flight);
      this.releaseTargetTransport(target);
    }
  }

  /**
   * Stop the remote service on the device (RDLC-01, R3 section 8.4.5). First run the full explicit-disconnect wrap-up (clear timers, abort in-flight connections,
   * delete the recovery intent, release the connection, set offline), then execute `stop --wait --json` via transport. With the recovery intent deleted,
   * a connection close caused by the remote exiting queues no retry or offline probe; both success and failure stay offline.
   *
   * Routing: when the Source still has a recovery intent (online, retrying, or offline probing), reuse its connection and in-memory credentials;
   * otherwise the caller resolves a connection with silently obtainable credentials by default connection, most recent connection.
   */
  public async stopSource(input: {
    sourceServerId: string;
    resolveOfflineRoute: () => Promise<SourceOperationRoute>;
  }): Promise<void> {
    const { sourceServerId } = input;
    // Must reject before writing the operation log: a rejected stop must not overwrite the in-progress operation's log.
    this.assertLifecycleOperationCanStart(sourceServerId, "stop");
    const route = await this.resolveSourceOperationRoute(input);
    // Reading credentials on an offline route yields execution, and another lifecycle operation may have been registered meanwhile; it must be re-checked before the explicit disconnect (which aborts
    // all flights of the same Source), otherwise the disconnect would abort the in-progress operation first.
    this.assertLifecycleOperationCanStart(sourceServerId, "stop");
    // When the route comes from a recovery intent, what disconnect hands back is route.target: the remote command reuses its session without re-authenticating, and it is released afterwards.
    this.disconnectSource(sourceServerId);
    const profileId = route.profile.profileId;
    const flight = this.registerLifecycleOperation("stop", profileId, sourceServerId);
    const { controller } = flight;
    // Clear the reason a previous stop failure left on this connection; the device stays unconnected for the whole stop.
    this.setState(profileId, { state: "offline", sourceServerId });
    try {
      await this.operationLogs.run(
        "stop",
        route.profile,
        route.target,
        { signal: controller.signal },
        async (context) => {
          const status = readServerCommandResult(
            await this.getAdapter(route.profile.transport).exec(
              route.target,
              ["stop", "--wait", "--json"],
              context,
            ),
            "Remote service failed to stop",
          );
          // An old remote that does not support --wait only replies with an ack; only a final stopped may report "stopped".
          if (status.state !== "stopped" && status.state !== "uninstalled") {
            throw new Error("Remote service did not confirm that it stopped");
          }
          return { sourceServerId, profileId };
        },
      );
      controller.signal.throwIfAborted();
    } catch (error) {
      // Disconnect, removal, or release has already published the terminal state; an aborted stop must not write state back.
      controller.signal.throwIfAborted();
      // The device stays unconnected; the failure reason stays on this connection's state for failure-detail classification.
      this.setState(profileId, {
        state: "offline",
        sourceServerId,
        ...describeLifecycleOperationFailure(error),
      });
      throw error;
    } finally {
      this.lifecycleOperationFlights.delete(flight);
      this.releaseTargetTransport(route.target);
    }
  }

  public disconnect(sourceServerId: string): void {
    const droppedTarget = this.disconnectSource(sourceServerId);
    if (droppedTarget) this.releaseTargetTransport(droppedTarget);
  }

  public removeProfile(profileId: string): void {
    this.operationLogs.removeProfile(profileId);
    // Record the canceled expected-disconnect operation and its type, so wrap-up can judge the projection it left on the recovery owner directly by type.
    const canceledExpectedDisconnects = new Map<string, ExpectedDisconnectOperationKind>();
    for (const flight of this.lifecycleOperationFlights) {
      if (flight.profileId !== profileId) continue;
      if (flight.sourceServerId && flight.kind !== "stop") {
        canceledExpectedDisconnects.set(flight.sourceServerId, flight.kind);
      }
      this.lifecycleOperationFlights.delete(flight);
      flight.controller.abort(new SourceServerProfileRemovedError(profileId));
    }
    const connectingSourceServerId = this.connectFlights.get(profileId)?.sourceServerId;
    const sourceOwnedOnlyByConnectingProfile =
      connectingSourceServerId &&
      !this.reconnectInputs.has(connectingSourceServerId) &&
      !this.onlineBySourceServerId.has(connectingSourceServerId)
        ? connectingSourceServerId
        : undefined;
    const currentSourceServerId =
      [...this.reconnectInputs].find(([, input]) => input.profile.profileId === profileId)?.[0] ??
      [...this.onlineBySourceServerId].find(([, online]) => online.profileId === profileId)?.[0] ??
      sourceOwnedOnlyByConnectingProfile;
    if (currentSourceServerId) {
      // Why: after Directory deleted the current line, the old implementation only removed display state, while the recovery owner, timer, and
      // resolved secret stayed alive and would keep using the deleted line after a disconnect. Deleting the current line is equivalent to explicitly
      // disconnecting the whole Source; other lines can only be picked by the user manually later, never silently taken over here.
      const droppedTarget = this.disconnectSource(currentSourceServerId, profileId);
      if (droppedTarget) this.releaseTargetTransport(droppedTarget);
      return;
    }

    const flight = this.connectFlights.get(profileId);
    if (flight) {
      this.connectFlights.delete(profileId);
      flight.controller.abort(new SourceServerProfileRemovedError(profileId));
    }
    for (const online of this.onlineBySourceServerId.values()) {
      online.profileIds.delete(profileId);
    }
    this.states.delete(profileId);
    this.compatibilityByProfileId.delete(profileId);
    for (const [sourceServerId, profileIds] of this.profileIdsBySourceServerId) {
      if (!profileIds.delete(profileId)) continue;
      if (profileIds.size === 0) this.profileIdsBySourceServerId.delete(sourceServerId);
    }
    // Why: an update or restart of a non-current line may have removed the old physical connection; skipping operation wrap-up after cancellation would leave the original owner
    // stuck on that operation's projection forever (updating for an update, bootstrapping for a restart). Deleting the operation re-attaches the still-retained
    // recovery intent without relying on the canceled operation's late result. The projection is judged by the canceled flight's type, not inferred from state.
    for (const [sourceServerId, kind] of canceledExpectedDisconnects) {
      const input = this.reconnectInputs.get(sourceServerId);
      if (
        input &&
        !this.onlineBySourceServerId.has(sourceServerId) &&
        this.getStateByProfile(input.profile.profileId).state ===
          expectedDisconnectProjection(kind) &&
        // When the owner already has a connection in flight, that connection wraps up; no retry may be queued.
        !this.connectFlights.has(input.profile.profileId) &&
        !this.expectedDisconnectOperation(sourceServerId)
      )
        this.scheduleOnlineRetry(sourceServerId, 0);
    }
  }

  /**
   * Explicit-disconnect wrap-up. Returns the deleted recovery intent's target: the caller releases its transport session (stop needs it first to run the remote command).
   */
  private disconnectSource(
    sourceServerId: string,
    removedProfileId?: string,
  ): Exclude<RemoteTarget, { kind: "server" }> | undefined {
    const online = this.onlineBySourceServerId.get(sourceServerId);
    const reconnectInput = this.reconnectInputs.get(sourceServerId);
    const profileIds = new Set(this.profileIdsBySourceServerId.get(sourceServerId) ?? []);
    for (const profileId of online?.profileIds ?? []) profileIds.add(profileId);
    if (reconnectInput) profileIds.add(reconnectInput.profile.profileId);
    for (const flight of this.lifecycleOperationFlights) {
      if (flight.sourceServerId !== sourceServerId) continue;
      this.lifecycleOperationFlights.delete(flight);
      flight.controller.abort(new SourceServerExplicitDisconnectError(sourceServerId));
      profileIds.add(flight.profileId);
    }

    // Why: an unexpected disconnect removes the online owner first; if an explicit disconnect then judged lifecycle by whether online exists,
    // it would only clear the timer and leave retrying behind forever. All Profiles of the Source must be captured before deleting the recovery index,
    // still-running Source flights must be aborted, and the offline terminal state must be published whether or not a physical connection remains; otherwise
    // a late success already in bootstrapping would overwrite the offline intent the user just submitted.
    this.clearRecoveryTimers(sourceServerId);
    for (const [profileId, flight] of this.connectFlights) {
      if (flight.sourceServerId !== sourceServerId) continue;
      if (this.connectFlights.get(profileId) === flight) {
        this.connectFlights.delete(profileId);
      }
      flight.controller.abort(
        profileId === removedProfileId
          ? new SourceServerProfileRemovedError(profileId)
          : new SourceServerExplicitDisconnectError(sourceServerId),
      );
      profileIds.add(profileId);
    }
    if (removedProfileId) profileIds.delete(removedProfileId);
    this.reconnectInputs.delete(sourceServerId);
    this.profileIdsBySourceServerId.delete(sourceServerId);
    if (online) this.onlineBySourceServerId.delete(sourceServerId);
    if (removedProfileId) {
      this.connectionInvalidatedEmitter.fire({
        sourceServerId,
        reason: "profile-removed",
        recoverable: false,
      });
    }
    online?.projectSubscription?.dispose();
    online?.connection.dispose();
    for (const profileId of profileIds) {
      this.setState(profileId, { state: "offline", sourceServerId });
    }
    if (removedProfileId) {
      this.states.delete(removedProfileId);
      this.compatibilityByProfileId.delete(removedProfileId);
    }
    return reconnectInput?.target;
  }

  public dispose(): void {
    const reason = Object.assign(new Error("Source Server manager disposed"), {
      code: "remote-connection-canceled",
    });
    for (const flight of this.lifecycleOperationFlights) flight.controller.abort(reason);
    this.lifecycleOperationFlights.clear();
    // An update's re-handshake may not have an online owner yet, so in-flight connections cannot be reclaimed by scanning the online table alone.
    for (const flight of this.connectFlights.values()) flight.controller.abort(reason);
    this.connectFlights.clear();
    for (const sourceServerId of this.retryTimers.keys()) this.clearRecoveryTimers(sourceServerId);
    for (const sourceServerId of this.offlineProbeTimers.keys())
      this.clearRecoveryTimers(sourceServerId);
    // Offline recovery also holds connection intent; clearing only online would let an aborted flight's late catch re-queue a retry.
    for (const sourceServerId of new Set([
      ...this.reconnectInputs.keys(),
      ...this.onlineBySourceServerId.keys(),
    ])) {
      this.disconnect(sourceServerId);
    }
    for (const adapter of this.adapters.values()) adapter.dispose?.();
    this.adapters.clear();
    this.stateEmitter.dispose();
    this.reconnectEmitter.dispose();
    this.connectionInvalidatedEmitter.dispose();
    this.operationLogs.dispose();
  }

  private async connectOnce(
    options: ConnectSourceServerOptions,
    explicitDisconnectSignal?: AbortSignal,
  ): Promise<ManagedSourceServerConnection> {
    const { profile, target } = options;
    if (target.kind === "server" || profile.transport !== target.kind) {
      throw new Error(
        `Connection Profile ${profile.profileId} transport does not match target ${target.kind}`,
      );
    }
    const signal = options.context?.signal;
    let unpublishedConnection: ServerRemoteConnection | undefined;
    const throwIfAborted = () => {
      explicitDisconnectSignal?.throwIfAborted();
      signal?.throwIfAborted();
    };
    throwIfAborted();
    let commitMembership: ((sourceServerId: string) => Promise<void>) | undefined;
    if (this.options.admitConnection) {
      try {
        commitMembership = await this.options.admitConnection({
          profile,
          intent: options.membershipIntent ?? "retain",
          confirmIdentityChange: options.confirmIdentityChange === true,
        });
      } catch (error) {
        // When the line is already removed, a late admission error no longer has the right to rebuild the failed display row.
        throwIfAborted();
        this.setState(profile.profileId, {
          state: "failed",
          error: error instanceof Error ? error.message : String(error),
          retryable: false,
        });
        throw error;
      }
    }
    throwIfAborted();
    if (profile.sourceServerId) {
      const existing = this.onlineBySourceServerId.get(profile.sourceServerId);
      if (existing) {
        await commitMembership?.(profile.sourceServerId);
        // Reuse also goes through async member submission; this wait may already have been disconnected by the user, so the old socket must not be returned.
        throwIfAborted();
        if (this.onlineBySourceServerId.get(profile.sourceServerId) !== existing)
          throw new Error("Source Server connection changed during admission");
        existing.profileIds.add(profile.profileId);
        this.rememberSourceProfiles(profile.sourceServerId, existing.profileIds);
        this.setState(profile.profileId, {
          state: "online",
          sourceServerId: profile.sourceServerId,
        });
        return this.reusedConnection(existing);
      }
    }
    this.setState(profile.profileId, { state: "bootstrapping" });
    const adapter = this.getAdapter(profile.transport);
    let targetTransportCancelled = false;
    const cancelTargetTransport = () => {
      if (targetTransportCancelled) return;
      targetTransportCancelled = true;
      adapter.cancel?.(target);
    };
    if (signal?.aborted || explicitDisconnectSignal?.aborted) {
      cancelTargetTransport();
      throwIfAborted();
    }
    signal?.addEventListener("abort", cancelTargetTransport, { once: true });
    explicitDisconnectSignal?.addEventListener("abort", cancelTargetTransport, { once: true });
    let ignoreConnectionClose = false;
    try {
      options.onDiagnosticPhase?.("probe");
      const shouldRefreshDevelopmentArtifact =
        this.options.sourceServerArtifactPolicy === "development-content-addressed" &&
        target.kind === "ssh";
      const probe = await adapter.probe(
        target,
        options.context ?? {},
        shouldRefreshDevelopmentArtifact ? { includeReleaseIdentity: true } : undefined,
      );
      throwIfAborted();
      if (probe.installed) {
        const installedVersion = probe.installedVersion?.trim() || "unknown";
        let compatibleInstalledVersion = false;
        try {
          compatibleInstalledVersion =
            compareCompatibilityVersions(
              installedVersion,
              this.compatibilityManifest.minCompatibleVersion,
            ) >= 0;
        } catch {
          // Why: a pre-R3 or corrupt installation may return empty/unknown. Continuing with the new version's ensureDaemon
          // would only turn into a generic failed at the ingress-token contract, and the user would lose the upgrade entry too.
          compatibleInstalledVersion = false;
        }
        if (!compatibleInstalledVersion) {
          this.setState(profile.profileId, {
            state: "needs-upgrade",
            updateAvailability: "required",
            currentVersion: installedVersion,
            availableVersion: this.compatibilityManifest.productVersion,
            minimumVersion: this.compatibilityManifest.minCompatibleVersion,
            upgradeTarget: "server",
            // When the remote was explicitly switched back by an old Desktop, the wizard must wait for user confirmation before upgrading and must not automatically overwrite their choice.
            ...(probe.downgradedFrom ? { downgradedFrom: probe.downgradedFrom } : {}),
            errorCode: SOURCE_SERVER_UPGRADE_REQUIRED_ERROR_CODE,
            retryable: false,
          });
          throw new SourceServerUpgradeRequiredError(
            profile.profileId,
            "server",
            installedVersion,
            this.compatibilityManifest.minCompatibleVersion,
          );
        }
        if (
          shouldRefreshDevelopmentArtifact &&
          installedVersion === this.compatibilityManifest.productVersion
        ) {
          const releaseResolver = options.resolveRelease ?? this.options.resolveRelease;
          if (!releaseResolver) {
            throw new Error("Development Source Server release is unavailable");
          }
          const release = await releaseResolver(probe, target);
          throwIfAborted();
          if (
            release.version === installedVersion &&
            release.sha256.toLowerCase() !== probe.installedArchiveSha256?.toLowerCase()
          ) {
            // Why (R3A-B-06): a dev-mode same-version refresh used to installOrUpdate directly here, bypassing
            // updateServer's updating state, operation log, and force guard confirmation; with running tasks on the remote, the guard
            // could only surface as an ordinary connection failure, and the UI had neither a "force update" entry nor a retry after tasks end.
            // Dev and production modes differ only in the "whether an update is needed" judgment (SHA vs version compatibility); after the judgment they must
            // follow the same needs-upgrade to updateSource/updateServer chain, and the connection flow itself never performs an update.
            this.setState(profile.profileId, {
              state: "needs-upgrade",
              updateAvailability: "required",
              currentVersion: installedVersion,
              availableVersion: release.version,
              minimumVersion: this.compatibilityManifest.minCompatibleVersion,
              upgradeTarget: "server",
              errorCode: SOURCE_SERVER_UPGRADE_REQUIRED_ERROR_CODE,
              retryable: false,
            });
            throw new SourceServerUpgradeRequiredError(
              profile.profileId,
              "server",
              installedVersion,
              this.compatibilityManifest.minCompatibleVersion,
              "development-archive",
            );
          }
        }
      }
      if (!probe.installed) {
        if (profile.sourceServerId) {
          await this.options.directory.markSourceUninstalled?.(profile.profileId);
          throwIfAborted();
        }
        const releaseResolver = options.resolveRelease ?? this.options.resolveRelease;
        // A first install also downloads the archive locally: "cancel connection" and explicit disconnect must abort the download immediately and write download progress (R3 section 6.3).
        const releaseSignals = [signal, explicitDisconnectSignal].filter(
          (item): item is AbortSignal => item !== undefined,
        );
        const release =
          options.release ??
          (options.allowInstall && releaseResolver
            ? await releaseResolver(probe, target, {
                signal: AbortSignal.any(releaseSignals),
                onLog: options.context?.onLog,
              })
            : undefined);
        throwIfAborted();
        if (!release) {
          // The preview is supplementary; when CDN/cache metadata is unavailable the install wait point is still kept. Actual install resolution keeps failing strictly.
          const previewRelease = releaseResolver
            ? await releaseResolver(probe, target, { metadataOnly: true }).catch(() => undefined)
            : undefined;
          throwIfAborted();
          this.setState(profile.profileId, {
            ...(previewRelease
              ? {
                  installPreview: {
                    version: previewRelease.version,
                    sizeBytes: previewRelease.sizeBytes,
                    ...(probe.installPath ? { installPath: probe.installPath } : {}),
                  },
                }
              : {}),
            state: "needs-install",
            ...(profile.sourceServerId ? { sourceServerId: profile.sourceServerId } : {}),
            errorCode: SOURCE_SERVER_INSTALL_REQUIRED_ERROR_CODE,
            retryable: false,
          });
          throw new SourceServerInstallRequiredError(profile.profileId);
        }
        await adapter.installOrUpdate(target, release, options.context ?? {});
        throwIfAborted();
      }
      options.onDiagnosticPhase?.("daemon");
      const ingress = await adapter.ensureDaemon(target, options.context ?? {}, {
        observedStatus: probe.daemonStatus,
      });
      throwIfAborted();
      let published: { sourceServerId: string; connection: ServerRemoteConnection } | undefined;
      let closedBeforePublish: string | undefined;
      // Only the close event of this very handshake counts: a late close of a failed handshake's connection must not count against the fallback handshake.
      let liveHandshake: object | undefined;
      const onHandshakeClose = (attempt: object, reason: string) => {
        if (ignoreConnectionClose || liveHandshake !== attempt) return;
        // Why (RV-P1-1): close events used to route only by sourceServerId, guarded by presence in the online table.
        // When the connection closed during handshake persistence (recordHandshake), the online table was either empty (the event was dropped, and the already-closed
        // connection was later published as online), or pointed at another healthy connection on the same Source (a sibling's close would tear down the online
        // owner and clear its retry). Before publishing, only record the close fact and let the publish point wrap up as connection failure; after publishing, handle it,
        // and it must carry this connection's identity, so close only acts on the connection it belongs to.
        if (!published) {
          closedBeforePublish = reason || "connection closed";
          return;
        }
        this.handleUnexpectedClose(published.sourceServerId, reason, published.connection);
      };
      const handshake = async (daemon: SourceServerIngressInfo) => {
        const attempt = {};
        liveHandshake = attempt;
        // Why: on an upgrade failure ws emits error and then close in the same tick, so the close callback runs before the catch below,
        // and liveHandshake cannot stop it; a close record left by the previous handshake would make the healthy fallback connection judged as already closed at the publish point.
        // The close record belongs only to the current handshake; clear it at the start.
        closedBeforePublish = undefined;
        try {
          return await this.connectServer({
            ingressToken: daemon.ingressToken,
            createConnection: async () =>
              await adapter.openChannel(target, daemon, options.context ?? {}),
            onClose: ({ reason }) => onHandshakeClose(attempt, reason),
          });
        } catch (error) {
          liveHandshake = undefined;
          throw error;
        }
      };
      options.onDiagnosticPhase?.("protocol-handshake");
      let connection: ServerRemoteConnection;
      try {
        connection = await handshake(ingress);
      } catch (error) {
        throwIfAborted();
        if (!ingress.reusedProbeStatus) throw error;
        // Why: probe reused a port when status.json said ready and the Core PID answered kill -0. After a remote restart the snapshot is stale,
        // the PID may be reused by another process of the same user, nobody listens on the port, the handshake reports socket hang up, and the daemon never gets relaunched.
        // The snapshot is only an optimization that saves one serve --daemon; on handshake failure, fall back once and let serve --daemon read the Supervisor's
        // live state via control, taking over the stale lock and relaunching when needed.
        this.options.logWarn?.(
          "reused Source Server did not answer the handshake; running serve --daemon",
          error instanceof Error ? error : new Error(String(error)),
        );
        options.context?.onLog?.({
          phase: "daemon",
          message: "Reused Source Server did not respond; checking it with serve --daemon",
        });
        options.onDiagnosticPhase?.("daemon");
        const restarted = await adapter.ensureDaemon(target, options.context ?? {});
        throwIfAborted();
        options.onDiagnosticPhase?.("protocol-handshake");
        connection = await handshake(restarted);
      }
      unpublishedConnection = connection;
      throwIfAborted();
      const compatibility = connection.serverInfo.compatibility;
      if (!compatibility) {
        this.setState(profile.profileId, {
          state: "needs-upgrade",
          updateAvailability: "required",
          currentVersion: connection.serverInfo.version,
          availableVersion: this.compatibilityManifest.productVersion,
          minimumVersion: this.compatibilityManifest.minCompatibleVersion,
          upgradeTarget: "server",
          errorCode: SOURCE_SERVER_UPGRADE_REQUIRED_ERROR_CODE,
          retryable: false,
        });
        throw new SourceServerUpgradeRequiredError(
          profile.profileId,
          "server",
          connection.serverInfo.version,
          this.compatibilityManifest.minCompatibleVersion,
        );
      }
      const compatibilityResult = evaluateSourceServerCompatibility(
        this.compatibilityManifest,
        compatibility,
      );
      const compatibilityState = buildCompatibilityState(this.compatibilityManifest, compatibility);
      if (!compatibilityResult.compatible && compatibilityResult.upgradeTarget) {
        this.setState(profile.profileId, {
          state: "needs-upgrade",
          ...compatibilityState,
          errorCode: SOURCE_SERVER_UPGRADE_REQUIRED_ERROR_CODE,
          retryable: false,
        });
        throw new SourceServerUpgradeRequiredError(
          profile.profileId,
          compatibilityResult.upgradeTarget,
          compatibilityResult.olderVersion,
          compatibilityResult.requiredMinimumVersion,
        );
      }
      const sourceServerId = connection.serverInfo.serverId;
      const connectedAt = this.now();
      options.onDiagnosticPhase?.("directory-record");
      const handshakeResult = await this.options.directory.recordHandshake(
        profile.profileId,
        {
          sourceServerId,
          osUser: connection.serverInfo.identity?.osUser,
          hostname: connection.serverInfo.identity?.hostname,
          version:
            connection.serverInfo.compatibility?.productVersion ?? connection.serverInfo.version,
          connectedAt,
          workspaces: connection.serverInfo.workspaces,
        },
        ...(options.confirmIdentityChange ? [{ confirmIdentityChange: true }] : []),
      );
      throwIfAborted();
      if (handshakeResult.identityChanged && options.confirmIdentityChange !== true) {
        this.setState(profile.profileId, {
          state: "identity-change-pending",
          sourceServerId: profile.sourceServerId,
          pendingSourceServerId: sourceServerId,
          errorCode: SOURCE_SERVER_IDENTITY_CHANGE_PENDING_ERROR_CODE,
          retryable: false,
        });
        throw new SourceServerIdentityChangePendingError(profile.profileId, sourceServerId);
      }
      const effectiveProfile = handshakeResult.effectiveProfile ?? profile;
      // When the close happened while the directory was being persisted, no member may be submitted; a healthy sibling owner can still carry this admission.
      if (closedBeforePublish !== undefined && !this.onlineBySourceServerId.has(sourceServerId))
        throw new SourceServerHandshakeClosedError(closedBeforePublish);
      await commitMembership?.(sourceServerId);
      throwIfAborted();
      options.onDiagnosticPhase?.("publish-online");
      if (effectiveProfile.profileId !== profile.profileId) {
        this.setState(profile.profileId, {
          state: "offline",
          ...(profile.sourceServerId ? { sourceServerId: profile.sourceServerId } : {}),
        });
      }

      const existing = this.onlineBySourceServerId.get(sourceServerId);
      if (existing) {
        existing.profileIds.add(effectiveProfile.profileId);
        this.rememberSourceProfiles(sourceServerId, existing.profileIds);
        this.setState(effectiveProfile.profileId, {
          state: "online",
          sourceServerId,
          ...compatibilityState,
        });
        return this.reusedConnection(existing);
      }
      if (closedBeforePublish !== undefined) {
        // The connection already died during the handshake: it must not be published; throw as an ordinary connection failure so a manual connection shows a retryable failure
        // and the auto-recovery path moves on to the next retry tier. Placed after the sibling join: joining is the correct result when the owner is healthy.
        throw new SourceServerHandshakeClosedError(closedBeforePublish);
      }
      const managed: OnlineConnection = {
        sourceServerId,
        profileId: effectiveProfile.profileId,
        serverInfo: connection.serverInfo,
        services: connection.services,
        connection,
        profileIds: new Set([effectiveProfile.profileId]),
      };
      if (this.options.onProjectChange) {
        managed.projectSubscription = connection.services.broadcastService.onMessage((event) => {
          // A late broadcast after a generation change or disconnect does not represent the current Source; the notification only triggers a read and carries no project data.
          if (
            event.channel === "state:projects" &&
            this.onlineBySourceServerId.get(sourceServerId) === managed
          )
            this.options.onProjectChange?.(sourceServerId);
        });
      }
      // Why: onDidReconnect used to hang only on retry/probe timer callbacks and updateServer;
      // when a manual connect() (connectProfile / confirmIdentityChange) succeeded during retrying/offline,
      // the Manager would clear the pending retry timer and publish online without emitting reconnect. The Host wrapper swaps services only
      // on reconnect, so the Registry entry's recoveryReady had nobody to resolve it and a new connect on the same route waited forever. reconnectInputs is written only on first publish and deleted on explicit disconnect;
      // "publishing the same Source again" is the single source of reconnect truth: whoever triggered the connection, non-online to online fires uniformly here.
      // The operation-level onLog captures this log and its credentials; recovery must not hold the old closure, and the next operation builds a new log context.
      const isRepublish = this.reconnectInputs.has(sourceServerId);
      const replacedTarget = this.reconnectInputs.get(sourceServerId)?.target;
      this.onlineBySourceServerId.set(sourceServerId, managed);
      published = { sourceServerId, connection };
      unpublishedConnection = undefined;
      this.rememberSourceProfiles(sourceServerId, managed.profileIds);
      this.clearRecoveryTimers(sourceServerId);
      this.reconnectInputs.set(sourceServerId, {
        profile: effectiveProfile,
        target,
        // Why: when update, identity confirmation, etc. republish with a new target, the old target's session no longer has an owner and used to stay until
        context: {},
      });
      // Host exit, leaving one more idle SSH connection to the device per update. Release the old session when the recovery intent changes target.
      // Why: in-branch releases missed handshake-persistence rejection and compatible-version resolution exceptions, so recovery retries would accumulate connections.
      if (replacedTarget) this.releaseTargetTransport(replacedTarget);
      this.setState(effectiveProfile.profileId, {
        state: "online",
        sourceServerId,
        ...compatibilityState,
      });
      if (isRepublish) this.reconnectEmitter.fire(managed);
      return managed;
    } catch (error) {
      if (
        error instanceof SourceServerUpgradeRequiredError &&
        !signal?.aborted &&
        !explicitDisconnectSignal?.aborted
      ) {
        await options.onAuthenticatedUpgradeRequired?.();
      }
      if (explicitDisconnectSignal?.aborted) {
        throw explicitDisconnectSignal.reason;
      }
      if (
        error instanceof SourceServerInstallRequiredError ||
        error instanceof SourceServerUpgradeRequiredError ||
        error instanceof SourceServerIdentityChangePendingError
      )
        throw error;
      const normalized = normalizeRemoteConnectionError(error);
      const errorCode = isPublicSparkErrorCode(normalized.code) ? normalized.code : undefined;
      const retryable =
        error && typeof error === "object" && "retryable" in error
          ? (error as { retryable?: unknown }).retryable
          : undefined;
      this.setState(profile.profileId, {
        state: "failed",
        error: normalized.message,
        ...(errorCode ? { errorCode } : {}),
        ...(typeof retryable === "boolean" ? { retryable } : {}),
      });
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancelTargetTransport);
      explicitDisconnectSignal?.removeEventListener("abort", cancelTargetTransport);
      // Handshake, directory write, identity confirmation, and member submission share this one unpublished-resource exit; this attempt holds the connection
      // until the online table takes over, releasing it uniformly and ignoring its close event so later owners are unaffected.
      // releasing it uniformly and ignoring its close event so later owners are unaffected.
      if (unpublishedConnection) {
        ignoreConnectionClose = true;
        unpublishedConnection.dispose();
      }
    }
  }

  private getAdapter(kind: "ssh" | "wsl" | "docker"): SourceServerTransportAdapter {
    let adapter = this.adapters.get(kind);
    if (!adapter) {
      adapter = this.createAdapter(kind);
      this.adapters.set(kind, adapter);
    }
    return adapter;
  }

  /**
   * Release a target's transport session (SSH connection, WSL child process, etc., including the credentials inside). Kept while a recovery intent still holds the same target,
   * for reuse by retries, offline probes, and device operations.
   *
   * Why: the Adapter caches sessions per target object and closes them only on connection abort or Host release; explicit disconnect, stop, recovery-intent target change,
   * and one-shot operation ends all leaked the release, leaving this machine connected to the device after the remote service stopped. The target's holder releases uniformly through here when done.
   */
  private releaseTargetTransport(target: RemoteTarget): void {
    for (const input of this.reconnectInputs.values()) {
      if (input.target === target) return;
    }
    this.adapters.get(target.kind)?.cancel?.(target);
  }

  private handleUnexpectedClose(
    sourceServerId: string,
    reason: string,
    connection: ServerRemoteConnection,
  ): void {
    const online = this.onlineBySourceServerId.get(sourceServerId);
    // Only handle closes belonging to the current online owner; a replaced or never-published connection's late close must not tear down its successor.
    if (!online || online.connection !== connection) return;
    // Lifecycle operations make the remote disconnect on purpose: only invalidate the connection; do not remove the recovery intent or queue a retry.
    const expectedDisconnect = this.expectedDisconnectOperation(sourceServerId);
    if (expectedDisconnect) {
      this.invalidateOnlineConnectionForLifecycleOperation(
        sourceServerId,
        online,
        expectedDisconnect,
      );
      return;
    }
    this.onlineBySourceServerId.delete(sourceServerId);
    // Why: after an unexpected disconnect the old RPC generation was only removed from the online table without explicitly releasing protocol/socket;
    // over several reconnects the old generation's pending state depended on GC. Remove the owner first, then dispose; repeated close callbacks
    // return idempotently because the online table no longer has the Source.
    online.projectSubscription?.dispose();
    online.connection.dispose();
    for (const profileId of online.profileIds) {
      this.setState(profileId, {
        state: "retrying",
        sourceServerId,
        ...(reason ? { error: reason } : {}),
        recoveryAttempt: 1,
        recoveryLimit: ONLINE_RETRY_DELAYS_MS.length,
      });
    }
    this.scheduleOnlineRetry(sourceServerId, 0);
  }

  /**
   * Operations that make an online connection close an "expected disconnect" (update or restart; the mutex matrix keeps them from coexisting). Stop deletes the recovery intent
   * and releases the connection before executing the remote command; a new connection the user builds meanwhile recovers as an ordinary disconnect and must not be swallowed as a generation change.
   */
  private expectedDisconnectOperation(
    sourceServerId: string,
  ): ExpectedDisconnectOperationKind | undefined {
    for (const flight of this.lifecycleOperationFlights) {
      if (flight.sourceServerId === sourceServerId && flight.kind !== "stop") return flight.kind;
    }
    return undefined;
  }

  /**
   * Per-Source mutual exclusion: stop and restart are mutually exclusive with any operation; multiple updates coexisting via sibling Profiles stays as-is.
   * Only one update is allowed per Profile, checked separately by updateServer by profileId (also applies to lines without a sourceServerId yet).
   */
  private assertLifecycleOperationCanStart(
    sourceServerId: string,
    kind: LifecycleOperationKind,
  ): void {
    const conflict = [...this.lifecycleOperationFlights].some(
      (flight) =>
        flight.sourceServerId === sourceServerId && (kind !== "update" || flight.kind !== "update"),
    );
    if (conflict) {
      throw new SourceServerLifecycleOperationInProgressError(`Source Server ${sourceServerId}`);
    }
  }

  /**
   * The only entry for registering a lifecycle operation flight. The caller must complete the mutex check first (re-checked after yielding execution) and register before writing the operation
   * log; the flight is removed by the same caller after the operation log finishes.
   */
  private registerLifecycleOperation(
    kind: LifecycleOperationKind,
    profileId: string,
    sourceServerId: string | undefined,
  ): LifecycleOperationFlight {
    const flight: LifecycleOperationFlight = {
      kind,
      profileId,
      sourceServerId,
      controller: new AbortController(),
    };
    this.lifecycleOperationFlights.add(flight);
    return flight;
  }

  private invalidateOnlineConnectionForLifecycleOperation(
    sourceServerId: string,
    online: OnlineConnection,
    operation: ExpectedDisconnectOperationKind,
  ): void {
    if (this.onlineBySourceServerId.get(sourceServerId) !== online) return;
    // Why: an explicit update used to only swap the Manager's physical connection without first invalidating the
    // logical workspace still pointing at the old services; after the update succeeded the UI saw online, but scoped RPC still hit the closed generation.
    // Remove the physical owner first and publish one Source-level invalidation, then release the connection, so the Registry can rotate generations fail-closed.
    this.onlineBySourceServerId.delete(sourceServerId);
    for (const profileId of online.profileIds) {
      this.setState(profileId, { state: expectedDisconnectProjection(operation), sourceServerId });
    }
    this.connectionInvalidatedEmitter.fire({ sourceServerId, reason: operation });
    online.projectSubscription?.dispose();
    online.connection.dispose();
  }

  private scheduleOnlineRetry(sourceServerId: string, attempt: number): void {
    const input = this.reconnectInputs.get(sourceServerId);
    const delay = ONLINE_RETRY_DELAYS_MS[attempt];
    if (!input || delay === undefined) {
      this.enterOfflineProbe(sourceServerId);
      return;
    }
    const existing = this.retryTimers.get(sourceServerId);
    if (existing) clearTimeout(existing);
    for (const profileId of this.profileIdsForSource(sourceServerId, input.profile.profileId)) {
      this.setState(profileId, {
        state: "retrying",
        sourceServerId,
        recoveryAttempt: attempt + 1,
        recoveryLimit: ONLINE_RETRY_DELAYS_MS.length,
      });
    }
    const timer = setTimeout(() => {
      this.retryTimers.delete(sourceServerId);
      void this.connectForSource(
        {
          profile: input.profile,
          target: input.target,
          context: input.context,
        },
        sourceServerId,
      ).catch((error) => {
        if (
          error instanceof SourceServerExplicitDisconnectError ||
          error instanceof SourceServerProfileRemovedError ||
          this.stopAutomaticRecoveryForTerminalFailure(sourceServerId, error)
        ) {
          return;
        }
        if (attempt + 1 < ONLINE_RETRY_DELAYS_MS.length) {
          this.scheduleOnlineRetry(sourceServerId, attempt + 1);
        } else {
          this.enterOfflineProbe(sourceServerId, error);
        }
      });
    }, delay);
    this.retryTimers.set(sourceServerId, timer);
  }

  private enterOfflineProbe(sourceServerId: string, error?: unknown): void {
    const input = this.reconnectInputs.get(sourceServerId);
    if (!input) return;
    const normalized = error === undefined ? undefined : normalizeRemoteConnectionError(error);
    if (normalized) {
      // Why: after the budget is exhausted the final cause only stayed in state.error, and the UI by contract does not show raw Host
      // text, leaving the diagnostic with no stable outlet. The terminal state logs one warn per round instead of writing to disk on every probe heartbeat.
      this.options.logWarn?.(
        `[source-server] recovery budget exhausted source=${sourceServerId}`,
        error instanceof Error ? error : new Error(normalized.message),
      );
    }
    const errorCode =
      normalized?.code &&
      normalized.code !== "remote-connection-unknown" &&
      isPublicSparkErrorCode(normalized.code)
        ? normalized.code
        : REMOTE_RECOVERY_BUDGET_EXHAUSTED_ERROR_CODE;
    for (const profileId of this.profileIdsForSource(sourceServerId, input.profile.profileId)) {
      this.setState(profileId, {
        state: "offline",
        sourceServerId,
        recoveryAttempt: ONLINE_RETRY_DELAYS_MS.length,
        recoveryLimit: ONLINE_RETRY_DELAYS_MS.length,
        recoveryBudgetExhausted: true,
        retryable: true,
        ...(normalized ? { error: normalized.message } : {}),
        ...(errorCode ? { errorCode } : {}),
      });
    }
    const existing = this.offlineProbeTimers.get(sourceServerId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.offlineProbeTimers.delete(sourceServerId);
      void this.connectForSource(
        {
          profile: input.profile,
          target: input.target,
          context: input.context,
        },
        sourceServerId,
      ).catch((error) => {
        if (
          error instanceof SourceServerExplicitDisconnectError ||
          error instanceof SourceServerProfileRemovedError ||
          this.stopAutomaticRecoveryForTerminalFailure(sourceServerId, error)
        ) {
          return;
        }
        this.enterOfflineProbe(sourceServerId, error);
      });
    }, OFFLINE_PROBE_INTERVAL_MS);
    this.offlineProbeTimers.set(sourceServerId, timer);
  }

  private stopAutomaticRecoveryForTerminalFailure(sourceServerId: string, error: unknown): boolean {
    const input = this.reconnectInputs.get(sourceServerId);
    const ownerState = input ? this.states.get(input.profile.profileId) : undefined;
    const normalized = normalizeRemoteConnectionError(error);
    if (
      readErrorRetryable(error) !== false &&
      !isAutomaticRecoveryUserActionCode(normalized.code) &&
      !isSourceServerAutomaticRecoveryTerminalState(ownerState)
    ) {
      return false;
    }
    // Why: the old recovery scheduling only recognized UpgradeRequired; other user actions and retryable:false
    // would be overwritten by the next retry/offline probe. The terminal state must cut off the automatic path before creating follow-up timers.
    this.clearRecoveryTimers(sourceServerId);
    if (input && !isSourceServerAutomaticRecoveryTerminalState(ownerState)) {
      this.setState(input.profile.profileId, {
        state: "failed",
        sourceServerId,
        ...this.compatibilityByProfileId.get(input.profile.profileId),
        error: normalized.message,
        ...(isPublicSparkErrorCode(normalized.code) ? { errorCode: normalized.code } : {}),
        retryable: false,
      });
    }
    if (input) {
      for (const profileId of this.profileIdsForSource(sourceServerId, input.profile.profileId)) {
        if (profileId === input.profile.profileId) continue;
        // Why: after Source-level recovery stops, a sibling Profile left in retrying would still make the aggregate state show
        // connecting, and its logical wrapper would never receive the terminal state. Only the real owner keeps an operable pending state.
        this.setState(profileId, {
          state: "offline",
          sourceServerId,
          error: normalized.message,
          ...(isPublicSparkErrorCode(normalized.code) ? { errorCode: normalized.code } : {}),
          retryable: false,
        });
      }
    }
    return true;
  }

  private profileIdsForSource(sourceServerId: string, fallbackProfileId: string): string[] {
    const remembered = this.profileIdsBySourceServerId.get(sourceServerId);
    return remembered && remembered.size > 0 ? [...remembered] : [fallbackProfileId];
  }

  private rememberSourceProfiles(sourceServerId: string, profileIds: Iterable<string>): void {
    const remembered = this.profileIdsBySourceServerId.get(sourceServerId) ?? new Set<string>();
    for (const profileId of profileIds) remembered.add(profileId);
    this.profileIdsBySourceServerId.set(sourceServerId, remembered);
  }

  private clearRecoveryTimers(sourceServerId: string): void {
    const retryTimer = this.retryTimers.get(sourceServerId);
    if (retryTimer) clearTimeout(retryTimer);
    this.retryTimers.delete(sourceServerId);
    const probeTimer = this.offlineProbeTimers.get(sourceServerId);
    if (probeTimer) clearTimeout(probeTimer);
    this.offlineProbeTimers.delete(sourceServerId);
  }

  private setState(
    profileId: string,
    patch: Omit<
      SourceServerConnectionStateSnapshot,
      "profileId" | "updatedAt" | "updateCancelable"
    >,
  ): void {
    const previous = this.states.get(profileId);
    const inheritedCompatibility =
      patch.state === "retrying" || patch.state === "offline" || patch.state === "updating"
        ? (this.compatibilityByProfileId.get(profileId) ??
          (previous ? preserveCompatibilityState(previous) : {}))
        : {};
    // Why (CR-02): updateCancelable used to be hand-written once when the update started. When the old online connection closed during the local download,
    // the connection-invalidation projection rewrote updating without that field, so the Host could still cancel while the snapshot said it could not.
    // Now derived from the update flight on every updating write: only an update in the local stage and not yet canceled carries it (R3 section 6.3).
    const updateCancelable =
      patch.state === "updating" &&
      [...this.lifecycleOperationFlights].some(
        (flight) =>
          flight.kind === "update" &&
          flight.profileId === profileId &&
          flight.localStageCancel?.signal.aborted === false,
      );
    const snapshot: SourceServerConnectionStateSnapshot = {
      profileId,
      // Recovery/offline/update are connection lifecycle states and produce no new version-compatibility fact; keep the last
      // Host handshake judgment so the UI does not lose the current/available/minimum version fields across state transitions.
      ...inheritedCompatibility,
      ...patch,
      ...(updateCancelable ? { updateCancelable: true } : {}),
      updatedAt: this.now(),
    };
    if (snapshot.currentVersion || snapshot.updateAvailability) {
      this.compatibilityByProfileId.set(profileId, preserveCompatibilityState(snapshot));
    }
    this.states.set(profileId, snapshot);
    if (previous?.state === "online" && snapshot.state !== "online" && previous.sourceServerId) {
      // Most-recently-online is the last online moment, not the handshake start time; failed retries must not disguise an offline device as just-online.
      void this.options.directory
        .recordLastOnline?.(previous.sourceServerId, snapshot.updatedAt)
        .catch((error: unknown) =>
          this.options.logWarn?.(
            "Failed to persist Source Server last online time",
            error instanceof Error ? error : new Error(String(error)),
          ),
        );
    }
    this.stateEmitter.fire(snapshot);
  }
}
