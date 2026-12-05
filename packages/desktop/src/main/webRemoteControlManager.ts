import type { RendererTelemetryEventPayload } from "@spark/shared";
/* eslint-disable max-lines -- The Web remote control manager carries external relay app payload routing and workspace bridge orchestration. */
import type { MessagePortMain, UtilityProcess as ElectronUtilityProcess } from "electron";
import { randomUUID } from "node:crypto";
import { MessagePortProtocol, type MessagePortLike, type MessagePortPayload } from "@spark/rpc";
import {
  createAcknowledgedWebRemoteControlRelayProtocol,
  type AcknowledgedWebRemoteControlRelayProtocolAdapter,
  type WebRemoteControlPayloadSendResult,
} from "@spark/client";
import {
  buildWebRemoteControlExternalQrUrl,
  buildWebRemoteControlBridgeResultTelemetry,
  buildWebRemoteControlPairResultTelemetry,
  classifyRemoteUsageError,
  parseRemoteWorkspaceIdentity,
  WEB_REMOTE_CONTROL_OUTBOUND_PAYLOAD_BUFFER_TIMEOUT_MS,
  type SparkEndpointUrls,
  type HostPreparedProjectWorkspace,
  type HostProjectWorkspaceNavigationInput,
  resolveUnrecognizedWebRemoteControlRequest,
  resolveWebRemoteControlWorkspaceKey,
  type WebRemoteControlAppPayload,
  type WebRemoteControlAuthStateChange,
  type WebRemoteControlContext,
  type WebRemoteControlExternalWorkspaceBridge,
  type WebRemoteControlFailure,
  type WebRemoteControlFailureReason,
  type WebRemoteControlMobileDeviceInfo,
  type WebRemoteControlMobileLogPayload,
  type WebRemoteControlMobileViewState,
  type WebRemoteControlMobileTaskViewUpdatePayload,
  type WebRemoteControlPlatformMethod,
  type WebRemoteControlPlatformMethodArgsMap,
  type WebRemoteControlPlatformMethodResultMap,
  type WebRemoteControlPlatformRequestPayload,
  type WebRemoteControlPlatformResponsePayload,
  type WebRemoteControlRpcTransportPayload,
  type WebRemoteControlStartResult,
  type WebRemoteControlStatus,
  type WebRemoteControlWindowBootstrapResult,
  type WebRemoteControlWorkspaceBridgeOpenPayload,
  type WebRemoteControlWorkspaceListResult,
  type WebRemoteControlWorkspaceTarget,
  type RemoteUsageRemoteKind,
  type TelemetryEventPayload,
  measureWebRemoteControlRpcRelayEnvelopeBytes,
} from "@spark/shared";
import { WebRemoteControlV2ConnectionError } from "@spark/shared/web-remote-relay";
import {
  WebRemoteControlDeviceTransport,
  MobilePushConnection,
  type WebRemoteControlDeviceTransportOptions,
  type WebRemoteControlDeviceTransportState,
  buildWebRemoteControlClientLanguageHeader,
  createWebRemoteControlV2Http,
  type WebRemoteControlLogin,
  createMobileLogPullCoordinator,
  MobileLogPullError,
  type MobileLogPullQuery,
  type MobileLogPullShard,
  type MobileLogPullSummary,
  type MobileLogSink,
} from "#src/main/web-remote-relay/index.js";
import type { WebRemoteControlDeviceStorage } from "#src/main/web-remote-relay/index.js";

import type { WebRemoteControlFeatureGate } from "./webRemoteControlFeatureGate.js";
import {
  respondToWebRemoteControlActionRequest,
  type RunWebRemoteControlRendererAction,
  type WebRemoteControlActionRequestPayload,
} from "#src/main/web-remote-relay/index.js";

interface WebRemoteControlHostAttachmentHandle {
  entryId: string;
  attachmentId: string;
  process: ElectronUtilityProcess;
  port: MessagePortMain;
  remoteKind?: RemoteUsageRemoteKind;
}

interface WorkspaceBridgeRuntime {
  terminalOwnerId?: string;
  bridgeSessionId: string;
  bridgeGeneration?: number;
  recoveryId?: string;
  hostEntryId: string;
  attachmentId: string;
  kind: "local" | "remote";
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  initialTaskId?: string;
  hostProtocol?: MessagePortProtocol;
  relayProtocol?: AcknowledgedWebRemoteControlRelayProtocolAdapter;
  disposeBridge?: () => void;
  readyAnnounced: boolean;
  degraded: boolean;
}

interface WebRemoteControlDeviceTransportLike {
  start(): void;
  sendPayload(payload: WebRemoteControlAppPayload): boolean;
  sendPayloadResult?(payload: WebRemoteControlAppPayload): WebRemoteControlPayloadSendResult;
  measurePayloadBytes?(payload: WebRemoteControlAppPayload): number;
  dispose(): void;
}

interface WebRemoteControlStartupRestoreContext {
  workspacePath: string;
  workspaceIdentity?: string;
  initialTaskId?: string;
}

export interface WebRemoteControlStartAuthorization {
  token: string;
  expiresAt: number;
  windowId: number;
  workspaceKey: string;
  remoteSessionId?: string;
}

const WEB_REMOTE_CONTROL_START_AUTHORIZATION_TTL_MS = 30_000;

interface WindowControlLifecycle {
  controller: AbortController;
  identity?: { userId: string; endpointOrigin: string };
}

interface WindowControlRuntime {
  terminalOwner?: { clientSessionId: string; id: string };
  windowId: number;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  initialTaskId?: string;
  theme?: WebRemoteControlContext["theme"];
  status: WebRemoteControlStatus["status"];
  error?: string;
  failure?: WebRemoteControlFailure;
  deviceSid: string;
  deviceMid: string;
  connectUrl: string;
  qrUrl: string;
  transport: WebRemoteControlDeviceTransportLike;
  mobileConnected: boolean;
  hasEverPaired: boolean;
  hasObservedSendReadyForPairing: boolean;
  transportState?: WebRemoteControlDeviceTransportState;
  mobileViewState?: WebRemoteControlMobileViewState;
  mobileTaskView?: NonNullable<WebRemoteControlStatus["mobileTaskView"]>;
  mobileTaskViewEpoch?: string;
  mobileTaskViewSeq?: number;
  mobileDeviceInfo?: WebRemoteControlMobileDeviceInfo;
  currentBridge?: WorkspaceBridgeRuntime;
  bridgeOpen?: {
    bridgeSessionId: string;
    bridgeGeneration?: number;
    intentKey: string;
    hostRequestId: string;
    preparingProject: boolean;
    promise: Promise<WebRemoteControlExternalWorkspaceBridge>;
  };
  pendingBridgeInvalidation?: Extract<
    WebRemoteControlAppPayload,
    { zcode_type: "bridge-degraded" }
  >;
  pendingOutboundPayloads: WebRemoteControlAppPayload[];
  pendingOutboundPayloadTimer?: ReturnType<typeof setTimeout>;
  mobileDisconnectGraceTimer?: ReturnType<typeof setTimeout>;
}

interface WebRemoteControlManagerDependencies {
  /** The current UI language (Main's currentApplicationLocale), for the X-Client-Language of Spark endpoint requests. */
  getClientLanguage?: () => string | undefined;
  getEndpointUrls?: () => Promise<SparkEndpointUrls> | SparkEndpointUrls;
  relayWsUrl: string;
  mobileRemoteControlUrl: string;
  deviceMid: string;
  deviceName: string;
  appVersion: string;
  getLogin(): Promise<WebRemoteControlLogin | undefined>;
  deviceStorage: WebRemoteControlDeviceStorage;
  startupRestoreStorageProvider: {
    load(): Promise<WebRemoteControlStartupRestoreContext | undefined>;
    save(context: WebRemoteControlStartupRestoreContext): Promise<void>;
    clear(): Promise<void>;
  };
  featureGate: WebRemoteControlFeatureGate;
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
  relayMessageLogger?: {
    info: (...args: unknown[]) => void;
  };
  platformHandlers: {
    [K in WebRemoteControlPlatformMethod]: (
      args: WebRemoteControlPlatformMethodArgsMap[K],
    ) => Promise<WebRemoteControlPlatformMethodResultMap[K]>;
  };
  reconnectWorkspace: (windowId: number, workspaceKey: string) => Promise<void>;
  /** Phone pin/archive/new local project go to the target window's Renderer for execution; absent, the three request kinds reply success:false. */
  runRendererAction?: RunWebRemoteControlRendererAction;
  prepareProjectWorkspace?: (
    windowId: number,
    project: HostProjectWorkspaceNavigationInput,
    requestId: string,
  ) => Promise<HostPreparedProjectWorkspace>;
  cancelProjectPreparation?: (windowId: number, requestId: string) => void;
  reportRemoteUsageEvent?: (windowId: number, event: TelemetryEventPayload) => void;
  reportRendererTelemetryEvent?: (event: RendererTelemetryEventPayload) => void;
  onStatusChanged?: (windowId: number, status: WebRemoteControlStatus) => void;
  attachWorkspaceHost: (
    windowId: number,
    context: WebRemoteControlContext & { kind: "local" | "remote"; terminalOwnerId?: string },
  ) => Promise<WebRemoteControlHostAttachmentHandle>;
  setTerminalOwner: (windowId: number, ownerId: string | null) => void;
  releaseWorkspaceHostAttachment: (attachmentId: string) => void;
  disposeWorkspaceHostAttachmentsForWindow: (windowId: number, reason: string) => void;
  disposeWorkspaceHostAttachmentsForRemoteSession: (
    remoteSessionId: string,
    reason: string,
  ) => void;
  createDeviceTransport?: (
    options: WebRemoteControlDeviceTransportOptions,
  ) => WebRemoteControlDeviceTransportLike;
  /** Phone real-time log (mobile-log) persistence; dropped outright when not injected. */
  mobileLogSink?: Pick<MobileLogSink, "append">;
  /** The per-shard timeout of phone log pulls (injected in unit tests). */
  mobileLogPullShardTimeoutMs?: number;
}

/** The target connections whose phone logs can be pulled. */
export interface WebRemoteControlMobileLogPullTarget {
  windowId: number;
  deviceLabel: string;
}

// Bugfix: the external relay's first auth is hit by edge-layer cold starts and network jitter, measured slightly over 15s.
// Wait up to 30s here, avoiding destroying a usable connection too early when the device is about to enter waiting_terminal.
const EXTERNAL_RELAY_QR_READY_TIMEOUT_MS = 30_000;
const MOBILE_DISCONNECT_STATUS_GRACE_MS = 3_000;

function createFailure(
  reason: WebRemoteControlFailureReason,
  message?: string,
): WebRemoteControlFailure {
  return { reason, message };
}

function getErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function mapWorkspaceBridgeFailureReason(error: unknown): WebRemoteControlFailureReason {
  switch (getErrorCode(error)) {
    case "DESKTOP_HOST_MISSING":
      return "desktop-disconnected";
    case "REMOTE_SESSION_MISSING":
    case "REMOTE_SESSION_WINDOW_MISMATCH":
      return "workspace-closed";
    case "REMOTE_WORKSPACE_IDENTITY_MISSING":
    case "REMOTE_WORKSPACE_IDENTITY_MISMATCH":
      return "unsupported-action";
    default:
      return "unexpected-error";
  }
}

function wrapElectronPort(port: MessagePortMain): MessagePortLike {
  return {
    addEventListener(_type: "message", listener: (e: { data: MessagePortPayload }) => void) {
      port.on("message", listener);
    },
    removeEventListener(_type: "message", listener: (e: { data: MessagePortPayload }) => void) {
      port.off("message", listener);
    },
    postMessage(data: MessagePortPayload) {
      port.postMessage(data);
    },
    start() {
      port.start();
    },
    close() {
      port.close();
    },
  };
}

function getPathLabel(workspacePath: string): string {
  const normalized = workspacePath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  return segments[segments.length - 1] ?? workspacePath;
}

function isBridgeableRemoteTarget(target: WebRemoteControlWorkspaceTarget): boolean {
  return target.kind !== "remote" || Boolean(target.workspaceIdentity && target.remoteSessionId);
}

function toExternalBridge(
  runtime: WorkspaceBridgeRuntime,
): WebRemoteControlExternalWorkspaceBridge {
  const base = {
    ...(runtime.terminalOwnerId ? { terminalOwnerId: runtime.terminalOwnerId } : {}),
    bridgeSessionId: runtime.bridgeSessionId,
    ...(runtime.bridgeGeneration !== undefined
      ? { bridgeGeneration: runtime.bridgeGeneration }
      : {}),
    ...(runtime.recoveryId ? { recoveryId: runtime.recoveryId } : {}),
    workspaceKey: runtime.workspaceKey,
    workspacePath: runtime.workspacePath,
    initialTaskId: runtime.initialTaskId,
  };

  if (runtime.kind === "remote") {
    if (!runtime.workspaceIdentity || !runtime.remoteSessionId) {
      throw new Error("The remote workspace bridge is missing workspaceIdentity or remoteSessionId.");
    }
    return {
      ...base,
      kind: "remote",
      workspaceIdentity: runtime.workspaceIdentity,
      remoteSessionId: runtime.remoteSessionId,
      capabilities: { windowProjectDirectory: true },
    };
  }

  return {
    ...base,
    kind: "local",
  };
}

export function createWebRemoteControlManager(dependencies: WebRemoteControlManagerDependencies) {
  const runtimes = new Map<number, WindowControlRuntime>();
  // Identity binding and the cancel token cover the whole lifecycle from first start to connection release; JWTs are never cached.
  const windowLifecycles = new Map<number, WindowControlLifecycle>();
  const authRequiredWindows = new Set<number>();
  let registrationQueue: Promise<unknown> = Promise.resolve();
  const startAuthorizations = new Map<string, WebRemoteControlStartAuthorization>();
  const availableWorkspacesByWindowId = new Map<number, WebRemoteControlWorkspaceTarget[]>();
  const mobileLogPulls = createMobileLogPullCoordinator({
    shardTimeoutMs: dependencies.mobileLogPullShardTimeoutMs,
  });

  function reportRemoteUsageEvent(windowId: number, event: TelemetryEventPayload): void {
    try {
      dependencies.reportRemoteUsageEvent?.(windowId, event);
    } catch (error) {
      // Telemetry is a side-channel capability; no exception may change the business result of remote-control pairing and bridge.
      dependencies.logger.warn("[web-remote-control] remote usage telemetry failed", {
        elementName: event.elementName,
        error,
      });
    }
  }

  function resolveRemoteKind(
    target: WebRemoteControlWorkspaceTarget,
    acquired?: WebRemoteControlHostAttachmentHandle,
  ): RemoteUsageRemoteKind | undefined {
    if (target.kind !== "remote") {
      return undefined;
    }
    return (
      acquired?.remoteKind ??
      (target.workspaceIdentity
        ? parseRemoteWorkspaceIdentity(target.workspaceIdentity)?.kind
        : undefined)
    );
  }

  function resolveRuntimeWorkspaceDimensions(runtime: WindowControlRuntime): {
    workspaceKind: "local" | "remote";
    remoteKind?: RemoteUsageRemoteKind;
  } {
    const remoteKind = runtime.workspaceIdentity
      ? parseRemoteWorkspaceIdentity(runtime.workspaceIdentity)?.kind
      : undefined;
    return {
      workspaceKind:
        runtime.workspaceIdentity?.trim() || runtime.remoteSessionId ? "remote" : "local",
      remoteKind,
    };
  }
  /**
   * Bugfix: a 401 denies only the JWT the request was sent with. The old implementation treated an in-flight old JWT's 401 as the current login being invalid,
   * so when the old request returned right after the same account re-logged in (signed-in already handled), remote control stuck at auth-required, needing a second login notification.
   * Here the credential reader currentLogin cross-checks: when the JWT has been replaced, it turns retryable, and transport re-applies with the new JWT after backoff;
   * an account or endpoint change still has currentLogin throw auth-required, and only an unchanged JWT keeps the original 401.
   */
  async function retryIfJwtReplaced<T>(
    currentLogin: () => Promise<WebRemoteControlLogin>,
    used: WebRemoteControlLogin,
    request: () => Promise<T>,
  ): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof WebRemoteControlV2ConnectionError) || error.reason !== "auth-required")
        throw error;
      if ((await currentLogin()).jwt !== used.jwt)
        throw new WebRemoteControlV2ConnectionError("relay-unavailable", true);
      throw error;
    }
  }
  function resolveRegistration(
    currentLogin: () => Promise<WebRemoteControlLogin>,
    origin: string,
    force: boolean,
    registrationSignal: AbortSignal,
  ) {
    const http = createWebRemoteControlV2Http(origin, fetch, dependencies.getClientLanguage);
    // One manager reads/updates identity serially, avoiding multiple windows' first starts each overwriting the persisted SID.
    const operation = registrationQueue.then(async () => {
      const current = await currentLogin();
      const stored = await dependencies.deviceStorage.load();
      registrationSignal.throwIfAborted();
      if (!force && stored?.userId === current.userId && stored.endpointOrigin === origin)
        return stored.deviceSid;
      if (stored?.endpointOrigin === origin) {
        try {
          await http.delete(stored.deviceSid, current.jwt, registrationSignal);
        } catch {
          dependencies.logger.warn("[web-remote-control] V2 old device cleanup failed");
        }
      }
      registrationSignal.throwIfAborted();
      const deviceSid = await retryIfJwtReplaced(currentLogin, current, () =>
        http.register(dependencies.deviceMid, current.jwt, registrationSignal),
      );
      await currentLogin();
      registrationSignal.throwIfAborted();
      try {
        await dependencies.deviceStorage.save({
          deviceSid,
          userId: current.userId,
          endpointOrigin: origin,
        });
      } catch (error) {
        // A save failure is not a network fault; a bare error would make transport register a new SID on every backoff, leaving orphan devices.
        // The new SID is not connected yet: best-effort revoke the remote registration first, then end this start with a non-retryable error.
        dependencies.logger.error(
          "[web-remote-control] V2 device identity persistence failed",
          error,
        );
        try {
          await http.delete(deviceSid, current.jwt, registrationSignal);
        } catch {
          dependencies.logger.warn("[web-remote-control] V2 new device cleanup failed");
        }
        throw new WebRemoteControlV2ConnectionError("relay-unavailable");
      }
      registrationSignal.throwIfAborted();
      dependencies.logger.info("[web-remote-control] V2 device registered");
      return deviceSid;
    });
    registrationQueue = operation.catch(() => {});
    return operation;
  }
  const notificationConnection = new MobilePushConnection(async (signal) => {
    const login = await dependencies.getLogin();
    const endpoint = await dependencies.getEndpointUrls?.();
    signal.throwIfAborted();
    if (!login?.jwt || !login.userId || !dependencies.featureGate.isEnabled()) return null;
    const origin = new URL(endpoint?.origin ?? dependencies.mobileRemoteControlUrl).origin;
    const http = createWebRemoteControlV2Http(origin, fetch, dependencies.getClientLanguage);
    let supported = false,
      status: "available" | "unavailable" | "unknown" = "unknown";
    try {
      const response = await fetch(new URL("/api/v1/remote/notification/status", origin), {
        // This fetches directly, bypassing NodeApiClient's source headers; it used to carry no X-Client-Language at all.
        headers: {
          Authorization: `Bearer ${login.jwt}`,
          ...buildWebRemoteControlClientLanguageHeader(dependencies.getClientLanguage),
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        redirect: "error",
      });
      if (response.ok) {
        const body = (await response.json()) as {
          code?: number;
          data?: { protocol_version?: number; event_transport?: string; status?: string };
        };
        supported =
          body.code === 0 &&
          body.data?.protocol_version === 1 &&
          body.data?.event_transport === "http";
        if (
          supported &&
          (body.data?.status === "available" ||
            body.data?.status === "unavailable" ||
            body.data?.status === "unknown")
        )
          status = body.data.status;
      }
    } catch {
      signal.throwIfAborted();
    }
    const currentLogin = async () => {
      const current = await dependencies.getLogin();
      const endpointNow = await dependencies.getEndpointUrls?.();
      signal.throwIfAborted();
      if (
        !current?.jwt ||
        current.userId !== login.userId ||
        new URL(endpointNow?.origin ?? dependencies.mobileRemoteControlUrl).origin !== origin
      )
        throw new WebRemoteControlV2ConnectionError("auth-required");
      return current;
    };
    return {
      identity: `${origin}:${login.userId}`,
      report: async (event, reportSignal) => {
        // The total budget covers device registration and sync push; the clock must not restart after registration.
        const requestSignal = AbortSignal.any([signal, reportSignal, AbortSignal.timeout(20_000)]);
        const sid = await resolveRegistration(currentLogin, origin, false, requestSignal);
        const current = await currentLogin();
        requestSignal.throwIfAborted();
        return http.reportNotification(sid, event, current.jwt, requestSignal);
      },
      supported,
      status,
    };
  }, dependencies.logger);
  const pushedWorkspaceListSignaturesByWindowId = new Map<number, string>();
  let startupRestoreClaimed = false;
  let lifecycleRevision = 0;
  let authNotificationRevision = 0;

  function createTransport(options: WebRemoteControlDeviceTransportOptions) {
    return dependencies.createDeviceTransport
      ? dependencies.createDeviceTransport(options)
      : new WebRemoteControlDeviceTransport(options);
  }

  function clearStartAuthorizationsForWindow(windowId: number): void {
    for (const [token, authorization] of startAuthorizations) {
      if (authorization.windowId === windowId) {
        startAuthorizations.delete(token);
      }
    }
  }

  function authorizeStart(
    windowId: number,
    context: WebRemoteControlContext,
  ): WebRemoteControlStartAuthorization {
    const now = Date.now();
    // One window keeps only the internal ticket of its latest IPC dispatch, avoiding old requests coexisting with the new workspace context.
    clearStartAuthorizationsForWindow(windowId);
    for (const [token, authorization] of startAuthorizations) {
      if (authorization.expiresAt <= now) {
        startAuthorizations.delete(token);
      }
    }

    const authorization: WebRemoteControlStartAuthorization = {
      token: randomUUID(),
      expiresAt: now + WEB_REMOTE_CONTROL_START_AUTHORIZATION_TTL_MS,
      windowId,
      workspaceKey: resolveWebRemoteControlWorkspaceKey(context),
      ...(context.remoteSessionId ? { remoteSessionId: context.remoteSessionId } : {}),
    };
    startAuthorizations.set(authorization.token, authorization);
    return authorization;
  }

  function consumeStartAuthorization(
    windowId: number,
    context: WebRemoteControlContext,
    authorization: WebRemoteControlStartAuthorization,
  ): void {
    const stored = startAuthorizations.get(authorization.token);
    startAuthorizations.delete(authorization.token);
    if (!stored || stored !== authorization) {
      throw new Error("Web remote control authorization is invalid or already used");
    }
    if (stored.expiresAt <= Date.now()) {
      throw new Error("Web remote control authorization expired");
    }
    if (
      stored.windowId !== windowId ||
      stored.workspaceKey !== resolveWebRemoteControlWorkspaceKey(context) ||
      stored.remoteSessionId !== context.remoteSessionId
    ) {
      throw new Error("Web remote control authorization target mismatch");
    }
  }

  function disposeRuntimeBridgeResources(runtime: WindowControlRuntime): void {
    clearMobileTaskView(runtime);
    const bridge = runtime.currentBridge;
    if (!bridge) {
      return;
    }

    bridge.disposeBridge?.();
    bridge.disposeBridge = undefined;
    bridge.relayProtocol?.dispose();
    bridge.relayProtocol = undefined;
    try {
      bridge.hostProtocol?.disconnect();
    } catch {
      // When MessagePortProtocol is already closed, a dispose failure does not affect the main flow.
    }
    if (bridge.attachmentId) {
      dependencies.releaseWorkspaceHostAttachment(bridge.attachmentId);
    }

    runtime.currentBridge = undefined;
  }

  function endTerminalOwner(runtime: WindowControlRuntime): void {
    const hadOwner = runtime.terminalOwner !== undefined;
    runtime.terminalOwner = undefined;
    // Old clients have no page owner, but a confirmed disconnect must still end the attachment to reclaim its independent terminal scope.
    // Revoke the in-flight open at the same time, so a late attachment can only release, never re-attach.
    // Ending an owner first revokes in-flight navigation; a late attachment must not re-attach the already-reclaimed PTY.
    cancelBridgeOpen(runtime);
    const bridge = runtime.currentBridge;
    if (bridge) {
      runtime.pendingBridgeInvalidation = {
        zcode_type: "bridge-degraded",
        bridgeSessionId: bridge.bridgeSessionId,
        bridgeGeneration: bridge.bridgeGeneration,
        recoveryId: bridge.recoveryId,
        reason: "terminal-owner-ended",
      };
    }
    disposeRuntimeBridgeResources(runtime);
    if (hadOwner) dependencies.setTerminalOwner(runtime.windowId, null);
    sendPendingBridgeInvalidation(runtime);
  }

  function ensureTerminalOwner(runtime: WindowControlRuntime, clientSessionId?: string): void {
    if (!clientSessionId) {
      // Old pages have no claim protocol and cannot inherit the previous page's owner; fall back to attachment reclamation.
      // bootstrap is a claim/read, not a disconnect event; an old client repeating bootstrap must not destroy its active bridge.
      if (runtime.terminalOwner) endTerminalOwner(runtime);
      return;
    }
    if (runtime.terminalOwner?.clientSessionId === clientSessionId) return;
    endTerminalOwner(runtime);
    const id = randomUUID();
    runtime.terminalOwner = { clientSessionId, id };
    dependencies.setTerminalOwner(runtime.windowId, id);
  }

  function isCurrentBridgeRuntime(
    runtime: WindowControlRuntime,
    bridge: WorkspaceBridgeRuntime,
  ): boolean {
    return runtimes.get(runtime.windowId) === runtime && runtime.currentBridge === bridge;
  }

  function degradeBridgeAfterRawFault(
    runtime: WindowControlRuntime,
    bridge: WorkspaceBridgeRuntime,
    reasonCode: string,
  ): void {
    if (!isCurrentBridgeRuntime(runtime, bridge) || bridge.degraded) return;
    bridge.degraded = true;
    dependencies.logger.warn("[web-remote-control] raw relay bridge degraded", {
      windowId: runtime.windowId,
      session: runtime.deviceSid,
      bridgeSessionId: bridge.bridgeSessionId,
      bridgeGeneration: bridge.bridgeGeneration,
      recoveryId: bridge.recoveryId,
      reasonCode,
    });
    runtime.pendingBridgeInvalidation = {
      zcode_type: "bridge-degraded",
      bridgeSessionId: bridge.bridgeSessionId,
      ...(bridge.bridgeGeneration === undefined
        ? {}
        : { bridgeGeneration: bridge.bridgeGeneration }),
      ...(bridge.recoveryId ? { recoveryId: bridge.recoveryId } : {}),
      // Bugfix: faults like checksum/oversize/future ACK must not masquerade as a frame gap;
      // app control carries only a generic recovery reason; the typed reasonCode stays in the security log above.
      reason: "rpc-transport-fault",
    };
    // Bug cause: after degraded, both raw ends are forbidden from forwarding further; keeping the old attachment would only leak
    // scoped subscriptions. The physical Host/Agent is unaffected; only the phone's short-lived attachment is released.
    disposeRuntimeBridgeResources(runtime);
    sendPendingBridgeInvalidation(runtime);
  }

  function clearPendingOutboundPayloadTimer(runtime: WindowControlRuntime): void {
    if (!runtime.pendingOutboundPayloadTimer) {
      return;
    }
    clearTimeout(runtime.pendingOutboundPayloadTimer);
    runtime.pendingOutboundPayloadTimer = undefined;
  }

  function clearMobileDisconnectGraceTimer(runtime: WindowControlRuntime): void {
    if (!runtime.mobileDisconnectGraceTimer) {
      return;
    }
    clearTimeout(runtime.mobileDisconnectGraceTimer);
    runtime.mobileDisconnectGraceTimer = undefined;
  }

  function buildRuntimeStatus(runtime: WindowControlRuntime): WebRemoteControlStatus {
    const target = getRuntimeStatusTarget(runtime);
    return {
      status: runtime.status,
      sessionId: runtime.deviceSid,
      windowControlSessionId: runtime.deviceSid,
      mobileConnected: runtime.mobileConnected,
      mobileViewState: runtime.mobileViewState,
      mobileTaskView: runtime.mobileTaskView ?? null,
      mobileDeviceInfo: runtime.mobileDeviceInfo,
      qrUrl: runtime.qrUrl,
      connectUrl: runtime.connectUrl,
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      remoteSessionId: target.remoteSessionId,
      initialTaskId: runtime.currentBridge?.initialTaskId ?? runtime.initialTaskId,
      error: runtime.error,
      failure: runtime.failure,
    };
  }

  function emitRuntimeStatus(runtime: WindowControlRuntime): void {
    dependencies.onStatusChanged?.(runtime.windowId, buildRuntimeStatus(runtime));
  }

  function clearMobileTaskView(runtime: WindowControlRuntime): void {
    if (!runtime.mobileTaskView) return;
    runtime.mobileTaskView = undefined;
    emitRuntimeStatus(runtime);
  }

  function requestMobileTaskView(runtime: WindowControlRuntime): void {
    if (runtime.transportState !== "paired" || !runtime.mobileTaskViewEpoch) return;
    sendAppPayload(runtime, {
      zcode_type: "mobile-task-view-request",
      epoch: runtime.mobileTaskViewEpoch,
    });
  }

  function emitIdleStatus(windowId: number): void {
    dependencies.onStatusChanged?.(windowId, { status: "idle" });
  }

  function scheduleMobileDisconnectGrace(runtime: WindowControlRuntime): void {
    if (runtime.mobileDisconnectGraceTimer) {
      return;
    }
    runtime.mobileDisconnectGraceTimer = setTimeout(() => {
      runtime.mobileDisconnectGraceTimer = undefined;
      if (runtimes.get(runtime.windowId) !== runtime || runtime.status === "error") {
        return;
      }
      endTerminalOwner(runtime);
      runtime.status = "running";
      runtime.mobileConnected = false;
      emitRuntimeStatus(runtime);
    }, MOBILE_DISCONNECT_STATUS_GRACE_MS);
  }

  function schedulePendingOutboundPayloadTimeout(runtime: WindowControlRuntime): void {
    if (runtime.pendingOutboundPayloadTimer || runtime.pendingOutboundPayloads.length === 0) {
      return;
    }
    runtime.pendingOutboundPayloadTimer = setTimeout(() => {
      runtime.pendingOutboundPayloadTimer = undefined;
      const droppedCount = runtime.pendingOutboundPayloads.splice(0).length;
      dependencies.logger.warn("[web-remote-control] dropped buffered outbound payloads", {
        windowId: runtime.windowId,
        session: runtime.deviceSid,
        droppedCount,
      });
    }, WEB_REMOTE_CONTROL_OUTBOUND_PAYLOAD_BUFFER_TIMEOUT_MS);
  }

  function sendPayloadToTransport(
    runtime: WindowControlRuntime,
    payload: WebRemoteControlAppPayload,
  ): WebRemoteControlPayloadSendResult {
    if (runtime.transport.sendPayloadResult) {
      return runtime.transport.sendPayloadResult(payload);
    }
    return runtime.transport.sendPayload(payload)
      ? { kind: "sent", bytes: 0 }
      : { kind: "unavailable" };
  }

  function sendPendingBridgeInvalidation(runtime: WindowControlRuntime): void {
    const payload = runtime.pendingBridgeInvalidation;
    if (!payload) return;
    const result = sendPayloadToTransport(runtime, payload);
    if (result.kind === "oversize") {
      dependencies.logger.error("[web-remote-control] bridge invalidation is oversized", {
        bridgeSessionId: payload.bridgeSessionId,
        bytes: result.bytes,
        maxBytes: result.maxBytes,
      });
    }
    // Keep the latch when unavailable; also keep it after sent, until the phone opens again with a new bridge identity.
  }

  function bufferOutboundPayload(
    runtime: WindowControlRuntime,
    payload: WebRemoteControlAppPayload,
  ): void {
    if (runtime.pendingOutboundPayloads.length >= 50) {
      const droppedCount = runtime.pendingOutboundPayloads.length + 1;
      runtime.pendingOutboundPayloads.length = 0;
      clearPendingOutboundPayloadTimer(runtime);
      dependencies.logger.warn("[web-remote-control] dropped overflowing outbound payloads", {
        windowId: runtime.windowId,
        session: runtime.deviceSid,
        droppedCount,
      });
      return;
    }
    runtime.pendingOutboundPayloads.push(payload);
    schedulePendingOutboundPayloadTimeout(runtime);
  }

  function flushPendingOutboundPayloads(runtime: WindowControlRuntime): void {
    while (runtime.pendingOutboundPayloads.length > 0) {
      const payload = runtime.pendingOutboundPayloads[0];
      if (!payload) {
        break;
      }
      const result = sendPayloadToTransport(runtime, payload);
      if (result.kind === "unavailable") {
        schedulePendingOutboundPayloadTimeout(runtime);
        return;
      }
      if (result.kind === "oversize") {
        // Bugfix: permanent oversize must not masquerade as temporarily unsendable and re-enter the 50-item buffer repeatedly.
        dependencies.logger.warn("[web-remote-control] dropped oversize app payload", {
          zcodeType: payload.zcode_type,
          bytes: result.bytes,
          maxBytes: result.maxBytes,
        });
      }
      runtime.pendingOutboundPayloads.shift();
    }
    clearPendingOutboundPayloadTimer(runtime);
  }

  function sendAppPayload(
    runtime: WindowControlRuntime,
    payload: WebRemoteControlAppPayload,
  ): void {
    if (runtime.pendingOutboundPayloads.length > 0) {
      bufferOutboundPayload(runtime, payload);
      flushPendingOutboundPayloads(runtime);
      return;
    }
    const result = sendPayloadToTransport(runtime, payload);
    if (result.kind === "sent") {
      return;
    }
    if (result.kind === "oversize") {
      dependencies.logger.warn("[web-remote-control] rejected oversize app payload", {
        zcodeType: payload.zcode_type,
        bytes: result.bytes,
        maxBytes: result.maxBytes,
      });
      return;
    }
    // Bugfix: sendPayload returns false inside the relay suspect window.
    // Response/RPC frames sent by desktop must not be dropped silently; buffer them briefly and flush once paired recovers.
    bufferOutboundPayload(runtime, payload);
  }

  function preserveWindowRuntimeFailure(
    windowId: number,
    runtime: WindowControlRuntime,
    reason: string,
    failure: WebRemoteControlFailure,
  ): void {
    if (runtime.status === "error" && runtime.failure?.reason === failure.reason) {
      return;
    }

    sendAppPayload(runtime, {
      zcode_type: "app-error",
      reason: failure.reason,
      error: failure.message ?? failure.reason,
    });
    endTerminalOwner(runtime);
    cancelBridgeOpen(runtime);
    disposeRuntimeBridgeResources(runtime);
    clearPendingOutboundPayloadTimer(runtime);
    clearMobileDisconnectGraceTimer(runtime);
    runtime.pendingOutboundPayloads.length = 0;
    runtime.transport.dispose();
    mobileLogPulls.cancelOwner(runtime, `remote control closed: ${failure.reason}`);
    runtime.status = "error";
    runtime.mobileConnected = false;
    runtime.error = failure.message;
    runtime.failure = failure;
    runtimes.set(windowId, runtime);
    dependencies.logger.warn(
      `[web-remote-control] runtime closed window=${windowId} session=${runtime.deviceSid} reason=${reason} failure=${failure.reason} message=${failure.message ?? "<none>"}`,
    );
    emitRuntimeStatus(runtime);
  }

  async function stopWindowRuntime(windowId: number, reason: string): Promise<void> {
    windowLifecycles.get(windowId)?.controller.abort();
    windowLifecycles.delete(windowId);
    const runtime = runtimes.get(windowId);
    if (!runtime) {
      return;
    }

    sendAppPayload(runtime, {
      zcode_type: "app-error",
      reason: "desktop-disconnected",
      error: "Desktop disconnected this Web remote control session.",
    });
    runtimes.delete(windowId);
    pushedWorkspaceListSignaturesByWindowId.delete(windowId);
    endTerminalOwner(runtime);
    cancelBridgeOpen(runtime);
    disposeRuntimeBridgeResources(runtime);
    clearPendingOutboundPayloadTimer(runtime);
    clearMobileDisconnectGraceTimer(runtime);
    runtime.pendingOutboundPayloads.length = 0;
    runtime.transport.dispose();
    mobileLogPulls.cancelOwner(runtime, `remote control stopped: ${reason}`);
    dependencies.disposeWorkspaceHostAttachmentsForWindow(windowId, reason);

    dependencies.logger.info(
      `[web-remote-control] stopped window=${windowId} session=${runtime.deviceSid} reason=${reason}`,
    );
    emitIdleStatus(windowId);
  }

  function requireAuthentication(windowId: number): void {
    void stopWindowRuntime(windowId, "auth-required");
    authRequiredWindows.add(windowId);
    startupRestoreClaimed = false;
    dependencies.onStatusChanged?.(windowId, { status: "auth-required" });
  }

  function getRuntimeWorkspaceTarget(
    runtime: WindowControlRuntime,
  ): WebRemoteControlWorkspaceTarget {
    const bridge = runtime.currentBridge;
    if (bridge) {
      return {
        workspacePath: bridge.workspacePath,
        workspaceIdentity: bridge.workspaceIdentity,
        remoteSessionId: bridge.remoteSessionId,
        label: getPathLabel(bridge.workspacePath),
        kind: bridge.kind,
      };
    }

    return {
      workspacePath: runtime.workspacePath,
      workspaceIdentity: runtime.workspaceIdentity,
      remoteSessionId: runtime.remoteSessionId,
      label: getPathLabel(runtime.workspacePath),
      kind: runtime.remoteSessionId || runtime.workspaceIdentity ? "remote" : "local",
    };
  }

  // Bugfix: remote control may start with a remote target not yet connected (on restart recovery the remote has not reconnected yet). runtime's remoteSessionId
  // used to be written once at start and never updated when the remote connected later: the desktop dialog restarted device relay as a "different target",
  // and initialViewState lost initialTaskId because the target could not be bridged. The window snapshot is the sole source of workspace connection identity:
  // when the target is in the snapshot, runtime follows it; when it is not, there is no new fact and the original value stays.
  function syncRuntimeRemoteSession(runtime: WindowControlRuntime): boolean {
    if (!runtime.workspaceIdentity) return false;
    const workspaceKey = resolveWebRemoteControlWorkspaceKey(runtime);
    const workspace = availableWorkspacesByWindowId
      .get(runtime.windowId)
      ?.find((candidate) => resolveWebRemoteControlWorkspaceKey(candidate) === workspaceKey);
    if (!workspace || workspace.remoteSessionId === runtime.remoteSessionId) return false;
    runtime.remoteSessionId = workspace.remoteSessionId;
    return true;
  }

  function getRuntimeStatusTarget(runtime: WindowControlRuntime): WebRemoteControlWorkspaceTarget {
    // Bugfix: the phone can switch to another workspace in the window within the same remote-control session.
    // getStatus() used to reuse the current bridge target, so the desktop popover polling by the startup workspace misjudged it as "not the same session",
    // and reopening the popover restarted remote control and kicked the phone offline. The status interface keeps the window remote-control session's original target;
    // the phone's current workspace is still expressed through mobileViewState / workspace list.
    return {
      workspacePath: runtime.workspacePath,
      workspaceIdentity: runtime.workspaceIdentity,
      remoteSessionId: runtime.remoteSessionId,
      label: getPathLabel(runtime.workspacePath),
      kind: runtime.remoteSessionId || runtime.workspaceIdentity ? "remote" : "local",
    };
  }

  function getAvailableWorkspaces(
    runtime: WindowControlRuntime,
  ): WebRemoteControlWorkspaceTarget[] {
    const workspaceByKey = new Map<string, WebRemoteControlWorkspaceTarget>();

    for (const workspace of availableWorkspacesByWindowId.get(runtime.windowId) ?? []) {
      // Bugfix: the phone's workspace list needs to show disconnected SSH projects the same as desktop.
      // Only the list item is kept here; creating the bridge still validates remoteSessionId, avoiding an unconnected project opening a chat directly.
      workspaceByKey.set(resolveWebRemoteControlWorkspaceKey(workspace), workspace);
    }

    const currentTarget = getRuntimeWorkspaceTarget(runtime);
    if (isBridgeableRemoteTarget(currentTarget)) {
      const currentKey = resolveWebRemoteControlWorkspaceKey(currentTarget);
      if (!workspaceByKey.has(currentKey)) {
        workspaceByKey.set(currentKey, currentTarget);
      }
    }

    return [...workspaceByKey.values()];
  }

  function getRuntimeInitialViewState(
    runtime: WindowControlRuntime,
  ): WebRemoteControlMobileViewState | undefined {
    const activeTarget = getRuntimeWorkspaceTarget(runtime);
    if (!runtime.initialTaskId || !isBridgeableRemoteTarget(activeTarget)) {
      return undefined;
    }

    return {
      activeWorkspaceKey: resolveWebRemoteControlWorkspaceKey(activeTarget),
      activeTaskId: runtime.initialTaskId,
      updatedAt: Date.now(),
    };
  }

  function buildBootstrapResult(
    runtime: WindowControlRuntime,
  ): WebRemoteControlWindowBootstrapResult {
    return {
      windowControlSessionId: runtime.deviceSid,
      desktopAppVersion: dependencies.appVersion,
      workspaces: getAvailableWorkspaces(runtime),
      initialViewState: getRuntimeInitialViewState(runtime),
      mobileViewState: runtime.mobileViewState,
      mobileTaskViewEpoch: runtime.mobileTaskViewEpoch,
    };
  }

  function buildWorkspaceListResult(
    runtime: WindowControlRuntime,
  ): WebRemoteControlWorkspaceListResult {
    const activeTarget = getRuntimeWorkspaceTarget(runtime);
    const initialViewState = getRuntimeInitialViewState(runtime);
    return {
      workspaces: getAvailableWorkspaces(runtime),
      activeWorkspaceKey:
        runtime.mobileViewState?.activeWorkspaceKey ??
        initialViewState?.activeWorkspaceKey ??
        resolveWebRemoteControlWorkspaceKey(activeTarget),
      activeTaskId:
        runtime.mobileViewState?.activeTaskId ??
        runtime.currentBridge?.initialTaskId ??
        initialViewState?.activeTaskId,
    };
  }

  function buildWorkspaceListPushSignature(result: WebRemoteControlWorkspaceListResult): string {
    const workspaceSignatureEntries = result.workspaces
      .map((workspace) => {
        const workspaceKey = resolveWebRemoteControlWorkspaceKey(workspace);
        return JSON.stringify([
          workspaceKey,
          workspace.kind,
          workspace.connectionState ?? "connected",
          workspace.remoteSessionId ?? "",
          // Bugfix: connection state is more than enum values; the error reason can also change within the same disconnected state,
          // and the phone workspace card shows lastConnectionError directly, so a new snapshot must fire.
          workspace.lastConnectionError ?? "",
        ]);
      })
      .sort();

    // Bugfix: title / connection error are arbitrary user-visible strings and must no longer be joined into a tuple with control characters;
    // otherwise field values containing the separator could give different snapshots the same signature. A JSON tuple keeps field boundaries and still ignores array order.
    return JSON.stringify(workspaceSignatureEntries);
  }

  function pushWorkspaceListUpdated(runtime: WindowControlRuntime, force = false): void {
    const result = buildWorkspaceListResult(runtime);
    const signature = buildWorkspaceListPushSignature(result);
    // force: after the phone creates a project the list may be unchanged (a project is not necessarily in a tab); a push is still needed to drive the phone to re-read the project tree.
    if (!force && pushedWorkspaceListSignaturesByWindowId.get(runtime.windowId) === signature) {
      return;
    }

    pushedWorkspaceListSignaturesByWindowId.set(runtime.windowId, signature);
    sendAppPayload(runtime, {
      zcode_type: "workspace-list-updated",
      result,
    });
  }

  async function respondToPlatformRequest(
    runtime: WindowControlRuntime,
    request: WebRemoteControlPlatformRequestPayload,
  ): Promise<void> {
    let response: WebRemoteControlPlatformResponsePayload;

    try {
      const result = await dependencies.platformHandlers[request.method](request.args as never);
      response = {
        zcode_type: "platform-response",
        requestId: request.requestId,
        method: request.method,
        success: true,
        result,
      } as WebRemoteControlPlatformResponsePayload;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      dependencies.logger.warn(
        `[web-remote-control] platform request failed window=${runtime.windowId} session=${runtime.deviceSid} method=${request.method} error=${message}`,
      );
      response = {
        zcode_type: "platform-response",
        requestId: request.requestId,
        method: request.method,
        success: false,
        error: message,
      };
    }

    sendAppPayload(runtime, response);
  }

  function cancelBridgeOpen(runtime: WindowControlRuntime): void {
    const pending = runtime.bridgeOpen;
    runtime.bridgeOpen = undefined;
    if (pending?.preparingProject)
      dependencies.cancelProjectPreparation?.(runtime.windowId, pending.hostRequestId);
  }

  function createWorkspaceBridge(
    runtime: WindowControlRuntime,
    request: WebRemoteControlWorkspaceBridgeOpenPayload,
  ): Promise<WebRemoteControlExternalWorkspaceBridge> {
    // Only bootstrap establishes the page owner; an old page's late open must not re-claim an already-ended session.
    if (
      request.terminalClientSessionId &&
      runtime.terminalOwner?.clientSessionId !== request.terminalClientSessionId
    ) {
      return Promise.reject(new Error("Terminal page session has ended; bootstrap is required."));
    }
    const intentKey = JSON.stringify([
      request.terminalClientSessionId,
      request.workspaceKey,
      request.taskId ?? null,
      request.project?.projectId,
      request.project?.hostId,
      request.project?.draftId,
      request.taskHostId,
      request.fileTreeTaskId,
    ]);
    const previous = runtime.bridgeOpen;
    if (
      previous?.bridgeSessionId === request.bridgeSessionId &&
      previous.bridgeGeneration === request.bridgeGeneration
    ) {
      if (previous.intentKey !== intentKey)
        return Promise.reject(new Error("Workspace bridge identity cannot change intent."));
      if (
        runtime.currentBridge?.degraded ||
        (runtime.pendingBridgeInvalidation?.bridgeSessionId === request.bridgeSessionId &&
          runtime.pendingBridgeInvalidation.bridgeGeneration === request.bridgeGeneration)
      )
        return Promise.reject(new Error("Degraded workspace bridge requires a new identity."));
      return previous.promise;
    }
    cancelBridgeOpen(runtime);
    // Retries of the same transport identity reuse the whole admission; a new navigation voids old async results immediately.
    const pending: NonNullable<WindowControlRuntime["bridgeOpen"]> = {
      bridgeSessionId: request.bridgeSessionId,
      bridgeGeneration: request.bridgeGeneration,
      intentKey,
      hostRequestId: randomUUID(),
      preparingProject: Boolean(request.project || request.taskHostId),
      promise: undefined as never,
    };
    runtime.bridgeOpen = pending;
    pending.promise = buildWorkspaceBridge(runtime, request, pending);
    return pending.promise;
  }

  async function buildWorkspaceBridge(
    runtime: WindowControlRuntime,
    request: WebRemoteControlWorkspaceBridgeOpenPayload,
    pending: NonNullable<WindowControlRuntime["bridgeOpen"]>,
  ): Promise<WebRemoteControlExternalWorkspaceBridge> {
    let target: WebRemoteControlWorkspaceTarget | undefined;
    const intent: HostProjectWorkspaceNavigationInput | undefined =
      request.project ??
      ((request.fileTreeTaskId || request.taskId) && request.taskHostId
        ? {
            hostId: request.taskHostId,
            task: {
              taskId: (request.fileTreeTaskId ?? request.taskId)!,
              workspaceKey: request.workspaceKey,
            },
          }
        : undefined);
    if (intent) {
      if ((request.project && request.taskId) || !dependencies.prepareProjectWorkspace)
        throw new Error("Project navigation is unavailable.");
      try {
        const prepared = await dependencies.prepareProjectWorkspace(
          runtime.windowId,
          intent,
          pending.hostRequestId,
        );
        target = {
          workspacePath: prepared.workspacePath,
          workspaceIdentity: prepared.workspaceIdentity,
          remoteSessionId: prepared.remote?.remoteSessionId,
          kind: prepared.remote ? "remote" : "local",
          label: prepared.workspacePath,
          ...(prepared.remote ? { connectionState: "connected" as const } : {}),
        };
      } finally {
        pending.preparingProject = false;
      }
    } else {
      target = getAvailableWorkspaces(runtime).find(
        (workspace) => resolveWebRemoteControlWorkspaceKey(workspace) === request.workspaceKey,
      );
    }
    if (runtimes.get(runtime.windowId) !== runtime || runtime.bridgeOpen !== pending)
      throw new Error("Workspace bridge request was superseded.");
    if (!target) {
      throw new Error("The target workspace is not in the current desktop window, cannot create the Web remote control bridge.");
    }
    if (!isBridgeableRemoteTarget(target)) {
      throw new Error("The target remote workspace is not connected yet, cannot create the bridge. Reconnect first.");
    }
    const targetWorkspaceKey = resolveWebRemoteControlWorkspaceKey(target);

    const invalidation = runtime.pendingBridgeInvalidation;
    if (
      invalidation?.bridgeSessionId === request.bridgeSessionId &&
      invalidation.bridgeGeneration === request.bridgeGeneration
    ) {
      throw new Error("Degraded workspace bridge must be rebuilt with a new transport identity.");
    }
    // An open carrying a new identity proves the phone consumed the invalidation; later failures are closed by the explicit bridge-error
    // and the Web side's bounded retry, with no repeat of the old generation's degraded notification.
    runtime.pendingBridgeInvalidation = undefined;

    disposeRuntimeBridgeResources(runtime);
    runtime.status = "connecting";
    runtime.error = undefined;
    runtime.failure = undefined;
    emitRuntimeStatus(runtime);

    const bridgeRuntime: WorkspaceBridgeRuntime = {
      terminalOwnerId: request.terminalClientSessionId ? runtime.terminalOwner?.id : undefined,
      bridgeSessionId: request.bridgeSessionId,
      bridgeGeneration: request.bridgeGeneration,
      recoveryId: request.recoveryId,
      hostEntryId: "",
      attachmentId: "",
      kind: target.kind,
      workspaceKey: targetWorkspaceKey,
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      remoteSessionId: target.remoteSessionId,
      initialTaskId: request.taskId,
      readyAnnounced: false,
      degraded: false,
    };
    runtime.currentBridge = bridgeRuntime;

    dependencies.logger.info(
      `[web-remote-control] attaching workspace bridge window=${runtime.windowId} session=${runtime.deviceSid} bridgeSession=${request.bridgeSessionId} workspace=${target.workspacePath}`,
    );

    let acquired: WebRemoteControlHostAttachmentHandle | undefined;
    try {
      acquired = await dependencies.attachWorkspaceHost(runtime.windowId, {
        workspacePath: target.workspacePath,
        workspaceIdentity: target.workspaceIdentity,
        remoteSessionId: target.remoteSessionId,
        initialTaskId: request.taskId,
        kind: target.kind,
        ...(bridgeRuntime.terminalOwnerId
          ? { terminalOwnerId: bridgeRuntime.terminalOwnerId }
          : {}),
      });
      if (!isCurrentBridgeRuntime(runtime, bridgeRuntime) || runtime.bridgeOpen !== pending) {
        dependencies.releaseWorkspaceHostAttachment(acquired.attachmentId);
        acquired = undefined;
        throw new Error("Workspace bridge request was superseded.");
      }
      const hostProtocol = new MessagePortProtocol(wrapElectronPort(acquired.port));
      const relayProtocol = createAcknowledgedWebRemoteControlRelayProtocol({
        bridgeSessionId: bridgeRuntime.bridgeSessionId,
        bridgeGeneration: bridgeRuntime.bridgeGeneration,
        recoveryId: bridgeRuntime.recoveryId,
        measureFrameBytes: (frame) =>
          runtime.transport.measurePayloadBytes?.(frame) ??
          measureWebRemoteControlRpcRelayEnvelopeBytes(frame),
        sendFrame: (payload) => {
          if (!bridgeRuntime.readyAnnounced || bridgeRuntime.degraded) return false;
          const result = sendPayloadToTransport(runtime, payload);
          if (result.kind === "oversize") {
            throw new Error("remote.rpcFrame.envelopeTooLarge");
          }
          return result.kind === "sent";
        },
      });

      // Bugfix: the raw adapter is the sole replay owner; main no longer puts rpc-frame into the ordinary 50-item buffer.
      const disposeHostToRelay = hostProtocol.onMessage((buffer) => {
        relayProtocol.protocol.send(buffer);
      });
      const disposeRelayToHost = relayProtocol.protocol.onMessage((buffer) => {
        hostProtocol.send(buffer);
      });
      const disposeDegraded = relayProtocol.onDegraded((fault) => {
        degradeBridgeAfterRawFault(runtime, bridgeRuntime, fault.reasonCode);
      });
      const disposeSaturated = relayProtocol.onSaturated(() => {
        if (!isCurrentBridgeRuntime(runtime, bridgeRuntime) || bridgeRuntime.degraded) return;
        hostProtocol.sendFlowState("saturated");
      });
      const disposeDrained = relayProtocol.onDrained(() => {
        if (!isCurrentBridgeRuntime(runtime, bridgeRuntime) || bridgeRuntime.degraded) return;
        hostProtocol.sendFlowState("drained");
      });

      bridgeRuntime.hostEntryId = acquired.entryId;
      bridgeRuntime.attachmentId = acquired.attachmentId;
      bridgeRuntime.hostProtocol = hostProtocol;
      bridgeRuntime.relayProtocol = relayProtocol;
      bridgeRuntime.disposeBridge = () => {
        disposeHostToRelay.dispose();
        disposeRelayToHost.dispose();
        disposeDegraded.dispose();
        disposeSaturated.dispose();
        disposeDrained.dispose();
      };
      runtime.status = "active";
      runtime.error = undefined;
      runtime.failure = undefined;
      emitRuntimeStatus(runtime);

      dependencies.logger.info(
        `[web-remote-control] workspace bridge active window=${runtime.windowId} session=${runtime.deviceSid} bridgeSession=${request.bridgeSessionId}`,
      );
      reportRemoteUsageEvent(
        runtime.windowId,
        buildWebRemoteControlBridgeResultTelemetry({
          result: "success",
          workspaceKind: target.kind,
          remoteKind: resolveRemoteKind(target, acquired),
          entryKind: request.taskId ? "task" : "home",
        }),
      );

      return toExternalBridge(bridgeRuntime);
    } catch (error) {
      reportRemoteUsageEvent(
        runtime.windowId,
        buildWebRemoteControlBridgeResultTelemetry({
          result: "failure",
          workspaceKind: target.kind,
          remoteKind: resolveRemoteKind(target, acquired),
          entryKind: request.taskId ? "task" : "home",
          errorCategory: classifyRemoteUsageError(error),
        }),
      );
      if (acquired) {
        dependencies.releaseWorkspaceHostAttachment(acquired.attachmentId);
      }
      if (isCurrentBridgeRuntime(runtime, bridgeRuntime)) {
        disposeRuntimeBridgeResources(runtime);
        runtime.status = runtime.mobileConnected ? "active" : "running";
        emitRuntimeStatus(runtime);
      }
      throw error;
    }
  }

  async function respondToWorkspaceBridgeOpen(
    runtime: WindowControlRuntime,
    request: WebRemoteControlWorkspaceBridgeOpenPayload,
  ): Promise<void> {
    try {
      const bridge = await createWorkspaceBridge(runtime, request);
      sendAppPayload(runtime, {
        zcode_type: "workspace-bridge-ready",
        requestId: request.requestId,
        bridgeSessionId: request.bridgeSessionId,
        ...(request.bridgeGeneration !== undefined
          ? { bridgeGeneration: request.bridgeGeneration }
          : {}),
        ...(request.recoveryId ? { recoveryId: request.recoveryId } : {}),
        bridge,
      });
      const currentBridge = runtime.currentBridge;
      if (
        currentBridge?.bridgeSessionId === request.bridgeSessionId &&
        currentBridge.bridgeGeneration === request.bridgeGeneration
      ) {
        // bridge-ready must enter ordinary app transport first, then queued raw frames may open the gate.
        currentBridge.readyAnnounced = true;
        currentBridge.relayProtocol?.flushPendingFrames();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      dependencies.logger.warn(
        `[web-remote-control] workspace bridge failed window=${runtime.windowId} session=${runtime.deviceSid} workspaceKey=${request.workspaceKey} error=${message}`,
      );
      sendAppPayload(runtime, {
        zcode_type: "workspace-bridge-error",
        requestId: request.requestId,
        bridgeSessionId: request.bridgeSessionId,
        ...(request.bridgeGeneration !== undefined
          ? { bridgeGeneration: request.bridgeGeneration }
          : {}),
        ...(request.recoveryId ? { recoveryId: request.recoveryId } : {}),
        reason: mapWorkspaceBridgeFailureReason(error),
        error: message,
      });
    }
  }

  async function respondToWorkspaceReconnectRequest(
    runtime: WindowControlRuntime,
    request: Extract<WebRemoteControlAppPayload, { zcode_type: "workspace-reconnect-request" }>,
  ): Promise<void> {
    try {
      await dependencies.reconnectWorkspace(runtime.windowId, request.workspaceKey);
      sendAppPayload(runtime, {
        zcode_type: "workspace-reconnect-response",
        requestId: request.requestId,
        workspaceKey: request.workspaceKey,
        success: true,
      });
    } catch (error) {
      sendAppPayload(runtime, {
        zcode_type: "workspace-reconnect-response",
        requestId: request.requestId,
        workspaceKey: request.workspaceKey,
        success: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function respondToActionRequest(
    runtime: WindowControlRuntime,
    request: WebRemoteControlActionRequestPayload,
  ): Promise<void> {
    const response = await respondToWebRemoteControlActionRequest(
      runtime.windowId,
      request,
      dependencies.runRendererAction,
    );
    if (runtimes.get(runtime.windowId) !== runtime) return;
    sendAppPayload(runtime, response);
    if (response.zcode_type === "workspace-create-response" && response.success) {
      pushWorkspaceListUpdated(runtime, true);
    }
  }

  /** Reply app-error to unrecognized request-type payloads, letting a new phone against an old desktop degrade immediately instead of waiting out a timeout. */
  function respondToUnrecognizedPayload(runtime: WindowControlRuntime, value: unknown): void {
    const request = resolveUnrecognizedWebRemoteControlRequest(value);
    if (!request) return;
    sendAppPayload(runtime, {
      zcode_type: "app-error",
      requestId: request.requestId,
      reason: "unsupported-action",
      error: `Desktop does not recognize app payload type: ${request.zcodeType}`,
    });
  }

  function applyMobileViewStateUpdate(
    runtime: WindowControlRuntime,
    viewState: WebRemoteControlMobileViewState,
    deviceInfo?: WebRemoteControlMobileDeviceInfo,
  ): void {
    runtime.mobileViewState = viewState;
    if (deviceInfo) {
      runtime.mobileDeviceInfo = deviceInfo;
    }
  }

  function applyMobileTaskViewUpdate(
    runtime: WindowControlRuntime,
    payload: WebRemoteControlMobileTaskViewUpdatePayload,
  ): void {
    const bridge = runtime.currentBridge;
    const view = payload.view;
    // Navigation cache, disconnect grace and old bridge replies cannot prove current viewing; accept only the full address paired in this generation.
    if (
      runtime.transportState !== "paired" ||
      payload.epoch !== runtime.mobileTaskViewEpoch ||
      payload.seq <= (runtime.mobileTaskViewSeq ?? -1) ||
      !bridge?.readyAnnounced ||
      bridge.degraded ||
      payload.bridgeSessionId !== bridge.bridgeSessionId ||
      payload.bridgeGeneration !== bridge.bridgeGeneration ||
      (view &&
        (view.workspacePath !== bridge.workspacePath ||
          resolveWebRemoteControlWorkspaceKey(view) !== bridge.workspaceKey))
    )
      return;
    runtime.mobileTaskViewSeq = payload.seq;
    // A legacy identity cannot look up a Source; reads and CAS must carry the owning bridge's trusted session, never the Web's self-report.
    const trustedView = view
      ? {
          ...view,
          ...(bridge.kind === "remote" ? { remoteSessionId: bridge.remoteSessionId } : {}),
        }
      : undefined;
    const previous = runtime.mobileTaskView;
    if (
      previous?.taskId === trustedView?.taskId &&
      previous?.workspacePath === trustedView?.workspacePath &&
      previous?.workspaceIdentity === trustedView?.workspaceIdentity &&
      previous?.remoteSessionId === trustedView?.remoteSessionId
    )
      return;
    runtime.mobileTaskView = trustedView;
    emitRuntimeStatus(runtime);
  }

  function routeRpcTransportPayload(
    runtime: WindowControlRuntime,
    frame: WebRemoteControlRpcTransportPayload,
  ): void {
    routeRawTransportCandidate(runtime, frame);
  }

  function routeRawTransportCandidate(runtime: WindowControlRuntime, payload: unknown): boolean {
    const bridge = runtime.currentBridge;
    if (!bridge || bridge.degraded) return false;
    return bridge.relayProtocol?.acceptPayload(payload) ?? false;
  }

  function logMobileDiagnostic(
    runtime: WindowControlRuntime,
    payload: Extract<WebRemoteControlAppPayload, { zcode_type: "mobile-diagnostic" }>,
  ): void {
    dependencies.logger.info("[web-remote-control] mobile diagnostic", {
      window: runtime.windowId,
      session: runtime.deviceSid,
      event: payload.event,
      state: payload.state,
      previousState: payload.previousState,
      pairStatus: payload.pairStatus,
      closeCode: payload.closeCode,
      closeReason: payload.closeReason,
      wasClean: payload.wasClean,
      wasPaired: payload.wasPaired,
      failureReason: payload.failureReason,
      failureMessage: payload.failureMessage,
      visibilityState: payload.visibilityState,
      online: payload.online,
      hiddenDurationMs: payload.hiddenDurationMs,
      timestamp: payload.timestamp,
    });
  }

  function routePayload(runtime: WindowControlRuntime, payload: WebRemoteControlAppPayload): void {
    switch (payload.zcode_type) {
      case "bootstrap-request":
        ensureTerminalOwner(runtime, payload.terminalClientSessionId);
        sendAppPayload(runtime, {
          zcode_type: "bootstrap-response",
          requestId: payload.requestId,
          success: true,
          result: buildBootstrapResult(runtime),
        });
        break;
      case "workspace-list-request":
        sendAppPayload(runtime, {
          zcode_type: "workspace-list-response",
          requestId: payload.requestId,
          success: true,
          result: buildWorkspaceListResult(runtime),
        });
        break;
      case "platform-request":
        void respondToPlatformRequest(runtime, payload);
        break;
      case "mobile-view-state-update":
        applyMobileViewStateUpdate(runtime, payload.viewState, payload.deviceInfo);
        break;
      case "mobile-task-view-update":
        applyMobileTaskViewUpdate(runtime, payload);
        break;
      case "workspace-bridge-open":
        void respondToWorkspaceBridgeOpen(runtime, payload);
        break;
      case "workspace-reconnect-request":
        void respondToWorkspaceReconnectRequest(runtime, payload);
        break;
      case "rpc-frame":
      case "rpc-frame-ack":
        routeRpcTransportPayload(runtime, payload);
        break;
      case "telemetry-report":
        // The phone already constructs the event at the creation boundary; Main only forwards, maintaining no session facts and not touching the replayable chain.
        dependencies.reportRendererTelemetryEvent?.(payload.event);
        break;
      case "mobile-diagnostic":
        logMobileDiagnostic(runtime, payload);
        break;
      case "task-pin-request":
      case "task-archive-request":
      case "workspace-create-request":
        void respondToActionRequest(runtime, payload);
        break;
      case "mobile-log":
        appendMobileLog(runtime, payload);
        break;
      case "mobile-log-pull-response":
        if (!mobileLogPulls.handleResponse(payload)) {
          dependencies.logger.info("[web-remote-control] dropped stale mobile log pull response", {
            requestId: payload.requestId,
          });
        }
        break;
      case "app-error":
        // The phone's error replies to desktop requests: only log pulls claim by requestId so far (unsupported-action degradation).
        mobileLogPulls.handleAppError(payload);
        break;
      default:
        // Parseable request-type payloads this end does not handle likewise get unsupported-action.
        respondToUnrecognizedPayload(runtime, payload);
        break;
    }
  }

  function resolveMobileLogDeviceLabel(runtime: WindowControlRuntime): string {
    const info = runtime.mobileDeviceInfo;
    return info ? [info.name, info.platform].filter(Boolean).join("-") : "";
  }

  function appendMobileLog(
    runtime: WindowControlRuntime,
    payload: WebRemoteControlMobileLogPayload,
  ): void {
    if (!dependencies.mobileLogSink) return;
    const info = runtime.mobileDeviceInfo;
    dependencies.mobileLogSink.append(
      {
        deviceKey: payload.device?.id ?? (resolveMobileLogDeviceLabel(runtime) || "unknown-device"),
        sessionKey: payload.sessionId ?? runtime.deviceSid,
        header: {
          device:
            payload.device ??
            (info
              ? { name: info.name, platform: info.platform, appVersion: info.version }
              : undefined),
          mobileSessionId: payload.sessionId,
          desktopSession: runtime.deviceSid,
          windowId: runtime.windowId,
        },
      },
      payload.events,
    );
  }

  function findMobileLogPullRuntime(
    windowId: number | undefined,
  ): WindowControlRuntime | undefined {
    const isPaired = (runtime: WindowControlRuntime | undefined) =>
      runtime?.transportState === "paired" && runtime.mobileConnected;
    const preferred = windowId === undefined ? undefined : runtimes.get(windowId);
    if (isPaired(preferred)) return preferred;
    return [...runtimes.values()].find((runtime) => isPaired(runtime));
  }

  function mapTransportState(
    runtime: WindowControlRuntime,
    state: WebRemoteControlDeviceTransportState,
  ): void {
    const previousTransportState = runtime.transportState;
    runtime.transportState = state;
    // Transient viewing must not reuse the connection dialog's disconnect grace; recovery must be re-declared by the visible page under the new epoch.
    if (state !== "paired") {
      runtime.mobileTaskViewEpoch = undefined;
      runtime.mobileTaskViewSeq = undefined;
      clearMobileTaskView(runtime);
    } else if (previousTransportState !== "paired") {
      runtime.mobileTaskViewEpoch = randomUUID();
      runtime.mobileTaskViewSeq = -1;
    }
    if (state !== "paired") {
      runtime.hasObservedSendReadyForPairing = false;
    }
    if (state === "waiting_terminal" || state === "paired") {
      runtime.error = undefined;
      runtime.failure = undefined;
    }
    if (state === "connecting" || state === "authenticating") {
      if (runtime.mobileConnected) {
        // Bugfix: a paired session's relay jitter first goes through connecting/authenticating.
        // The old logic flipped the dialog to "starting" immediately, making users think remote control restarted; here it stays active through the grace period.
        runtime.status = "active";
        scheduleMobileDisconnectGrace(runtime);
        emitRuntimeStatus(runtime);
        return;
      }
      runtime.status = "starting";
      emitRuntimeStatus(runtime);
      return;
    }
    if (state === "waiting_terminal") {
      if (runtime.mobileConnected) {
        // Bugfix: when a paired session recovers, the relay may briefly fall back to waiting.
        // The old logic pulled the dialog from active back to "waiting for phone match"; here it debounces first and degrades only if still unpaired at timeout.
        runtime.status = "active";
        scheduleMobileDisconnectGrace(runtime);
        emitRuntimeStatus(runtime);
        return;
      }
      runtime.status = "running";
      runtime.mobileConnected = false;
      emitRuntimeStatus(runtime);
      return;
    }
    if (state === "paired") {
      if (previousTransportState !== "paired") {
        const workspaceDimensions = resolveRuntimeWorkspaceDimensions(runtime);
        reportRemoteUsageEvent(
          runtime.windowId,
          buildWebRemoteControlPairResultTelemetry({
            result: "success",
            pairKind: runtime.hasEverPaired ? "reconnect" : "initial",
            ...workspaceDimensions,
          }),
        );
      }
      runtime.hasEverPaired = true;
      clearMobileDisconnectGraceTimer(runtime);
      runtime.status = "active";
      runtime.mobileConnected = true;
      emitRuntimeStatus(runtime);
      // Bugfix: on an ordinary disconnect-reconnect re-pairing, transport does not necessarily fire onSendReady.
      // Here we flush proactively once the state is sendable again, avoiding response/RPC frames buffered in the reconnect window being dropped at timeout.
      flushPendingOutboundPayloads(runtime);
      sendPendingBridgeInvalidation(runtime);
      if (previousTransportState !== "paired") requestMobileTaskView(runtime);
      return;
    }
    if (state === "kicked") {
      if (previousTransportState !== "kicked") {
        const workspaceDimensions = resolveRuntimeWorkspaceDimensions(runtime);
        reportRemoteUsageEvent(
          runtime.windowId,
          buildWebRemoteControlPairResultTelemetry({
            result: "failure",
            pairKind: runtime.hasEverPaired ? "reconnect" : "initial",
            ...workspaceDimensions,
            errorCategory: "relay",
          }),
        );
      }
      preserveWindowRuntimeFailure(
        runtime.windowId,
        runtime,
        "external-relay-kicked",
        createFailure("session-conflict", "Web remote control connection was kicked by relay."),
      );
      return;
    }
    if (state === "error") {
      if (previousTransportState !== "error") {
        const workspaceDimensions = resolveRuntimeWorkspaceDimensions(runtime);
        reportRemoteUsageEvent(
          runtime.windowId,
          buildWebRemoteControlPairResultTelemetry({
            result: "failure",
            pairKind: runtime.hasEverPaired ? "reconnect" : "initial",
            ...workspaceDimensions,
            errorCategory: "relay",
          }),
        );
      }
      runtime.status = "error";
      emitRuntimeStatus(runtime);
    }
  }

  function createQrUrl(deviceSid: string, mobileRemoteControlUrl: string): string {
    return buildWebRemoteControlExternalQrUrl({
      baseUrl: mobileRemoteControlUrl,
      deviceSid,
      deviceMid: dependencies.deviceMid,
      deviceName: dependencies.deviceName,
      appVersion: dependencies.appVersion,
    });
  }

  return {
    startNotifications: () => notificationConnection.start(),
    refreshNotifications: () => notificationConnection.refresh(),
    observeNotificationRun: (run: unknown) => notificationConnection.observeRun(run),
    sendNotification: (
      event: unknown,
      resolveLocale: Parameters<MobilePushConnection["send"]>[1],
    ) => notificationConnection.send(event, resolveLocale),
    disposeNotifications: () => notificationConnection.dispose(),
    authorizeStart,
    async startAuthorized(
      windowId: number,
      context: WebRemoteControlContext,
      authorization: WebRemoteControlStartAuthorization,
    ): Promise<WebRemoteControlStartResult> {
      consumeStartAuthorization(windowId, context, authorization);
      return this.start(windowId, context);
    },
    async start(
      windowId: number,
      context: WebRemoteControlContext,
    ): Promise<WebRemoteControlStartResult> {
      clearStartAuthorizationsForWindow(windowId);
      dependencies.featureGate.assertEnabled();
      startupRestoreClaimed = true;
      const stopped = stopWindowRuntime(windowId, "restart");
      const controller = new AbortController();
      const lifecycle: WindowControlLifecycle = { controller };
      windowLifecycles.set(windowId, lifecycle);
      const signal = controller.signal;
      const assertActive = () => signal.throwIfAborted();
      try {
        await stopped;
        const readAuthContext = async () => {
          for (;;) {
            const revision = authNotificationRevision;
            const endpointUrls = await dependencies.getEndpointUrls?.();
            const login = await dependencies.getLogin();
            assertActive();
            // An account switch can also happen while the first read has not yet bound an identity; the old read must not bind past the new login.
            if (revision === authNotificationRevision) return { endpointUrls, login };
          }
        };
        const { endpointUrls, login } = await readAuthContext();
        const relayWsUrl = endpointUrls?.relayWsUrl ?? dependencies.relayWsUrl;
        const mobileRemoteControlUrl =
          endpointUrls?.remoteUrl ?? dependencies.mobileRemoteControlUrl;
        const endpointOrigin = new URL(endpointUrls?.origin ?? mobileRemoteControlUrl).origin;
        assertActive();
        if (!login?.jwt || !login.userId) {
          requireAuthentication(windowId);
          throw new WebRemoteControlV2ConnectionError("auth-required");
        }
        lifecycle.identity = { userId: login.userId, endpointOrigin };
        authRequiredWindows.delete(windowId);
        await dependencies.deviceStorage.clearLegacy();
        assertActive();
        const http = createWebRemoteControlV2Http(
          endpointOrigin,
          fetch,
          dependencies.getClientLanguage,
        );
        const currentLogin = async () => {
          const current = await dependencies.getLogin();
          const endpoint = await dependencies.getEndpointUrls?.();
          assertActive();
          if (
            !current?.jwt ||
            current.userId !== login.userId ||
            (endpoint && endpoint.origin !== endpointOrigin)
          ) {
            throw new WebRemoteControlV2ConnectionError("auth-required");
          }
          return current;
        };
        const register = (force: boolean, transportSignal: AbortSignal) =>
          resolveRegistration(
            currentLogin,
            endpointOrigin,
            force,
            AbortSignal.any([signal, transportSignal]),
          );
        let deviceSid = "";
        let runtime: WindowControlRuntime;
        let readySettled = false;
        let persistEnabled: Promise<void> | undefined;
        const readyPromise = new Promise<void>((resolve, reject) => {
          const finish = (error?: Error) => {
            if (readySettled) return;
            readySettled = true;
            clearTimeout(timeout);
            signal.removeEventListener("abort", aborted);
            if (error) reject(error);
            else resolve();
          };
          const aborted = () => finish(new Error("Web remote control start cancelled"));
          signal.addEventListener("abort", aborted, { once: true });
          const timeout = setTimeout(
            () =>
              finish(
                new Error("External relay device did not reach QR-ready state before timeout."),
              ),
            EXTERNAL_RELAY_QR_READY_TIMEOUT_MS,
          );
          const transport = createTransport({
            relayWsUrl,
            deviceMid: dependencies.deviceMid,
            meta: {
              platform: process.platform,
              version: dependencies.appVersion,
              name: dependencies.deviceName,
            },
            getToken: async (transportSignal) => {
              const current = await currentLogin();
              const token = await retryIfJwtReplaced(currentLogin, current, () =>
                http.token(current.jwt, AbortSignal.any([signal, transportSignal])),
              );
              await currentLogin();
              dependencies.logger.info("[web-remote-control] V2 device token acquired");
              return token;
            },
            resolveDeviceSid: async (transportSignal, forceRegistration) => {
              deviceSid = await register(forceRegistration, transportSignal);
              if (runtimes.get(windowId) === runtime) {
                runtime.deviceSid = deviceSid;
                runtime.qrUrl = runtime.connectUrl = "";
              }
              return deviceSid;
            },
            logger: dependencies.logger,
            onStateChange: (state) => {
              if (runtimes.get(windowId) !== runtime) return;
              if (state === "waiting_terminal" || state === "paired") {
                runtime.qrUrl = runtime.connectUrl = createQrUrl(deviceSid, mobileRemoteControlUrl);
              }
              mapTransportState(runtime, state);
              if (state === "waiting_terminal" || state === "paired") {
                // The first call's timeout does not revoke background recovery; the enable intent must still be saved at the first real ready.
                persistEnabled ??= dependencies.startupRestoreStorageProvider.save({
                  workspacePath: context.workspacePath,
                  workspaceIdentity: context.workspaceIdentity,
                  initialTaskId: context.initialTaskId,
                });
                void persistEnabled.then(
                  () => finish(),
                  (error: unknown) => {
                    finish(error instanceof Error ? error : new Error(String(error)));
                    if (runtimes.get(windowId) === runtime)
                      void stopWindowRuntime(windowId, "startup-restore-persist-failed");
                  },
                );
              }
              if (state === "kicked") finish(new Error("session-conflict"));
            },
            onPayload: (payload) => routePayload(runtime, payload),
            onUnrecognizedPayload: (value) => respondToUnrecognizedPayload(runtime, value),
            onRawTransportPayload: (payload) => routeRawTransportCandidate(runtime, payload),
            onRawTransportFault: (reasonCode) =>
              runtime.currentBridge?.relayProtocol?.markDegraded(reasonCode),
            onSendReady: (event) => {
              flushPendingOutboundPayloads(runtime);
              // The background may drop the first invalidation notification; resend along the existing heartbeat until the new bridge identity takes over.
              // Web consumes per bridge idempotently; repeat notifications do not reset recovery or the backoff budget.
              sendPendingBridgeInvalidation(runtime);
              const isFirstSendReadyForPairing = !runtime.hasObservedSendReadyForPairing;
              runtime.hasObservedSendReadyForPairing = true;
              if (event.kind === "reconnected-socket" || isFirstSendReadyForPairing) {
                requestMobileTaskView(runtime);
              }
              const relayProtocol = runtime.currentBridge?.relayProtocol;
              // Un-ACKed batches of the same bridge stay adapter-exclusive; replayed after reconnect, without refreshing the queued age.
              if (relayProtocol && !relayProtocol.isDegraded())
                relayProtocol.replayUnacknowledged();
            },
            onError: (error) => {
              if (runtimes.get(windowId) !== runtime) return;
              const failure = createFailure(
                error instanceof WebRemoteControlV2ConnectionError
                  ? error.reason
                  : "relay-unavailable",
                error.message,
              );
              finish(error);
              if (failure.reason === "auth-required") requireAuthentication(windowId);
              else preserveWindowRuntimeFailure(windowId, runtime, "v2-auth-failed", failure);
            },
          });
          runtime = {
            windowId,
            workspacePath: context.workspacePath,
            workspaceIdentity: context.workspaceIdentity,
            remoteSessionId: context.remoteSessionId,
            initialTaskId: context.initialTaskId,
            theme: context.theme,
            status: "starting",
            deviceSid,
            deviceMid: dependencies.deviceMid,
            connectUrl: "",
            qrUrl: "",
            transport,
            mobileConnected: false,
            hasEverPaired: false,
            hasObservedSendReadyForPairing: false,
            pendingOutboundPayloads: [],
          };
          runtimes.set(windowId, runtime);
          // The remote may have connected during the pre-start await, when that window sync could not yet find runtime; read the latest snapshot again here.
          syncRuntimeRemoteSession(runtime);
          emitRuntimeStatus(runtime);
          transport.start();
        });
        await readyPromise;
        assertActive();
        return {
          status: runtime!.status === "active" ? "active" : "running",
          sessionId: deviceSid,
          windowControlSessionId: deviceSid,
          qrUrl: runtime!.qrUrl,
          connectUrl: runtime!.connectUrl,
          workspacePath: context.workspacePath,
          workspaceIdentity: context.workspaceIdentity,
          remoteSessionId: context.remoteSessionId,
          initialTaskId: context.initialTaskId,
        };
      } catch (error) {
        if (
          !signal.aborted &&
          error instanceof WebRemoteControlV2ConnectionError &&
          error.reason === "auth-required"
        ) {
          requireAuthentication(windowId);
        }
        throw error;
      }
    },

    async stop(windowId: number): Promise<void> {
      lifecycleRevision += 1;
      authNotificationRevision += 1;
      startupRestoreClaimed = true;
      authRequiredWindows.delete(windowId);
      clearStartAuthorizationsForWindow(windowId);
      // Bugfix: clearing the auto-recovery setting needs a disk write, and its failure must not stop the user from closing the current remote-control connection.
      // Release transport and attachment first, then return the persistence error to the UI, guaranteeing this run stops immediately.
      await stopWindowRuntime(windowId, "manual-stop");
      await dependencies.startupRestoreStorageProvider.clear();
    },

    async suspend(windowId: number, reason: string): Promise<void> {
      clearStartAuthorizationsForWindow(windowId);
      if (reason === "endpoint-changed") notificationConnection.invalidate();
      await stopWindowRuntime(windowId, reason);
      if (reason === "endpoint-changed") void notificationConnection.refresh();
    },

    async notifyAuthStateChanged(
      windowId: number,
      change: WebRemoteControlAuthStateChange,
    ): Promise<void> {
      const revision = ++authNotificationRevision;
      if (change.state === "signed-in") {
        const login = await dependencies.getLogin();
        const endpointUrls = await dependencies.getEndpointUrls?.();
        if (revision !== authNotificationRevision) return;
        if (!login?.jwt || !login.userId) {
          requireAuthentication(windowId);
          return;
        }
        // Only refresh notification eligibility; identity change is judged by MobilePushConnection, and repeat notifications of the same account never clear the owner.
        void notificationConnection.refresh({ restart: true });
        const endpointOrigin = new URL(endpointUrls?.origin ?? dependencies.mobileRemoteControlUrl)
          .origin;
        const staleWindows = [...windowLifecycles].filter(
          ([, lifecycle]) =>
            lifecycle.identity &&
            (lifecycle.identity.userId !== login.userId ||
              lifecycle.identity.endpointOrigin !== endpointOrigin),
        );
        if (staleWindows.length > 0) {
          lifecycleRevision += 1;
          startupRestoreClaimed = false;
          // Revoke all old generations synchronously before waiting; an authenticated socket does not re-verify the JWT, so we cannot just wait for the next token fetch.
          await Promise.all(
            staleWindows.map(([id]) => {
              clearStartAuthorizationsForWindow(id);
              return stopWindowRuntime(id, "auth-identity-changed");
            }),
          );
          if (revision !== authNotificationRevision) return;
        }
        for (const id of authRequiredWindows)
          dependencies.onStatusChanged?.(id, { status: "idle" });
        authRequiredWindows.clear();
        for (const [candidateWindowId, contexts] of availableWorkspacesByWindowId) {
          if (await this.restorePreviouslyEnabled(candidateWindowId, contexts)) break;
          if (revision !== authNotificationRevision) return;
        }
        return;
      }
      notificationConnection.invalidate();
      lifecycleRevision += 1;
      startupRestoreClaimed = false;
      const windowIds = new Set([
        windowId,
        ...availableWorkspacesByWindowId.keys(),
        ...runtimes.keys(),
        ...windowLifecycles.keys(),
      ]);
      // Synchronously revoke every window's start/connection first, then wait on the caller; logout must not be revived by a slow HTTP write reply.
      for (const id of windowIds) {
        clearStartAuthorizationsForWindow(id);
        requireAuthentication(id);
      }
    },

    async restorePreviouslyEnabled(
      windowId: number,
      candidates: Array<WebRemoteControlContext & { label?: string }>,
    ): Promise<boolean> {
      // Fix reason: the candidate snapshot and syncAvailableWorkspaces share one WorkspaceTarget table, and label is a required display field;
      // production callers pass complete targets; only context-only calls need the path fallback, and list items missing a label must not be written.
      availableWorkspacesByWindowId.set(
        windowId,
        candidates.map((candidate) => ({
          ...candidate,
          label: candidate.label ?? candidate.workspacePath,
          kind: candidate.workspaceIdentity || candidate.remoteSessionId ? "remote" : "local",
        })),
      );
      // After 401/logout only a login notification lifts the gate; workspace sync must not retry an invalidated JWT.
      if (startupRestoreClaimed || runtimes.has(windowId) || authRequiredWindows.has(windowId))
        return false;
      const revision = lifecycleRevision;
      const persistedContext = await dependencies.startupRestoreStorageProvider
        .load()
        .catch((error) => {
          dependencies.logger.warn(
            "[web-remote-control] load startup restore context failed",
            error,
          );
          return undefined;
        });
      if (revision !== lifecycleRevision || startupRestoreClaimed || !persistedContext) {
        return false;
      }

      const persistedWorkspaceKey = resolveWebRemoteControlWorkspaceKey(persistedContext);
      const isPersistedTarget = (candidate: WebRemoteControlWorkspaceTarget) =>
        resolveWebRemoteControlWorkspaceKey(candidate) === persistedWorkspaceKey;
      // A tab close or remote reconnect can happen during the disk read; only the latest complete snapshot may be consumed.
      const windowWorkspaces = availableWorkspacesByWindowId.get(windowId) ?? [];
      const persistedTarget = windowWorkspaces.find(isPersistedTarget);
      // Bugfix: startup restores only the last active workspace, the last enabled target is often not in the window, and a remote target may not have reconnected yet.
      // The old logic made "target in the window and connected" the recovery gate, silently skipping when unmet, leaving the device offline forever.
      // The last enabled target serves only the phone's initial positioning: use it if it is in this window, otherwise use this window's first bridgeable workspace.
      // A target in another window is handed to that window, keeping original window attribution; a window with no workspace waits for the next sync.
      const ownedByOtherWindow = [...availableWorkspacesByWindowId].some(
        ([id, workspaces]) => id !== windowId && workspaces.some(isPersistedTarget),
      );
      const currentContext =
        persistedTarget ??
        (ownedByOtherWindow
          ? undefined
          : (windowWorkspaces.find(isBridgeableRemoteTarget) ?? windowWorkspaces[0]));
      if (!currentContext) {
        return false;
      }

      startupRestoreClaimed = true;
      dependencies.logger.info(
        `[web-remote-control] restoring previous enabled state window=${windowId} target=${persistedTarget ? "saved" : "window"} workspace=${currentContext.workspacePath} remoteSession=${currentContext.remoteSessionId ?? "none"}`,
      );
      try {
        await this.start(windowId, {
          workspacePath: currentContext.workspacePath,
          workspaceIdentity: currentContext.workspaceIdentity,
          remoteSessionId: currentContext.remoteSessionId,
          // The task belongs only to the last enabled target; it must not carry over when switching to another workspace in the window.
          initialTaskId: persistedTarget ? persistedContext.initialTaskId : undefined,
        });
        return true;
      } catch (error) {
        if (revision === lifecycleRevision) startupRestoreClaimed = false;
        dependencies.logger.warn(
          "[web-remote-control] restore previous enabled state failed",
          error,
        );
        return false;
      }
    },

    /** Find a paired connection whose logs can be pulled: the specified window first, otherwise any paired window. */
    findMobileLogPullTarget(
      windowId: number | undefined,
    ): WebRemoteControlMobileLogPullTarget | undefined {
      const runtime = findMobileLogPullRuntime(windowId);
      if (!runtime) return undefined;
      return {
        windowId: runtime.windowId,
        deviceLabel: resolveMobileLogDeviceLabel(runtime) || "mobile",
      };
    },

    /** Pull logs from a paired phone; shards go to onShard one by one for persistence, and the summary returns when all complete. */
    pullMobileLogs(
      windowId: number,
      query: MobileLogPullQuery,
      onShard: (shard: MobileLogPullShard) => Promise<void>,
    ): Promise<MobileLogPullSummary> {
      const runtime = findMobileLogPullRuntime(windowId);
      if (!runtime || runtime.windowId !== windowId) {
        return Promise.reject(
          new MobileLogPullError("not-paired", "no paired mobile for this window"),
        );
      }
      return mobileLogPulls.start({
        owner: runtime,
        query,
        send: (payload) => sendAppPayload(runtime, payload),
        onShard,
      });
    },

    getStatus(windowId: number): WebRemoteControlStatus {
      if (!dependencies.featureGate.isEnabled()) {
        return {
          status: "idle",
          failure: createFailure(
            "unsupported-action",
            "Phone remote control is off. Set SPARK_ENABLE_PHONE_REMOTE=1 to turn it on (it uses the vendor relay).",
          ),
        };
      }

      if (authRequiredWindows.has(windowId)) return { status: "auth-required" };
      const runtime = runtimes.get(windowId);
      if (!runtime) {
        return { status: "idle" };
      }

      return buildRuntimeStatus(runtime);
    },

    syncAvailableWorkspaces(windowId: number, workspaces: WebRemoteControlWorkspaceTarget[]): void {
      availableWorkspacesByWindowId.set(windowId, workspaces);
      const runtime = runtimes.get(windowId);
      if (!runtime) {
        return;
      }
      if (syncRuntimeRemoteSession(runtime)) emitRuntimeStatus(runtime);
      pushWorkspaceListUpdated(runtime);
    },

    async replaceRemoteSession(event: {
      previousSessionId: string;
      sessionId: string;
      workspacePath: string;
      workspaceIdentity: string;
    }): Promise<void> {
      for (const [windowId, runtime] of runtimes) {
        const bridge = runtime.currentBridge;
        const bridgeMatches =
          bridge?.remoteSessionId === event.previousSessionId &&
          bridge.workspacePath === event.workspacePath &&
          bridge.workspaceIdentity === event.workspaceIdentity;
        const runtimeMatches = runtime.remoteSessionId === event.previousSessionId;
        const availableWorkspaces = availableWorkspacesByWindowId.get(windowId);
        if (availableWorkspaces) {
          availableWorkspacesByWindowId.set(
            windowId,
            availableWorkspaces.map((workspace) =>
              workspace.remoteSessionId === event.previousSessionId &&
              workspace.workspacePath === event.workspacePath &&
              workspace.workspaceIdentity === event.workspaceIdentity
                ? { ...workspace, remoteSessionId: event.sessionId, connectionState: "connected" }
                : workspace,
            ),
          );
        }
        if (runtimeMatches) runtime.remoteSessionId = event.sessionId;
        if (!bridgeMatches || !bridge) {
          if (runtimeMatches || availableWorkspaces) pushWorkspaceListUpdated(runtime);
          continue;
        }

        // Bug cause: Main used to rebuild the acknowledged protocol with the same bridge identity,
        // whose seq starts at 1 while the phone assembler still waited for N+1, so new frames were dropped silently as old duplicates.
        // Here only a non-terminal degraded is sent, letting Web's existing recovery flow rebuild proactively with a new identity.
        bridge.degraded = true;
        runtime.pendingBridgeInvalidation = {
          zcode_type: "bridge-degraded",
          bridgeSessionId: bridge.bridgeSessionId,
          ...(bridge.bridgeGeneration === undefined
            ? {}
            : { bridgeGeneration: bridge.bridgeGeneration }),
          ...(bridge.recoveryId ? { recoveryId: bridge.recoveryId } : {}),
          reason: "source-session-replaced",
        };
        disposeRuntimeBridgeResources(runtime);
        sendPendingBridgeInvalidation(runtime);
        pushWorkspaceListUpdated(runtime);
      }
    },

    async disposeWindow(windowId: number): Promise<void> {
      lifecycleRevision += 1;
      authRequiredWindows.delete(windowId);
      clearStartAuthorizationsForWindow(windowId);
      await stopWindowRuntime(windowId, "window-disposed");
      availableWorkspacesByWindowId.delete(windowId);
      pushedWorkspaceListSignaturesByWindowId.delete(windowId);
    },

    failRemoteSession(
      remoteSessionId: string,
      reason: string,
      failure: WebRemoteControlFailure,
    ): void {
      for (const [windowId, runtime] of runtimes) {
        const bridge = runtime.currentBridge;
        const bridgeUsesRemoteSession = bridge?.remoteSessionId === remoteSessionId;
        const runtimeUsesRemoteSession = runtime.remoteSessionId === remoteSessionId;

        if (!bridgeUsesRemoteSession && !runtimeUsesRemoteSession) {
          continue;
        }

        // Bugfix: a remote workspace session is only a dependency of some workspace/bridge; its disconnect must not escalate into
        // a window-level Web remote-control device WS failure, or a single remote's idle exit would wrongly close the computer's global remote-control entry.
        if (bridgeUsesRemoteSession) {
          disposeRuntimeBridgeResources(runtime);
          sendAppPayload(runtime, {
            zcode_type: "workspace-bridge-error",
            bridgeSessionId: bridge.bridgeSessionId,
            ...(bridge.bridgeGeneration !== undefined
              ? { bridgeGeneration: bridge.bridgeGeneration }
              : {}),
            ...(bridge.recoveryId ? { recoveryId: bridge.recoveryId } : {}),
            requestId: `remote-session-closed:${remoteSessionId}`,
            reason: failure.reason,
            error: failure.message ?? failure.reason,
          });
        }
        if (runtimeUsesRemoteSession) {
          runtime.remoteSessionId = undefined;
        }
        // The workspace lifecycle cannot revive a device connection terminated by 401 or KICKED.
        if (runtime.status !== "error") {
          runtime.status = runtime.mobileConnected ? "active" : "running";
          runtime.error = undefined;
          runtime.failure = undefined;
        }
        runtimes.set(windowId, runtime);
        emitRuntimeStatus(runtime);
      }
      dependencies.disposeWorkspaceHostAttachmentsForRemoteSession(remoteSessionId, reason);
    },
  };
}
