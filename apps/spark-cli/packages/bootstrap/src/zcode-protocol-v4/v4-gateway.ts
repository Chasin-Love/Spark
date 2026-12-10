import {
  pluginUiToolResultNotificationSchema,
  type PluginUiToolResultNotification,
} from "@spark/shared/mcp-apps";
import { randomUUID } from "node:crypto";
import { LocalTtftRecorder } from "./local-ttft/contract.js";
import { localTtftNow, localTtftFactsSchema } from "@spark/shared/zcode-protocol-v4";
import {
  backgroundBashOutputResultSchema,
  v4BackgroundBashOutputParamsSchema,
  type BackgroundBashOutputResult,
} from "@spark/shared/zcode-protocol-v4";
// V4 conversation gateway (the host channel layer CLI side).
// Responsibilities: the per-session ConversationTopicPublisher registry + flushWindowMs timer scheduling
// + the closing of v4/command -> CommandInbox -> host executor.
//
// Layering discipline:
// - This class does no network IO: physical frames go to the host via host.emitWireFrame (stdio notification / test collector).
// - Command side effects are not implemented in this class: after inbox adjudication passes, host operations go through host.executeCommand;
//   unimplemented commands return via a structured error.
// - The flush timer is the only time source; the publisher itself stays pure advancement (boundary unchanged).
import type {
  DynamicWorkflowRunArtifact,
  DynamicWorkflowRunArtifactBytes,
  DynamicWorkflowRunArtifactItemsResult,
  DynamicWorkflowRunWorkspaceNode,
  DynamicWorkflowRunWorkspaceNodeResult,
  DynamicWorkflowRunEventsResult,
  DynamicWorkflowRunSessionSummary,
  MessageWithParts,
  SessionEvent,
  TargetChangedPayload,
  TurnId,
  FileSystemErrorCode,
} from "@spark/contracts";
import type { ConversationSnapshot } from "@spark/shared/zcode-protocol-v4";
import {
  SessionEventType,
  isFileSystemPortError,
  slimRetainedModelRequest,
} from "@spark/contracts";
import type { SparkWorkspaceRef } from "@spark/shared";
import { extractMarkdownArtifactImageRefs } from "@spark/shared";
import type {
  CommandAck,
  AttachmentRef,
  CommandEnvelope,
  CommandKey,
  CommandResult,
  ConversationRowTarget,
  CommandsQueryResult,
  ConversationInputIntent,
  ConversationTopicFrame,
  QueueItem,
  RoutedTopicFrame,
  RoutedTopicWireFrame,
  SessionSummary,
  SessionsIndexReconcileParams,
  SessionsIndexReconcileResult,
  SessionsIndexTopicFrame,
  SubscribeAck,
  V4AttachmentBeginResult,
  V4AttachmentChunkResult,
  V4AttachmentCommitResult,
  V4AttachmentPreviewSourceResult,
  V4AttachmentReadResult,
  V4ConversationAttachmentReadResult,
  V4ConversationAttachmentStatResult,
  V4ConversationFileChangesResult,
  V4ConversationFileRewindPreviewResult,
  V4ConversationPlansResult,
  V4ConversationWorkflowRunArtifactDataResult,
  V4ConversationWorkflowRunArtifactReadResult,
  V4ConversationWorkflowRunArtifactsResult,
  V4ConversationWorkflowRunNodeResultResult,
  V4ConversationWorkflowRunWorkspaceResult,
  V4ConversationWorkflowRunEventsResult,
  V4ConversationWorkflowRunsResult,
  V4ConversationRowsRangeResult,
  WorkspaceConfigState,
  WorkspaceConfigTopicFrame,
  ConversationTelemetryFact,
  CuaPermissionObservation,
  ConversationOpenTiming,
} from "@spark/shared/zcode-protocol-v4";
import {
  DELIVERY_PROFILES,
  PROTOCOL_V4_LIMITS,
  SPARK_ATTACHMENT_FAULT_CODES,
  SparkAttachmentFaultError,
  readSparkAttachmentFaultCode,
  encodeTopicWireFrames,
  commandsQueryParamsSchema,
  commandsQueryResultSchema,
  parseCommandEnvelope,
  measureTopicNotificationEnvelopeBytes,
  parseConversationTopic,
  parseSessionsIndexTopic,
  sessionsIndexReconcileParamsSchema,
  sessionsIndexReconcileResultSchema,
  parseWorkspaceConfigTopic,
  v4AttachmentAbortParamsSchema,
  v4AttachmentBeginParamsSchema,
  v4AttachmentChunkParamsSchema,
  v4AttachmentCommitParamsSchema,
  v4AttachmentPreviewSourceParamsSchema,
  v4AttachmentPreviewSourceResultSchema,
  v4AttachmentReadParamsSchema,
  v4ConversationAttachmentReadParamsSchema,
  v4ConversationAttachmentReadResultSchema,
  v4ConversationAttachmentStatParamsSchema,
  v4ConversationAttachmentStatResultSchema,
  v4ConnectionFlowParamsSchema,
  v4ConversationFileChangesParamsSchema,
  v4ConversationFileRewindPreviewParamsSchema,
  v4ConversationPlansParamsSchema,
  WORKFLOW_ARTIFACT_LIMITS,
  v4ConversationWorkflowRunArtifactDataParamsSchema,
  v4ConversationWorkflowRunArtifactDataResultSchema,
  v4ConversationWorkflowRunArtifactReadParamsSchema,
  v4ConversationWorkflowRunArtifactReadResultSchema,
  v4ConversationWorkflowRunArtifactsParamsSchema,
  v4ConversationWorkflowRunArtifactsResultSchema,
  v4ConversationWorkflowRunNodeResultParamsSchema,
  v4ConversationWorkflowRunNodeResultResultSchema,
  v4ConversationWorkflowRunWorkspaceParamsSchema,
  v4ConversationWorkflowRunWorkspaceResultSchema,
  WORKFLOW_WORKSPACE_LIMITS,
  WORKFLOW_RUN_EVENTS_PAGE_LIMITS,
  v4ConversationWorkflowRunEventsParamsSchema,
  v4ConversationWorkflowRunEventsResultSchema,
  v4ConversationWorkflowRunsParamsSchema,
  v4ConversationWorkflowRunsResultSchema,
  v4ConversationRowsRangeParamsSchema,
  v4ConversationResyncParamsSchema,
  v4ConversationSubscribeParamsSchema,
  v4ConversationUnsubscribeParamsSchema,
} from "@spark/shared/zcode-protocol-v4";
import { AttachmentUploadRegistry } from "./attachment-upload-registry.js";
import {
  ColdSessionResumeCoordinator,
  V4SessionNotResidentError,
  V4SubscribeSessionUnavailableError,
  type ColdSessionResumeOutcome,
} from "./cold-session-resume.js";
import { CommandInbox } from "./command-inbox.js";
import {
  ConversationTopicPublisher,
  ProjectionPayloadTooLargeError,
} from "./conversation-topic-publisher.js";
import type {
  SessionConfigSeed,
  SessionSubagentsSeed,
  SessionUsageSeed,
} from "./product-projection.js";
import type { ConversationRowTargetAction } from "./product-projection.js";
import { SessionsIndexFanoutThrottle } from "./sessions-index-fanout-throttle.js";
import { SessionsIndexPublisher } from "./sessions-index-publisher.js";
import { SessionsIndexPublisherRegistry } from "./sessions-index-publisher-registry.js";
import { WorkspaceConfigPublisher } from "./workspace-config-publisher.js";
import type { TopicFrameReservation } from "./topic-frame-reservation.js";
import {
  ConversationTelemetryFactNormalizer,
  PluginDiscoveryFactNormalizer,
} from "./conversation-telemetry-facts.js";
import { CuaPermissionObservationNormalizer } from "./cua-permission-observation.js";
import { V4CapabilityUnsupportedError } from "./commands/handlers/interaction-background.js";

function toRuntimeTurnId(turnId: string | null): TurnId | null {
  // The conversation projection keeps product turnId as string for row indexing;
  // when leaving the gateway to call runtime file-digest/rollback capabilities, the contracts branded types must be restored.
  return turnId as TurnId | null;
}

function rowTargetActionForCommand(
  type: CommandEnvelope["type"],
): ConversationRowTargetAction | null {
  switch (type) {
    case "forkAssistant":
    case "editUserQuery":
    case "retryTurn":
    case "applyFileRewind":
    case "setAssistantFeedback":
    case "setHighspeedMetrics":
      return type;
    default:
      return null;
  }
}

interface PersistedEventsLoadResult {
  events: SessionEvent[];
  synthesized: boolean;
  /** The store-verified child manifest injected after durable transcript replay, before the live buffer backfills. */
  subagentsSeed?: SessionSubagentsSeed;
  workflowActivityHistory?: import("@spark/contracts").DynamicWorkflowActivityHistory | null;
  /** shared_context generates no visible row; only the desensitized handover metadata goes down. */
  sharedContextImport?: ConversationSnapshot["sharedContextImport"];
  /** The raw sequence watermark the memory eventStore already included when taking the snapshot. */
  sourceEventSeq?: number;
  /** The seed using the same capacity as this history event batch; null means queried but no historical watermark. */
  usageSeed?: SessionUsageSeed | null;
}

export type V4GatewayErrorContext = Record<string, unknown>;

/**
 * One already-read **whole bytes**, for chunked reads to reuse.
 *
 * Two families share this table: the preview of sent attachments (`attachmentRead`) and the bytes of dwf user-facing artifacts
 * (`workflowRunArtifactRead`). Sharing is intentional - the two invalidation rules are word-for-word identical (TTL, byte budget,
 * oldest evicted first, cleared by `sessionId` on session destroy), and splitting into two tables would give two **separate** byte budgets,
 * making the constraint "at most how many bytes cached" impossible to state.
 *
 * The key space is told apart by the **first-segment label** (`att` / `dwfart`), not by field count or content - both family keys are
 * NUL-separated four/five segments, same segment count, and content may collide too (an artifact id called "1" and an attachmentIndex
 * 1 would look the same); only a first segment that can never be equal is provable isolation.
 *
 * `bytes` null means the read is still in flight: it then counts against no budget and is not evicted by budget (evicting an entry being
 * awaited would only make the next chunk re-read the whole file, exactly what this table exists to eliminate).
 */
interface BinaryReadCacheEntry {
  sessionId: string;
  accessedAt: number;
  bytes: number | null;
  payload: Promise<{ bytes: Uint8Array; mediaType: string }>;
}

export interface V4GatewayHost {
  /** While tearing down the old instance, subscriptions must not preemptively rebuild the publisher. */
  isSessionStopping?(sessionId: string): boolean;
  cliVersion?: string;
  /** Whether the session is active in the host registry (the basis of the inbox sessionNotFound adjudication). */
  sessionExists(sessionId: string): boolean;
  /**
   * The V4 cold-recovery hook. The gateway wraps runtime activation and projection
   * hydration in the same READY promise; the host only recovers the record.
   */
  loadPersistedMessages?(sessionId: string): Promise<MessageWithParts[]>;
  retainSessionRuntime?(sessionId: string): Promise<() => void>;
  resumePersistedSession?(
    sessionId: string,
    resumeThoughtLevel?: string,
    workspace?: SparkWorkspaceRef,
    additionalDirectories?: string[],
    persistedMessages?: MessageWithParts[],
  ): Promise<ColdSessionResumeOutcome>;
  /**
   * The downlink physical-frame exit (the host delivers: stdio notification / MessagePort / ws).
   *
   * A logical-frame fallback would bypass the 1MiB cap, sharding and the receiver atomic-assembly boundary; so production
   * hosts and test hosts must both explicitly accept physical wire, and the type layer no longer allows falling back to logical frames.
   */
  emitWireFrame(frame: RoutedTopicWireFrame): void;
  /** Body-free facts of the current-process live ingest; not cached, not entering topic replay. */
  emitConversationTelemetryFact?(fact: ConversationTelemetryFact): void;
  /** Admission attribution is notified independently after the original started, not extending the old strict fact. */
  emitTurnAdmissionTelemetry?(
    fact: import("@spark/shared/zcode-protocol-v4").TurnAdmissionTelemetry,
  ): void;
  /** The current-process live model-request metrics; an independent notification, not entering the telemetry fact union. */
  emitModelRequestMetrics?(
    fact: import("@spark/shared/zcode-protocol-v4").ModelRequestMetricsFact,
  ): void;
  emitLocalTtftFacts?(facts: import("@spark/shared").LocalTtftFacts): void;
  /** The current-process live request_access permission facts; not cached, not entering topic replay. */
  emitCuaPermissionObservation?(observation: CuaPermissionObservation): void;
  /** The window side effect of a successful UI tool result; unrelated to conversation subscription or history hydration. */
  emitPluginUiToolResult?(result: PluginUiToolResultNotification): void;
  /**
   * sessions-index: session -> its workspaceId (the bucket key of the list topic).
   * Unimplemented (old host) -> the sessions-index path stays inactive as a whole (no-op), not affecting conversation.
   */
  getSessionWorkspaceId?(sessionId: string): string | null;
  /** sessions-index: the list-use metadata of a session (createdAt/parent session/last activity time). */
  getSessionIndexMeta?(sessionId: string): {
    createdAt: number;
    lastActivityAt: number;
    lastOutcome?: SessionSummary["lastOutcome"];
    parentSessionId?: string;
  } | null;
  /**
   * config seed: the current truth of the session runtime (model selection/thinking depth/collaboration mode).
   * The projection initial value must not hardcode empties - the runtime startup default model, the project-persisted mode preference, the last selection
   * recovered by a history-session resume all live only in the runtime (ModelSelected is only re-emitted after switchModelConfig,
   * and may be absent from the log entirely); the seed is their only channel into the projection.
   * Returns null for a session not on the register (the gateway skips, keeping the empty initial value); unimplemented (old host/test stub) the same.
   */
  getSessionConfigSeed?(sessionId: string): SessionConfigSeed | null;
  /** Reads only the session-creation-time App switches, not live settings or inferred Memory tool usage. */
  getSessionMemoryEnabled?(sessionId: string): boolean | undefined;
  /**
   * Cold-recovery usage seed: the transcript synthesis path may only generate a 0/default-window placeholder
   * ModelComplete; the host can provide the real watermark from persisted assistant tokens / the runtime snapshot.
   * When unimplemented, keep the event-log reduction result.
   */
  getSessionUsageSeed?(
    sessionId: string,
    persistedMessages?: MessageWithParts[],
  ): Promise<SessionUsageSeed | null> | SessionUsageSeed | null;
  /** sessions-index: the on-register session ids under a workspace (for the cold-start snapshot). */
  listWorkspaceSessionIds?(workspaceId: string): string[];
  /**
   * sessions-index: the draft check - sessions persisted deferred with no first input sent do not enter the list.
   * The old workspace prepare path pre-built deferred sessions (historically the list read sqlite,
   * and deferred ones were invisible for not landing on disk); after sessions-index derives from the live registry, these ghost drafts would
   * appear in the sidebar as "new task". Once the first sendText upgrades persistence to immediate,
   * the event stream naturally triggers fanOutToIndex to list the session. Unimplemented (old host/test stub) -> no filtering.
   */
  isDraftSession?(sessionId: string): boolean;
  /**
   * sessions-index: builds lightweight digests of all sessions of a workspace directly from the persisted store (cold-start seed).
   * Unloaded (no live publisher) sessions enter the list by it; loaded sessions are overwritten by the gateway with the live projection.
   * The store read is async, so a Promise is allowed (the gateway awaits on subscribe; a sync stub returns the array directly).
   */
  getStoredSessionSummaries?(workspaceId: string): Promise<SessionSummary[]> | SessionSummary[];
  reconcileSessions?(params: SessionsIndexReconcileParams): Promise<SessionsIndexReconcileResult>;
  /**
   * 3.3.6 remote-history compatibility: after idempotently claiming by the exact task allowlist, returns a strict identity digest.
   * Returns null for non-remote workspaces; failures may degrade to an empty array, and later allowlist-carrying subscriptions retry.
   */
  refreshLegacySessionSummaries?(
    workspaceId: string,
    legacyTaskIds: readonly string[],
  ): Promise<SessionSummary[] | null> | SessionSummary[] | null;
  /**
   * Digests of sessions whose cwd is inside a managed worktree under a local workspace (docs/git/worktree.md section 6.6.2).
   * ids are provided exactly by the Host from tasks-index; read-only, returned after the host validates ownership.
   */
  getWorktreeSessionSummaries?(
    workspaceId: string,
    sessionIds: readonly string[],
  ): Promise<SessionSummary[]> | SessionSummary[];
  /**
   * workspace-config: the config catalog of a workspace (config options + slash commands).
   * Both the subscribe-time seed and the invalidateWorkspaceConfig re-pull go through here.
   * Unimplemented (old host / test stub) -> the workspace-config path degrades to an empty-catalog snapshot.
   */
  getWorkspaceConfig?(
    workspaceId: string,
  ): Promise<WorkspaceConfigState | null> | WorkspaceConfigState | null;
  readBackgroundBashOutput?(sessionId: string, workId: string): Promise<BackgroundBashOutputResult>;
  /** Executes the side effect of an accepted command; the return value goes into ACK.result (fork/createSession carry sessionId). */
  executeCommand(
    envelope: CommandEnvelope,
    admission?: { admissionSeq: number; admittedAt: number; queueItemId: string },
  ): Promise<CommandResult | undefined>;
  /** Before an input command executes, the durable admission lands first; returns the same complete intent for inbox pin. */
  admitCommandInput?(
    envelope: CommandEnvelope,
    admission: { admissionSeq: number; admittedAt: number; queueItemId: string },
  ): Promise<ConversationInputIntent | null>;
  cancelCommandInput?(
    envelope: CommandEnvelope,
    queueItemId: string,
    reason: string,
  ): Promise<void>;
  /** Terminates the current turn when the projection crosses 16MiB while running; the gateway guarantees only one call per fault cycle. */
  terminateTurnForProjectionFault?(
    sessionId: string,
    reasonCode: "proto.payloadTooLarge",
  ): Promise<void> | void;
  /** The commands/query persistence fallback; the four sources must hit precisely by sourceCommandId. */
  lookupTranscriptCommand?(key: CommandKey): Promise<CommandAck | null> | CommandAck | null;
  lookupTimelineCommand?(key: CommandKey): Promise<CommandAck | null> | CommandAck | null;
  lookupChildCommand?(key: CommandKey): Promise<CommandAck | null> | CommandAck | null;
  lookupDiscardedCommand?(key: CommandKey): Promise<CommandAck | null> | CommandAck | null;
  /** After the transcript atomic promotion, synchronously invalidates the old lazy seed, then unpins the CommandInbox live pin. */
  invalidatePersistentCommandFacts?(sessionId: string): void;
  /** The canonical goal complete has entered the projection; the host side effect must be detached, never blocking ingest. */
  onTargetCompleted?(sessionId: string, event: SessionEvent): void;
  /** The Highspeed real elapsed time lands on the transcript at the CLI end state; the host side effect must be detached. */
  onHighspeedTurnTerminal?(
    sessionId: string,
    event: SessionEvent,
    snapshot: ConversationSnapshot,
  ): void;
  /** After the full chunk transaction commits, writes the session artifact at once. */
  putSessionAttachment?(
    sessionId: string,
    input: { fileName: string; mime: string; bytes: Uint8Array },
  ): Promise<{ ref: string }>;
  /** Read-only query of sent image/video/PDF; enters the host only after the gateway completes row/ref authorization. */
  readSessionAttachment?(
    sessionId: string,
    input: {
      ref: string;
      mime: string;
      maxBytes: number;
      messageId?: string;
      attachmentIndex?: number;
    },
  ): Promise<{ bytes: Uint8Array; mediaType: string }>;
  /** The Share selection-phase userInput attachment metadata stat; the gateway completes row/index authorization first. */
  statSessionAttachment?(
    sessionId: string,
    input: {
      ref: string;
      mime: string;
      messageId?: string;
      attachmentIndex?: number;
    },
  ): Promise<{ totalBytes: number; mediaType: string; mtimeMs?: number }>;
  /** The Desktop-local sent video path; enters the host only after the gateway completes row/index authorization. */
  resolveSessionAttachmentPreviewSource?(
    sessionId: string,
    input: {
      ref: string;
      mime: string;
      messageId?: string;
      attachmentIndex?: number;
    },
  ): Promise<V4AttachmentPreviewSourceResult>;
  getConversationFileChanges?(
    sessionId: string,
    targetRowId: number,
    messageIds: string[],
    targetTurnId: TurnId | null,
  ): Promise<V4ConversationFileChangesResult>;
  previewConversationFileRewind?(
    sessionId: string,
    targetRowId: number,
    messageIds: string[],
    targetTurnId: TurnId | null,
  ): Promise<V4ConversationFileRewindPreviewResult>;
  /**
   * The workflow-run event-log pagination (the details-page audit surface). Absent = the session runtime lacks this capability
   * (the dwf journal unavailable -> the run service never constructed); the gateway answers a structured capability-not-supported error by this.
   */
  listDynamicWorkflowRunEvents?(
    sessionId: string,
    input: { runId: string; afterSequence?: number; limit?: number; maxBytes?: number },
  ): Promise<DynamicWorkflowRunEventsResult>;
  /**
   * The enumeration surface of dwf runs (the discovery query after restart).
   * Absence conditions same as {@link listDynamicWorkflowRunEvents}.
   */
  listDynamicWorkflowRuns?(
    sessionId: string,
    input: { limit?: number },
  ): Promise<DynamicWorkflowRunSessionSummary[]>;
  /**
   * The **user-facing artifact** read surface of a workflow run. The three are present together,
   * absent together (registered under the same condition app-side). Absence conditions same as {@link listDynamicWorkflowRunEvents}.
   *
   * Note on terms: artifact = the output a script publishes for the user via `artifact.*`, not the run top-level return value.
   */
  listDynamicWorkflowRunArtifacts?(
    sessionId: string,
    input: { runId: string },
  ): Promise<readonly DynamicWorkflowRunArtifact[] | undefined>;
  listDynamicWorkflowRunArtifactItems?(
    sessionId: string,
    input: {
      runId: string;
      artifactId: string;
      afterSequence?: number;
      limit: number;
      maxBytes: number;
      fields?: readonly string[];
    },
  ): Promise<DynamicWorkflowRunArtifactItemsResult>;
  readDynamicWorkflowRunArtifact?(
    sessionId: string,
    input: { runId: string; artifactId: string; version: number },
  ): Promise<DynamicWorkflowRunArtifactBytes | undefined>;
  /**
   * The workspace transcript of a workflow run: the two are present together,
   * absent together. Authorization is host-side (the run belongs to this session); rejection and unknown both return `undefined`.
   */
  listDynamicWorkflowRunWorkspaceNodes?(
    sessionId: string,
    input: { runId: string },
  ): Promise<readonly DynamicWorkflowRunWorkspaceNode[] | undefined>;
  readDynamicWorkflowRunNodeResult?(
    sessionId: string,
    input: { runId: string; siteId: string; ordinal: number; maxBytes: number },
  ): Promise<DynamicWorkflowRunWorkspaceNodeResult | undefined>;
  /**
   * hydration: reads the session persisted events for cold-subscription projection rebuild (fork child / resume /
   * app-restart). `synthesized=true` means the event log cannot cover the transcript, and events are synthesized back from
   * the transcript - then even an existing cold publisher (built preemptively by the fork-resume ingest)
   * must be **rebuilt**, or history never enters the projection. `synthesized=false` (a complete event log) keeps the
   * existing live publisher (streaming must not be interrupted by a rebuild). Unimplemented (old host) degrades cold subscription to an empty projection.
   */
  loadPersistedEvents?(
    sessionId: string,
    persistedMessages?: MessageWithParts[],
  ): Promise<PersistedEventsLoadResult>;
  /** Only for low-frequency lifecycle and recovery adjudication; high-frequency event/stream traces are forbidden from production logs. */
  onDebug?(message: string): void;
  onError?(scope: string, error: unknown, context?: V4GatewayErrorContext): void;
}

export interface ConversationV4GatewayOptions {
  now?: () => number;
  /** The logEpoch generator (default in-process random; tests inject a fixed value for determinism). */
  createLogEpoch?: (sessionId: string) => string;
}

interface FlushState {
  sessionId: string;
  topic: string;
  subscriptionId: string;
  connectionId: string;
  deliveryProfile: "continuous" | "replayable";
  flushWindowMs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

interface HydrationBuffer {
  cancelled: boolean;
  eventIds: Set<string>;
  rawEvents: SessionEvent[];
}

interface RawSequenceState {
  /** The runtime raw cursor already consumed by cold snapshot or live replay. */
  sourceEventSeq: number;
  /** transportSeq = rawSeq + offset; corrected forward on meeting sequence=0. */
  offset: number;
  lastTransportSeq: number;
  seenEventIds: Set<string>;
  /** Events the publisher has successfully applied; ones the runtime sink has seen but still in the gap buffer are not in this set. */
  appliedEventIds: Set<string>;
  /** The publisher apply-failure fact; must reject immediately even when a temporary sink registers a waiter late. */
  failedEventById: Map<string, Error>;
  /** notify sinks may be out of order; drain to the projection only from sourceEventSeq+1 continuously. */
  pendingByRawSeq: Map<number, SessionEvent>;
  /** When synthesized hydration rebuilds the projection, backfills the raw facts that arrived after the persistent-read boundary. */
  recentRawEventsById: Map<string, SessionEvent>;
}

interface ProjectionEventCommitWaiter {
  resolve(): void;
  reject(error: Error): void;
}

const PROJECTION_EVENT_COMMIT_TIMEOUT_MS = 25_000;
const MAX_TELEMETRY_EVENT_IDS = 2_000;
/** After a detached subagent child ends with no subscribers, how long the publisher is kept before the low-frequency tick releases it. */
export const DETACHED_CHILD_PUBLISHER_GRACE_MS = 120_000;

class ProjectionEventCommitWaitError extends Error {
  constructor(
    readonly reasonCode:
      | "fault.projectionEventCommit.aborted"
      | "fault.projectionEventCommit.applyFailed"
      | "fault.projectionEventCommit.disposed"
      | "fault.projectionEventCommit.gatewayDisposed"
      | "fault.projectionEventCommit.rehydrated"
      | "fault.projectionEventCommit.timeout",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ProjectionEventCommitWaitError";
  }
}

/**
 * The server-internal dispatch result: the initial frame is only consumed by the request-scoped post-response outbox,
 * and the public JSON-RPC result schema stays strictly `{ ack }`.
 */
export interface V4SubscribeDispatchResult<TFrame> {
  ack: SubscribeAck & { openTiming?: ConversationOpenTiming };
  initialFrame: TFrame | null;
  initialWires: RoutedTopicWireFrame[];
  commit(): boolean;
}

export function encodeReservedTopicFrame(
  reservation: TopicFrameReservation<RoutedTopicFrame>,
): RoutedTopicWireFrame[] {
  return encodeTopicWireFrames(reservation.frame, {
    deliveryKind: reservation.deliveryKind,
    topic: reservation.frame.topic,
    subscriptionId: reservation.frame.subscriptionId,
    logicalFrameId: reservation.logicalFrameId,
    logicalFrameOrdinal: reservation.logicalFrameOrdinal,
    measurePhysicalFrameBytes: (wire) => measureTopicNotificationEnvelopeBytes(wire).maxBytes,
  }) as RoutedTopicWireFrame[];
}

/** Commits the publisher watermark only after all physical wire is accepted downstream. */
export function emitReservedTopicFrame<F extends RoutedTopicFrame>(
  reservation: TopicFrameReservation<F>,
  emit: (wire: RoutedTopicWireFrame) => unknown,
): boolean {
  const wires = encodeReservedTopicFrame(reservation as TopicFrameReservation<RoutedTopicFrame>);
  for (const wire of wires) emit(wire);
  return reservation.commit();
}

function subscriptionRouteKey(topic: string, subscriptionId: string, connectionId: string): string {
  return `${topic}\0${subscriptionId}\0${connectionId}`;
}

function defaultLogEpoch(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function artifactRefBelongsToSession(ref: string, sessionId: string): boolean {
  // LEGACY COMPAT: references written before the scheme rename use the old scheme (same length).
  return ref.startsWith(`spark-artifact://${encodeURIComponent(sessionId)}/`) || ref.startsWith(`zcode-artifact://${encodeURIComponent(sessionId)}/`);
}

/** The error-code set of an attachment "definitely not existing" at the filesystem layer. */
const MISSING_ATTACHMENT_FS_CODES = new Set<FileSystemErrorCode>([
  "not_found",
  "is_directory",
  "not_file",
]);

/**
 * Normalizes errors thrown by host / FileSystemPort into an attachment fault with a stable code.
 * When the host already gave a structured fault code, pass it through; otherwise judge by FileSystemPortError.code;
 * when neither matches, keep the original error and let the upper layer treat it as "unknown", never guessing a definite classification.
 */
function toShareStatFault(error: unknown): unknown {
  if (readSparkAttachmentFaultCode(error)) return error;
  if (isFileSystemPortError(error) && MISSING_ATTACHMENT_FS_CODES.has(error.code)) {
    return new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.shareStatNotFound, {
      cause: error,
    });
  }
  return error;
}

export class ConversationV4Gateway {
  private readonly publishers = new Map<string, ConversationTopicPublisher>();
  /** sessions-index: workspaceId -> list publisher (parallel to conversation, independent seq/logEpoch). */
  private readonly indexPublishers = new SessionsIndexPublisherRegistry();
  /** workspace-config: workspaceId -> config-catalog publisher (conflated wholesale-replacement state). */
  private readonly configPublishers = new Map<string, WorkspaceConfigPublisher>();
  /** Sessions that finished their first hydration (avoiding duplicate rebuild / double counting, see hydratePublisher). */
  private readonly hydratedSessions = new Set<string>();
  /** First hydration single-flights per session; concurrent panes share the same rebuild result. */
  private readonly hydrationInFlight = new Map<string, Promise<ConversationTopicPublisher>>();
  /** The READY watermark from cold activation to hydration; blocks only the command/query during this recovery. */
  private readonly historyOpenings = new Map<
    string,
    {
      history: Promise<ConversationTopicPublisher>;
      messages: Promise<MessageWithParts[]>;
      finished: Promise<void>;
      start: () => void;
      cancel: () => void;
    }
  >();
  private readonly readyFlights = new Map<string, Promise<ConversationTopicPublisher>>();
  /** Raw accepted events inside the load-await window; backfilled by cursor/eventId after rebuild. */
  private readonly hydrationBuffers = new Map<string, HydrationBuffer>();
  /** The per-session monotonic mapping between the transcript synthesized sequence and the runtime raw sequence. */
  private readonly rawSequenceStates = new Map<string, RawSequenceState>();
  /** connection-independent; command admission decouples from the transport subscription lifecycle. */
  private readonly projectionEventCommitWaiters = new Map<
    string,
    Map<string, Set<ProjectionEventCommitWaiter>>
  >();
  /** A live child with no independent bootstrap record, fed raw events continuously by the parent runtime. */
  private readonly detachedLiveSessions = new Set<string>();
  /**
   * The parent-record attribution and end time of a detached subagent child. The child has no record of its own, so its publisher can only be released with the parent record,
   * or by the low-frequency tick after the turn ends with no subscribers and grace passes; otherwise it would reside until process exit.
   */
  private readonly detachedChildParent = new Map<string, string>();
  private readonly detachedChildrenByParent = new Map<string, Set<string>>();
  private readonly detachedTerminalAt = new Map<string, number>();
  /** The cold-recovery coordinator (existing activation single-flight + error classification). */
  private readonly coldResume: ColdSessionResumeCoordinator;
  /** Subscribe -> flush scheduling state (the publisher holds no timers internally; scheduling belongs to the gateway). */
  private readonly flushStates = new Map<string, FlushState>();
  /** A control reservation whose ACK/outbox is not yet admitted must not be preempted by online flush. */
  private readonly controlReservations = new WeakSet<object>();
  /** The transport high-water pause isolates only by trusted connectionId, changing no ingest/publisher truth. */
  private readonly pausedConnections = new Set<string>();
  /** One out-of-bounds cycle triggers only one runtime stop; released when the end-state event arrives. */
  private readonly projectionFaultedSessions = new Set<string>();
  private readonly inbox: CommandInbox;
  private readonly attachmentUploads: AttachmentUploadRegistry;
  private readonly binaryReadCache = new Map<string, BinaryReadCacheEntry>();
  private binaryReadCacheBytes = 0;
  private readonly localTtft = new LocalTtftRecorder(
    localTtftNow,
    () => {
      this.host.onError?.(
        "v4.localTtft.completedCapacity",
        new Error("TTFT completed record capacity exceeded"),
      );
    },
    (facts) => {
      const parsed = localTtftFactsSchema.safeParse(facts);
      if (parsed.success) this.host.emitLocalTtftFacts?.(parsed.data);
    },
  );
  /** The index fan-out throttle of high-frequency progress events (14-sessions-index "Event fan-out cadence"). */
  private readonly indexFanoutThrottle = new SessionsIndexFanoutThrottle({
    publish: (sessionId) => this.publishCurrentSummaryToIndex(sessionId),
  });
  private readonly attachmentPruneTimer: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  private readonly createLogEpoch: (sessionId: string) => string;
  private readonly telemetryNormalizer = new ConversationTelemetryFactNormalizer();
  private readonly pluginDiscoveryNormalizer = new PluginDiscoveryFactNormalizer();
  private readonly cuaPermissionNormalizer = new CuaPermissionObservationNormalizer();
  private readonly telemetryEventIds = new Set<string>();
  private disposed = false;

  /** The lightweight metadata update after a session entry state change, without replaying conversation events. */
  updateSharedContextImport(
    sessionId: string,
    source: ConversationSnapshot["sharedContextImport"],
  ): void {
    const publisher = this.publishers.get(sessionId);
    if (!publisher) return;
    publisher.seedSharedContextImport(source);
    for (const [routeKey, state] of this.flushStates) {
      if (state.sessionId === sessionId) this.scheduleFlush(routeKey, state, publisher);
    }
  }

  /** Published after the durable session_input commits, before Core starts; the lifecycle is still controlled by the original owner. */
  admitPendingInput(sessionId: string, envelope: CommandEnvelope, admittedAt: number): void {
    const publisher = this.ensurePublisher(sessionId);
    const snapshot = publisher.getSnapshot();
    if (
      snapshot.pendingCommands.some((command) => command.commandId === envelope.commandId) ||
      snapshot.queue.items.some((item) => item.sourceCommandId === envelope.commandId)
    )
      return;
    this.updatePendingInputs(sessionId, publisher, [
      ...snapshot.pendingCommands,
      {
        commandId: envelope.commandId,
        clientId: envelope.clientId,
        type: envelope.type,
        state: "accepted",
        at: admittedAt,
      },
    ]);
  }

  cancelPendingInput(sessionId: string, commandId: string): void {
    const publisher = this.publishers.get(sessionId);
    if (!publisher) return;
    const pending = publisher.getSnapshot().pendingCommands;
    const remaining = pending.filter((command) => command.commandId !== commandId);
    if (remaining.length !== pending.length)
      this.updatePendingInputs(sessionId, publisher, remaining);
  }

  private updatePendingInputs(
    sessionId: string,
    publisher: ConversationTopicPublisher,
    pending: ConversationSnapshot["pendingCommands"],
  ): void {
    publisher.setPendingCommands(pending);
    const sequence = this.getOrCreateRawSequenceState(sessionId);
    sequence.lastTransportSeq = publisher.getSnapshot().seq;
    sequence.offset = sequence.lastTransportSeq - sequence.sourceEventSeq;
    for (const [routeKey, state] of this.flushStates) {
      if (state.sessionId === sessionId) this.scheduleFlush(routeKey, state, publisher);
    }
  }

  constructor(
    private readonly host: V4GatewayHost,
    options: ConversationV4GatewayOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.createLogEpoch = options.createLogEpoch ?? defaultLogEpoch;
    this.coldResume = new ColdSessionResumeCoordinator(host);
    this.inbox = new CommandInbox({
      prepareDecision: async (envelope) => {
        // A restart is waiting for the old inbox to close; a late command must not wait back on the same restart, forming a mutual wait.
        if (envelope.sessionId && this.host.isSessionStopping?.(envelope.sessionId))
          throw new Error("fault.sessionLifecycle.stopping");
        if (
          envelope.sessionId &&
          (envelope.type === "renameSession" || envelope.type === "deleteSession") &&
          !this.host.sessionExists(envelope.sessionId)
        ) {
          // Renaming/deleting a history row is still written by the CLI original command as the persistent fact; cold recovery happens only after the real command admission.
          // The identity takes the Host-injected workspace (docs/git/worktree.md section 9.3), otherwise the worktree session key
          // would be rebuilt into the worktree path by the stored cwd.
          // An old title handover may resume before the subscription starts. Reusing the two-phase opening lets a later history subscription
          // read the first frame; the migration command still waits on the same READY, building no extra publisher or execution instance.
          if (this.host.loadPersistedMessages)
            await this.prepareSessionHistory(envelope.sessionId, envelope.workspace);
          await this.ensureColdReadyPublisher(envelope.sessionId, undefined, envelope.workspace);
        }
        if (
          envelope.sessionId &&
          (envelope.type === "sendText" || envelope.type === "sendGoalCommand") &&
          !this.host.sessionExists(envelope.sessionId)
        ) {
          // Idle auto-release (resident pool) may unload a persisted session while its window stays open;
          // the next message must transparently reload it instead of failing on a missing runtime record.
          // Same two-phase opening as rename/delete: history first, then the shared READY watermark.
          if (this.host.loadPersistedMessages)
            await this.prepareSessionHistory(envelope.sessionId, envelope.workspace);
          await this.ensureColdReadyPublisher(envelope.sessionId, undefined, envelope.workspace);
        }
      },
      getRevision: (sessionId) => {
        if (
          !this.host.sessionExists(sessionId) &&
          !this.publishers.get(sessionId)?.getSnapshot().runtimeInitialization
        )
          return null;
        // A known session with no events yet -> projection not built, revision counts as 0 (the draft start).
        return this.publishers.get(sessionId)?.getSnapshot().revision ?? 0;
      },
      getLogEpoch: (sessionId) => this.publishers.get(sessionId)?.getSnapshot().logEpoch ?? null,
      validateRowTarget: (envelope) => {
        const action = rowTargetActionForCommand(envelope.type);
        if (!action || envelope.sessionId === null) return { verdict: "allow" };
        const target = (envelope.payload as { target?: ConversationRowTarget }).target;
        if (!target) return { verdict: "reject", reasonCode: "proto.invalidPayload" };
        const resolution = this.publishers
          .get(envelope.sessionId)
          ?.resolveRowActionTarget(target, action);
        if (!resolution) return { verdict: "stale", reasonCode: "proto.staleTarget" };
        if (resolution.ok) return { verdict: "allow" };
        return resolution.status === "stale"
          ? { verdict: "stale", reasonCode: resolution.reasonCode }
          : { verdict: "reject", reasonCode: resolution.reasonCode };
      },
      // Rejects new execution after inbox dedup, not accepting unready input into the run queue.
      guard: (envelope) => {
        const initialization =
          envelope.sessionId === null
            ? undefined
            : this.publishers.get(envelope.sessionId)?.getSnapshot().runtimeInitialization;
        return initialization && initialization.status !== "ready"
          ? {
              verdict: "reject",
              reasonCode:
                initialization.status === "failed"
                  ? "guard.runtimeInitializationFailed"
                  : "guard.runtimeInitializing",
            }
          : { verdict: "allow" };
      },
      lookupTranscriptCommand: (key) => this.host.lookupTranscriptCommand?.(key) ?? null,
      lookupTimelineCommand: (key) => this.host.lookupTimelineCommand?.(key) ?? null,
      lookupChildCommand: (key) => this.host.lookupChildCommand?.(key) ?? null,
      lookupDiscardedCommand: (key) => this.host.lookupDiscardedCommand?.(key) ?? null,
      now: this.now,
    });
    this.attachmentUploads = new AttachmentUploadRegistry({
      now: this.now,
      putSessionAttachment: async (sessionId, input) => {
        if (!this.host.putSessionAttachment) {
          throw new Error("fault.attachment.putUnsupported");
        }
        return this.host.putSessionAttachment(sessionId, input);
      },
    });
    this.attachmentPruneTimer = setInterval(
      () => this.attachmentUploads.pruneExpired(),
      Math.min(30_000, PROTOCOL_V4_LIMITS.attachmentUploadTtlMs),
    );
    (
      this.attachmentPruneTimer as ReturnType<typeof setInterval> & { unref?: () => void }
    ).unref?.();
  }

  setConnectionFlowState(rawParams: unknown): void {
    const params = v4ConnectionFlowParamsSchema.parse(rawParams);
    if (params.state === "closed") {
      this.pausedConnections.delete(params.connectionId);
      this.clearConnectionFlushTimers(params.connectionId);
      this.attachmentUploads.clearConnection(params.connectionId);
      return;
    }
    if (params.state === "saturated") {
      if (this.pausedConnections.has(params.connectionId)) return;
      this.pausedConnections.add(params.connectionId);
      this.clearConnectionFlushTimers(params.connectionId);
      return;
    }
    if (!this.pausedConnections.delete(params.connectionId)) return;
    this.flushConnection(params.connectionId);
  }

  private clearConnectionFlushTimers(connectionId: string): void {
    for (const state of this.flushStates.values()) {
      if (state.connectionId !== connectionId || state.timer === null) continue;
      clearTimeout(state.timer);
      state.timer = null;
    }
  }

  private flushConnection(connectionId: string): void {
    for (const [routeKey, state] of this.flushStates) {
      if (state.connectionId !== connectionId) continue;
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      const publisher = this.publishers.get(state.sessionId);
      if (!publisher?.hasSubscription(state.subscriptionId, connectionId)) {
        this.flushStates.delete(routeKey);
        continue;
      }
      const reservation = publisher.reserveFlush(state.subscriptionId);
      if (!reservation) continue;
      try {
        this.emitReservation(reservation);
      } catch (error) {
        this.host.onError?.("v4.frame.emit", error);
      }
    }
    for (const workspaceId of this.indexPublishers.keys()) {
      this.flushIndex(workspaceId, connectionId);
    }
    for (const workspaceId of this.configPublishers.keys()) {
      this.flushConfig(workspaceId, connectionId);
    }
  }

  /** The authoritative event entry: projection advance + per-subscriber framing scheduled by profile.flushWindowMs. */
  ingest(sessionId: string, event: SessionEvent): void {
    if (this.disposed) return;
    const hydrationBuffer = this.hydrationBuffers.get(sessionId);
    if (hydrationBuffer) {
      const eventId = String(event.id);
      if (hydrationBuffer.eventIds.has(eventId)) return;
      // Record the raw fact first; it may temporarily not enter the publisher because predecessors have not arrived.
      hydrationBuffer.eventIds.add(eventId);
      hydrationBuffer.rawEvents.push(event);
    }
    this.emitLiveTelemetryFact(sessionId, event);
    for (const normalizedEvent of this.normalizeRuntimeEventSequence(sessionId, event)) {
      try {
        this.localTtft.event(sessionId, normalizedEvent);
      } catch (error) {
        try {
          this.host.onError?.("v4.localTtft.observe", error);
        } catch {
          /* Diagnostic callbacks must not block actual content either. */
        }
      }
      this.ingestNormalizedEvent(sessionId, normalizedEvent);
    }
  }

  private emitLiveTelemetryFact(sessionId: string, event: SessionEvent): void {
    const eventId = String(event.id);
    // The main session and a detached child each keep their own event sequence, so eventId cannot be assumed globally unique across
    // sessions. Old dedup by eventId only would misjudge the child same-number events as main-session replays,
    // silently dropping the foreground Subagent real-turn facts.
    const telemetryEventKey = `${sessionId}\0${eventId}`;
    if (this.telemetryEventIds.has(telemetryEventKey)) return;
    this.telemetryEventIds.add(telemetryEventKey);
    if (this.telemetryEventIds.size > MAX_TELEMETRY_EVENT_IDS) {
      const oldest = this.telemetryEventIds.values().next().value;
      if (typeof oldest === "string") this.telemetryEventIds.delete(oldest);
    }
    try {
      const config =
        this.publishers.get(sessionId)?.getSnapshot().config ??
        this.host.getSessionConfigSeed?.(sessionId) ??
        undefined;
      const fact = this.telemetryNormalizer.normalize(sessionId, event, {
        memoryEnabled: this.host.getSessionMemoryEnabled?.(sessionId),
        modelName: config?.model,
        modelProvider: config?.provider,
      });
      if (fact) {
        this.host.emitConversationTelemetryFact?.(fact);
      }
      const admission = this.telemetryNormalizer.normalizeTurnAdmission(sessionId, event);
      if (admission) this.host.emitTurnAdmissionTelemetry?.(admission);
      const metrics = this.telemetryNormalizer.normalizeModelRequestMetrics(sessionId, event, {
        memoryEnabled: this.host.getSessionMemoryEnabled?.(sessionId),
      });
      if (metrics) this.host.emitModelRequestMetrics?.(metrics);
    } catch (error) {
      // Turn facts must never block the conversation projection back; strict-schema failures only log diagnostics.
      this.host.onError?.("v4.telemetry.normalize", error);
    }
    try {
      // One event may produce both a tool fact and a plugin-recommendation fact; the latter is converted by the desktop Host single point into plugin business telemetry.
      const pluginFact = this.pluginDiscoveryNormalizer.normalize(sessionId, event);
      if (pluginFact) this.host.emitConversationTelemetryFact?.(pluginFact);
    } catch (error) {
      this.host.onError?.("v4.telemetry.pluginDiscovery", error);
    }
    try {
      const observation = this.cuaPermissionNormalizer.normalize(sessionId, event);
      if (observation) this.host.emitCuaPermissionObservation?.(observation);
    } catch (error) {
      // A permission observation is only a live UI hint; schema or projection exceptions must not block the conversation main chain.
      this.host.onError?.("v4.cuaPermissionObservation.normalize", error);
    }
  }

  /** Waits for the specified raw event to truly finish reorder drain + publisher projection apply. */
  waitForProjectionEventCommit(
    sessionId: string,
    eventId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    if (this.disposed) {
      return Promise.reject(
        new ProjectionEventCommitWaitError(
          "fault.projectionEventCommit.gatewayDisposed",
          "conversation gateway is disposed",
        ),
      );
    }
    const state = this.getOrCreateRawSequenceState(sessionId);
    if (state.appliedEventIds.has(eventId)) return Promise.resolve();
    const failed = state.failedEventById.get(eventId);
    if (failed) return Promise.reject(failed);
    if (options.signal?.aborted) {
      return Promise.reject(
        new ProjectionEventCommitWaitError(
          "fault.projectionEventCommit.aborted",
          `projection event commit wait aborted: ${eventId}`,
          { cause: options.signal.reason },
        ),
      );
    }
    return new Promise<void>((resolve, reject) => {
      const byEvent = this.projectionEventCommitWaiters.get(sessionId) ?? new Map();
      this.projectionEventCommitWaiters.set(sessionId, byEvent);
      const waiters = byEvent.get(eventId) ?? new Set();
      byEvent.set(eventId, waiters);
      let settled = false;
      const cleanup = () => {
        clearTimeout(timeout);
        options.signal?.removeEventListener("abort", onAbort);
        waiters.delete(waiter);
        if (waiters.size === 0) byEvent.delete(eventId);
        if (byEvent.size === 0) this.projectionEventCommitWaiters.delete(sessionId);
      };
      const waiter: ProjectionEventCommitWaiter = {
        resolve: () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        },
        reject: (error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        },
      };
      const onAbort = () => {
        // Rejecting only the current waiter would let the TurnStarted in the raw gap survive;
        // after the command is cancelled and the gap backfilled, late events would still enter the canonical projection.
        // An event failure must be fixed into the sequence state; later drains only advance the cursor, no more apply.
        this.rejectProjectionEventCommit(
          sessionId,
          eventId,
          new ProjectionEventCommitWaitError(
            "fault.projectionEventCommit.aborted",
            `projection event commit wait aborted: ${eventId}`,
            { cause: options.signal?.reason },
          ),
        );
      };
      const timeout = setTimeout(() => {
        this.rejectProjectionEventCommit(
          sessionId,
          eventId,
          new ProjectionEventCommitWaitError(
            "fault.projectionEventCommit.timeout",
            `projection event commit wait timed out: ${eventId}`,
          ),
        );
      }, PROJECTION_EVENT_COMMIT_TIMEOUT_MS);
      timeout.unref?.();
      waiters.add(waiter);
      options.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Authorization is already committed to the task transaction; a failed retry must replay the authoritative log, never re-escalating or dropping the committed fact. */
  async waitForPermissionGrantCommit(sessionId: string, eventId: string): Promise<void> {
    const state = this.getOrCreateRawSequenceState(sessionId);
    if (state.failedEventById.has(eventId)) {
      const event = state.recentRawEventsById.get(eventId);
      if (
        event?.type !== SessionEventType.SessionModeChanged ||
        !(event.payload as { permissionGrant?: unknown }).permissionGrant
      ) {
        throw new Error("Permission grant event unavailable for recovery");
      }
      await this.hydrationInFlight.get(sessionId);
      this.hydratedSessions.delete(sessionId);
      await this.hydratePublisher(sessionId, undefined, true);
    }
    await this.waitForProjectionEventCommit(sessionId, eventId);
  }

  private ingestNormalizedEvent(sessionId: string, event: SessionEvent): void {
    const publisher = this.ensurePublisher(sessionId);
    const promotedQueueRemoval =
      event.type === SessionEventType.TurnSteerDiscarded &&
      (event.payload as { reason?: string }).reason === "promoted";
    const removedQueueItems =
      event.type === SessionEventType.TurnSteerDrained ||
      event.type === SessionEventType.TurnSteerDiscarded
        ? ((event.payload as { pendingInputIds?: string[] }).pendingInputIds ?? []).flatMap(
            (queueItemId) => {
              const item = publisher
                .getSnapshot()
                .queue.items.find((candidate) => candidate.queueItemId === queueItemId);
              return item ? [item] : [];
            },
          )
        : [];
    try {
      publisher.ingest(event);
    } catch (error) {
      const commitError =
        error instanceof ProjectionEventCommitWaitError
          ? error
          : new ProjectionEventCommitWaitError(
              "fault.projectionEventCommit.applyFailed",
              `projection failed to apply event ${String(event.id)}`,
              { cause: error },
            );
      this.rejectProjectionEventCommit(sessionId, String(event.id), commitError);
      if (!(error instanceof ProjectionPayloadTooLargeError)) throw error;
      this.host.onError?.("v4.projection.payloadTooLarge", error);
      if (!this.projectionFaultedSessions.has(sessionId)) {
        this.projectionFaultedSessions.add(sessionId);
        void Promise.resolve(
          this.host.terminateTurnForProjectionFault?.(sessionId, error.reasonCode),
        ).catch((terminateError) => {
          this.host.onError?.("v4.projection.terminate", terminateError);
        });
      }
      return;
    }
    this.resolveProjectionEventCommit(sessionId, String(event.id));
    // Reason: a background session without a card/subscription cannot create a guest. Delivered only after the live projection commits,
    // taking the input and UI description from the same authoritative tool row; history hydration writes the publisher directly, not through this entry.
    if (event.type === SessionEventType.ToolCallResult && this.host.emitPluginUiToolResult) {
      const toolCallId = (event.payload as { toolCallId: string }).toolCallId;
      const row = publisher
        .getSnapshot()
        .rows.window.find((row) => row.kind === "toolCall" && row.toolCallId === toolCallId);
      if (
        row?.kind === "toolCall" &&
        row.status === "success" &&
        row.display?.kind === "mcp_tool"
      ) {
        const result = pluginUiToolResultNotificationSchema.safeParse({
          sessionId,
          toolCallId,
          serverName: row.display.serverName,
          ui: row.display.ui,
          ...(row.input && typeof row.input === "object" && !Array.isArray(row.input)
            ? { input: row.input }
            : {}),
        });
        if (result.success) this.host.emitPluginUiToolResult(result.data);
      }
    }
    if (
      !this.hydrationBuffers.has(sessionId) &&
      (event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError)
    ) {
      try {
        this.host.onHighspeedTurnTerminal?.(sessionId, event, publisher.getSnapshot());
      } catch (error) {
        this.host.onError?.("v4.projection.highspeedMetrics", error);
      }
    }
    if (
      event.type === SessionEventType.TargetChanged &&
      (event.payload as TargetChangedPayload).target?.status === "complete"
    ) {
      try {
        this.host.onTargetCompleted?.(sessionId, event);
      } catch (error) {
        this.host.onError?.("v4.projection.targetCompleted", error);
      }
    }
    if (event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError) {
      this.projectionFaultedSessions.delete(sessionId);
    }
    if (event.type === SessionEventType.TurnSteerQueued) {
      const queueItemId = (event.payload as { pendingInputId?: string }).pendingInputId;
      const item = queueItemId
        ? publisher
            .getSnapshot()
            .queue.items.find((candidate) => candidate.queueItemId === queueItemId)
        : undefined;
      if (item) this.inbox.pinLiveInput(sessionId, item);
    }
    if (!promotedQueueRemoval) {
      if (removedQueueItems.length > 0) {
        // delete/clear already wrote the durable session_input as cancelled first, but this session
        // persistent command index may have cached the old empty result. It must be invalidated before unpinning live,
        // or after LRU eviction a same-commandId query could still return unknown and execute again.
        this.host.invalidatePersistentCommandFacts?.(sessionId);
      }
      for (const item of removedQueueItems) {
        this.inbox.releaseLiveInput({
          sessionId,
          commandId: item.sourceCommandId,
        });
      }
    }
    if (event.type === SessionEventType.SessionInputPromoted) {
      const sourceCommandId = (event.payload as { sourceCommandId?: string }).sourceCommandId;
      if (sourceCommandId) {
        // The persistent index may have been queried before this user message; invalidate before unpinning,
        // so a later LRU-eviction re-source re-reads the just-committed transcript instead of hitting the old empty seed.
        this.host.invalidatePersistentCommandFacts?.(sessionId);
        this.inbox.releaseLiveInput({ sessionId, commandId: sourceCommandId });
      }
    }
    // assistant conservation: the projection rejected a body stream (the typical shape of a publisher built mid-subscription, missing
    // TurnStarted) -> undo the hydrated mark, and the next subscription forces re-hydration from persisted facts to backfill
    // the missing segment - silently dropping would leave content missing until a manual refresh.
    if (publisher.getDroppedContentStreamEventCount() > 0 && this.hydratedSessions.has(sessionId)) {
      this.hydratedSessions.delete(sessionId);
      this.host.onError?.(
        "v4.assistantConservation",
        new Error(
          `projection dropped content stream events for session ${sessionId}; scheduling re-hydration`,
        ),
      );
    }
    for (const [routeKey, state] of this.flushStates) {
      if (state.sessionId !== sessionId) continue;
      this.scheduleFlush(routeKey, state, publisher);
    }
    // sessions-index fan-out (defensive: no exception may interrupt the conversation main path).
    this.fanOutToIndex(sessionId, event);
  }

  /**
   * A subagent child uses the parent record external sink but keeps its independent session topic. Explicitly register this class of
   * detached live session, avoiding misjudging any incidentally existing cold publisher as a running child.
   */
  ingestDetachedLiveSession(
    sessionId: string,
    event: SessionEvent,
    parentSessionId?: string,
  ): void {
    if (!this.detachedLiveSessions.has(sessionId)) {
      this.host.onDebug?.(`register detached live child publisher session=${sessionId}`);
    }
    this.detachedLiveSessions.add(sessionId);
    if (parentSessionId && parentSessionId !== sessionId) {
      this.detachedChildParent.set(sessionId, parentSessionId);
      let children = this.detachedChildrenByParent.get(parentSessionId);
      if (!children) {
        children = new Set();
        this.detachedChildrenByParent.set(parentSessionId, children);
      }
      children.add(sessionId);
    }
    // A child is a one-shot session with no record and no successor turn; its publisher once resided until process exit.
    // Record the end time for pruneDetachedChildPublishers to release after grace; revoked if the child opens a turn again.
    if (event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError) {
      this.detachedTerminalAt.set(sessionId, Date.now());
    } else if (event.type === SessionEventType.TurnStarted) {
      this.detachedTerminalAt.delete(sessionId);
    }
    this.ingest(sessionId, event);
  }

  /**
   * The low-frequency tick fallback: releases a detached child publisher that is ended, subscriber-less and recordless.
   * A subscription after release takes the existing cold resume (the child is persisted as subagent_child in the session store). Returns the released count.
   */
  pruneDetachedChildPublishers(
    nowMs: number = Date.now(),
    graceMs: number = DETACHED_CHILD_PUBLISHER_GRACE_MS,
  ): number {
    let released = 0;
    for (const [childId, terminalAt] of [...this.detachedTerminalAt]) {
      if (nowMs - terminalAt < graceMs) continue;
      if (this.host.sessionExists(childId)) continue;
      if (this.publishers.get(childId)?.hasSubscribers()) continue;
      this.releaseDetachedChild(childId);
      released += 1;
    }
    return released;
  }

  private releaseDetachedChild(childId: string): void {
    this.host.onDebug?.(`release detached live child publisher session=${childId}`);
    this.cleanupSessionRuntime(childId, { clearCommandInbox: false, notifyIndexRemoved: false });
  }

  /**
   * Advances the latest digest of a session into its workspace sessions-index publisher, flushing to list subscribers.
   * The projection must keep advancing even without list subscribers, so the next snapshot reads the authoritative current state;
   * high-frequency streaming deltas (ModelStreaming) trigger no list recompute, avoiding jitter (the preview updates at turn close / other events).
   * Old hosts without getSessionWorkspaceId -> whole no-op.
   */
  private fanOutToIndex(sessionId: string, event: SessionEvent): void {
    if (event.type === SessionEventType.ModelStreaming) return;
    // Workflow progress is also a high-frequency stream (4000 entries in 8s measured), but the list must keep moving, so instead of dropping it uses
    // leading + trailing window throttling: in-window merges into one frame at window end, and the end state still arrives within one window.
    if (event.type === SessionEventType.DynamicWorkflowRunProgress) {
      this.indexFanoutThrottle.request(sessionId);
      return;
    }
    this.publishCurrentSummaryToIndex(sessionId);
  }

  /**
   * Publishes the current full projection to sessions-index.
   *
   * The resume of a fork child first builds a transient draft publisher from a few live events,
   * and the later synthesized hydration backfills the inherited history. If fan-out only happened on ingest(event),
   * then after hydration completes, with no next runtime event, the child would stay at the draft baseline forever,
   * and the task-index syncer could not observe draft->visible, never creating the sidebar task row.
   */
  private publishCurrentSummaryToIndex(sessionId: string): void {
    // This publish carries exactly the in-window merged current digest: the pending trailing is satisfied here, no duplicate frame.
    this.indexFanoutThrottle.notePublished(sessionId);
    const getWorkspaceId = this.host.getSessionWorkspaceId;
    if (!getWorkspaceId) return;
    try {
      const workspaceId = getWorkspaceId.call(this.host, sessionId);
      if (!workspaceId) return;
      if (this.host.isDraftSession?.(sessionId)) return;
      const indexPublisher = this.indexPublishers.get(workspaceId);
      if (!indexPublisher) return;
      const conversationPublisher = this.publishers.get(sessionId);
      if (!conversationPublisher) return;
      const changed = indexPublisher.ingestConversation(
        conversationPublisher.getSnapshot(),
        this.resolveIndexMeta(sessionId),
      );
      if (changed) this.flushIndex(workspaceId);
    } catch (error) {
      this.host.onError?.("v4.sessionsIndex.ingest", error);
    }
  }

  /** Session list metadata (the fallback when the host hook is absent: createdAt=0, lastActivityAt=now). */
  private resolveIndexMeta(sessionId: string): {
    createdAt: number;
    lastActivityAt: number;
    lastOutcome?: SessionSummary["lastOutcome"];
    parentSessionId?: string;
  } {
    const meta = this.host.getSessionIndexMeta?.(sessionId);
    return {
      createdAt: meta?.createdAt ?? 0,
      lastActivityAt: meta?.lastActivityAt ?? this.now(),
      ...(meta?.lastOutcome ? { lastOutcome: meta.lastOutcome } : {}),
      ...(meta?.parentSessionId ? { parentSessionId: meta.parentSessionId } : {}),
    };
  }

  /** Pushes the unsent delta frames of a workspace index publisher to all list subscribers. */
  private flushIndex(workspaceId: string, onlyConnectionId?: string): void {
    const publisher = this.indexPublishers.get(workspaceId);
    if (!publisher) return;
    for (const subscriptionId of publisher.subscriptionIds()) {
      const connectionId = publisher.connectionIdForSubscription(subscriptionId);
      if (
        connectionId === null ||
        this.pausedConnections.has(connectionId) ||
        (onlyConnectionId !== undefined && connectionId !== onlyConnectionId)
      ) {
        continue;
      }
      const reservation = publisher.reserveFlush(subscriptionId);
      if (!reservation) continue;
      try {
        this.emitReservation(reservation);
      } catch (error) {
        this.host.onError?.("v4.sessionsIndex.emit", error);
      }
    }
  }

  /**
   * sessions-index subscription: subscribes to the session list of a workspace (parallel to conversation subscribe,
   * the same RPC method dispatched by topic prefix). Cold start: store digest seed + live projection overwrite of loaded sessions.
   */
  async subscribeSessionsIndex(
    rawParams: unknown,
  ): Promise<V4SubscribeDispatchResult<SessionsIndexTopicFrame>> {
    const dispatch = await this.subscribeSessionsIndexReserved(rawParams);
    dispatch.commit();
    return dispatch;
  }

  async reconcileSessions(rawParams: unknown): Promise<SessionsIndexReconcileResult> {
    const params = sessionsIndexReconcileParamsSchema.parse(rawParams);
    if (!this.host.reconcileSessions) throw new Error("sessionsIndex/reconcile is unavailable");
    return sessionsIndexReconcileResultSchema.parse(await this.host.reconcileSessions(params));
  }

  async subscribeSessionsIndexReserved(
    rawParams: unknown,
  ): Promise<V4SubscribeDispatchResult<SessionsIndexTopicFrame>> {
    const params = v4ConversationSubscribeParamsSchema.parse(rawParams);
    const workspaceId = parseSessionsIndexTopic(params.topic);
    if (workspaceId === null) {
      throw new Error(`Not a sessions-index topic: ${params.topic}`);
    }
    const publisher = await this.ensureIndexPublisher(
      workspaceId,
      params.legacyTaskIds,
      params.worktreeSessionIds,
    );
    // ensure may span async store/claim internally; if dispose happens before the await returns, no further subscription may be registered.
    this.indexPublishers.ensureActive();
    const result = publisher.subscribeReserved(params.connectionId, params.base);
    try {
      return this.subscribeDispatch(
        {
          subscriptionId: result.subscriptionId,
          mode: result.mode,
          logEpoch: publisher.logEpoch,
        },
        result.reservation,
        () => this.flushIndex(workspaceId),
      );
    } catch (error) {
      // The initial logical frame may already fail the 16MiB cap at physical encode time;
      // a failure after registering the subscription/in-flight reservation must roll back, or it leaves a ghost owner that can never unsubscribe.
      result.rollback();
      throw error;
    }
  }

  /** Builds/gets the index publisher of a workspace; at build, store digest seed + live projection overwrite. */
  private async ensureIndexPublisher(
    workspaceId: string,
    legacyTaskIds?: readonly string[],
    worktreeSessionIds?: readonly string[],
  ): Promise<SessionsIndexPublisher> {
    const existing = this.indexPublishers.get(workspaceId);
    const shouldRefreshLegacy =
      Boolean(legacyTaskIds?.length) && Boolean(this.host.refreshLegacySessionSummaries);
    const shouldLoadWorktree =
      Boolean(worktreeSessionIds?.length) && Boolean(this.host.getWorktreeSessionSummaries);
    if (existing && !shouldRefreshLegacy && !shouldLoadWorktree) return existing;

    return this.indexPublishers.runExclusive(workspaceId, () =>
      this.ensureIndexPublisherExclusive(workspaceId, legacyTaskIds, worktreeSessionIds),
    );
  }

  /** The same-workspace serial section: retryable claim/re-read and publisher construction must observe the same final snapshot. */
  private async ensureIndexPublisherExclusive(
    workspaceId: string,
    legacyTaskIds?: readonly string[],
    worktreeSessionIds?: readonly string[],
  ): Promise<SessionsIndexPublisher> {
    const refreshed =
      legacyTaskIds && legacyTaskIds.length > 0
        ? ((await this.host.refreshLegacySessionSummaries?.(workspaceId, legacyTaskIds)) ?? null)
        : null;
    // Managed worktree sessions are absent from directory scan results; every id-carrying subscription re-reads once (only filling missing entries).
    const worktreeSummaries =
      worktreeSessionIds && worktreeSessionIds.length > 0
        ? ((await this.host.getWorktreeSessionSummaries?.(workspaceId, worktreeSessionIds)) ?? [])
        : [];
    const existing = this.indexPublishers.get(workspaceId);
    if (existing) {
      // claim must not bind to the first construction: once an empty seed enters the Map it would block retries forever.
      // The re-read only fills missing entries, avoiding cold-storage defaults overwriting an existing live projection.
      const mergedLegacy = refreshed ? existing.mergeMissingStoredSummaries(refreshed) : false;
      const mergedWorktree =
        worktreeSummaries.length > 0 && existing.mergeMissingStoredSummaries(worktreeSummaries);
      if (mergedLegacy || mergedWorktree) this.flushIndex(workspaceId);
      return existing;
    }
    const publisher = new SessionsIndexPublisher(
      workspaceId,
      this.createLogEpoch(`sessions-index/${workspaceId}`),
      this.now,
    );
    // Seed 1: lightweight digests of all sessions in the store (unloaded ones enter the list by it).
    const stored = refreshed ?? (await this.host.getStoredSessionSummaries?.(workspaceId)) ?? [];
    for (const summary of stored) publisher.seed(summary);
    for (const summary of worktreeSummaries) publisher.seed(summary);
    // Seed 2: loaded sessions overwritten by the live projection (more accurate phase/preview/backgroundWork).
    const liveIds = this.host.listWorkspaceSessionIds?.(workspaceId) ?? [...this.publishers.keys()];
    for (const sessionId of liveIds) {
      const conversationPublisher = this.publishers.get(sessionId);
      if (!conversationPublisher) continue;
      // A draft (deferred, first message not yet sent) does not enter the cold-start seed, matching the fanOutToIndex filter.
      if (this.host.isDraftSession?.(sessionId)) continue;
      publisher.ingestConversation(
        conversationPublisher.getSnapshot(),
        this.resolveIndexMeta(sessionId),
      );
    }
    this.indexPublishers.set(workspaceId, publisher);
    return publisher;
  }

  /**
   * workspace-config subscription: subscribes to the config catalog of a workspace (parallel to conversation subscribe,
   * the same RPC method dispatched by topic prefix). Subscribing pulls the current config through the host hook as the seed.
   */
  async subscribeWorkspaceConfig(
    rawParams: unknown,
  ): Promise<V4SubscribeDispatchResult<WorkspaceConfigTopicFrame>> {
    const dispatch = await this.subscribeWorkspaceConfigReserved(rawParams);
    dispatch.commit();
    return dispatch;
  }

  async subscribeWorkspaceConfigReserved(
    rawParams: unknown,
  ): Promise<V4SubscribeDispatchResult<WorkspaceConfigTopicFrame>> {
    const params = v4ConversationSubscribeParamsSchema.parse(rawParams);
    const workspaceId = parseWorkspaceConfigTopic(params.topic);
    if (workspaceId === null) {
      throw new Error(`Not a workspace-config topic: ${params.topic}`);
    }
    const publisher = await this.ensureConfigPublisher(workspaceId);
    const result = publisher.subscribeReserved(params.connectionId, params.base);
    try {
      return this.subscribeDispatch(
        {
          subscriptionId: result.subscriptionId,
          mode: result.mode,
          logEpoch: publisher.logEpoch,
        },
        result.reservation,
        () => this.flushConfig(workspaceId),
      );
    } catch (error) {
      // Same atomic boundary as sessions-index: encode failure = subscribe not admitted.
      result.rollback();
      throw error;
    }
  }

  /**
   * The config-catalog publish entry (the host calls after applying the provider registry / changing workspace defaults,
   * carrying the already-built catalog, without pulling the host again, avoiding the temporary-app cost of a repeated buildWorkspaceState).
   * Conflation happens inside the publisher (no frame when unchanged); with no publisher, synchronously build one with an empty seed
   * to hold the latest state, so later subscribers get the complete snapshot from it.
   */
  publishWorkspaceConfig(workspaceId: string, state: WorkspaceConfigState): void {
    if (this.disposed) return;
    let publisher = this.configPublishers.get(workspaceId);
    if (!publisher) {
      publisher = new WorkspaceConfigPublisher(
        workspaceId,
        this.createLogEpoch(`workspace-config/${workspaceId}`),
        this.now,
      );
      this.configPublishers.set(workspaceId, publisher);
    }
    try {
      if (publisher.publish(state)) this.flushConfig(workspaceId);
    } catch (error) {
      this.host.onError?.("v4.workspaceConfig.publish", error);
    }
  }

  private async pullWorkspaceConfig(workspaceId: string): Promise<WorkspaceConfigState | null> {
    if (!this.host.getWorkspaceConfig) return null;
    return (await this.host.getWorkspaceConfig(workspaceId)) ?? null;
  }

  /** Builds/gets the config publisher of a workspace; at build, pulls the current catalog through the host hook as the seed. */
  private async ensureConfigPublisher(workspaceId: string): Promise<WorkspaceConfigPublisher> {
    const existing = this.configPublishers.get(workspaceId);
    if (existing) return existing;
    const publisher = new WorkspaceConfigPublisher(
      workspaceId,
      this.createLogEpoch(`workspace-config/${workspaceId}`),
      this.now,
    );
    const seed = await this.pullWorkspaceConfig(workspaceId).catch((error) => {
      this.host.onError?.("v4.workspaceConfig.seed", error);
      return null;
    });
    if (seed) publisher.publish(seed);
    // Concurrent subscriptions during the await may already have registered the same workspace publisher -> the first registrant wins.
    const raced = this.configPublishers.get(workspaceId);
    if (raced) return raced;
    this.configPublishers.set(workspaceId, publisher);
    return publisher;
  }

  /** Pushes the unsent delta frames of a workspace config publisher to all subscribers. */
  private flushConfig(workspaceId: string, onlyConnectionId?: string): void {
    const publisher = this.configPublishers.get(workspaceId);
    if (!publisher) return;
    for (const subscriptionId of publisher.subscriptionIds()) {
      const connectionId = publisher.connectionIdForSubscription(subscriptionId);
      if (
        connectionId === null ||
        this.pausedConnections.has(connectionId) ||
        (onlyConnectionId !== undefined && connectionId !== onlyConnectionId)
      ) {
        continue;
      }
      const reservation = publisher.reserveFlush(subscriptionId);
      if (!reservation) continue;
      try {
        this.emitReservation(reservation);
      } catch (error) {
        this.host.onError?.("v4.workspaceConfig.emit", error);
      }
    }
  }

  /** v4/conversation/subscribe: adjudication + the server-internal initial frame; the public response is trimmed by the server to ACK only. */
  async subscribe(rawParams: unknown): Promise<V4SubscribeDispatchResult<ConversationTopicFrame>> {
    const dispatch = await this.subscribeReserved(rawParams);
    dispatch.commit();
    return dispatch;
  }

  async subscribeReserved(
    rawParams: unknown,
  ): Promise<V4SubscribeDispatchResult<ConversationTopicFrame>> {
    const params = v4ConversationSubscribeParamsSchema.parse(rawParams);
    const sessionId = parseConversationTopic(params.topic);
    if (sessionId === null) {
      throw new Error(`Unsupported topic: ${params.topic}`);
    }
    if (this.host.isSessionStopping?.(sessionId))
      throw new Error("fault.sessionLifecycle.stopping");
    const isLiveConversation = this.hasLiveConversation(sessionId);
    this.host.onDebug?.(
      `subscribe conversation session=${sessionId} coldResume=${String(!isLiveConversation)}`,
    );
    // Hydration: on first subscribe, rebuild the projection from authoritative sources.
    // - No publisher (cold) -> build + replay.
    // - A publisher whose event log cannot cover the transcript (fork child: resume ingests built a
    //   cold publisher with only fork events first) -> rebuild from the synthesized transcript.
    // - A publisher with a complete event log (streaming live) -> keep; replay would double-count and break the stream.
    const restoreStartedAt = performance.now();
    const existingReady = this.readyFlights.get(sessionId);
    const historyFirst = params.historyFirst === true && Boolean(this.host.loadPersistedMessages);
    const initialState = this.publishers.get(sessionId)?.getSnapshot().runtimeInitialization;
    if (!historyFirst && initialState?.status === "failed") {
      throw new V4SubscribeSessionUnavailableError(
        sessionId,
        "fault.subscribe.resumeFailed",
        initialState.message,
      );
    }
    const publisher =
      historyFirst &&
      (this.historyOpenings.has(sessionId) ||
        initialState?.status === "failed" ||
        (!isLiveConversation && !existingReady))
        ? await this.ensureHistoryReadyPublisher(
            sessionId,
            params.resumeThoughtLevel,
            params.workspace,
            params.additionalDirectories,
            params.retryInitialization,
          )
        : existingReady
          ? await existingReady
          : !isLiveConversation
            ? await this.ensureColdReadyPublisher(
                sessionId,
                params.resumeThoughtLevel,
                params.workspace,
                params.additionalDirectories,
              )
            : await this.hydratePublisher(sessionId);
    const cliSessionRestoreMs = !isLiveConversation
      ? Math.max(0, Math.round(performance.now() - restoreStartedAt))
      : undefined;
    // The old entry let the UI pick its deliveryProfile and even defaulted to
    // replayable when the desktop call omitted it. Now only the trusted clientMode injected by the host attachment is honored.
    const profileName = params.clientMode === "desktop-continuous" ? "continuous" : "replayable";
    // subscribeReserved has already built the wire projection; if timing only started after it, a large session
    // row filtering/window truncation would fall outside the restore and encode segments. The start must cover build and physical encode.
    const initialFrameEncodeStartedAt = performance.now();
    const result = publisher.subscribeReserved({
      connectionId: params.connectionId,
      base: params.base,
      deliveryProfile: profileName,
      // A trusted injection of the same family as clientMode: capability bits come from the clientHello of that connection; when absent,
      // treat as the old consumer (whole-key patch + old-boundary trimming). resync / rehydrate reuse this bit recorded on the subscription, never re-fetching.
      workflowRunDeltas: params.workflowRunDeltas === true,
      pluginDiscoveryUi: params.pluginDiscoveryUi === true,
    });
    const routeKey = subscriptionRouteKey(
      params.topic,
      result.ack.subscriptionId,
      params.connectionId,
    );
    let dispatch: V4SubscribeDispatchResult<ConversationTopicFrame>;
    try {
      dispatch = this.subscribeDispatch(result.ack, result.reservation, () => {
        const state = this.flushStates.get(routeKey);
        if (state) this.scheduleFlush(routeKey, state, publisher);
        this.historyOpenings.get(sessionId)?.start();
      });
      dispatch.ack = {
        ...dispatch.ack,
        openTiming: {
          version: 1,
          ...(cliSessionRestoreMs !== undefined
            ? historyFirst
              ? { historyReadyMs: cliSessionRestoreMs }
              : { cliSessionRestoreMs }
            : {}),
          initialFrameEncodeMs: Math.max(
            0,
            Math.round(performance.now() - initialFrameEncodeStartedAt),
          ),
          sessionRuntimeState: isLiveConversation ? "warm" : "cold",
          snapshotRowCount: publisher.getSnapshot().rows.window.length,
        },
      };
    } catch (error) {
      // When the re-subscribe initial encode fails, the client still holds the old subId; the replacement must
      // roll back atomically, and the old publisher subscription and flush timer both stay valid.
      result.rollback();
      throw error;
    }
    // The replacement is admitted only after encode succeeds; old scheduling state is cleared at that point, and the failure path does not touch the old owner.
    for (const [staleRouteKey, staleState] of this.flushStates) {
      if (staleState.sessionId !== sessionId) continue;
      if (publisher.hasSubscription(staleState.subscriptionId, staleState.connectionId)) {
        continue;
      }
      if (staleState.timer) clearTimeout(staleState.timer);
      this.flushStates.delete(staleRouteKey);
    }
    this.flushStates.set(routeKey, {
      sessionId,
      topic: params.topic,
      subscriptionId: result.ack.subscriptionId,
      connectionId: params.connectionId,
      deliveryProfile: profileName,
      flushWindowMs: DELIVERY_PROFILES[profileName].flushWindowMs,
      timer: null,
    });
    return dispatch;
  }

  /**
   * v4/conversation/resync: hits an existing subscription by owned topic/connection exactly,
   * keeping subId/profile unchanged, re-adjudicating resume/snapshot from the client base.
   */
  resyncReserved(rawParams: unknown): V4SubscribeDispatchResult<RoutedTopicFrame> {
    const params = v4ConversationResyncParamsSchema.parse(rawParams);
    const request = {
      base: params.base,
      ...(params.forceSnapshot !== undefined ? { forceSnapshot: params.forceSnapshot } : {}),
    };
    const sessionId = parseConversationTopic(params.topic);
    if (sessionId !== null) {
      const publisher = this.publishers.get(sessionId);
      if (!publisher?.hasSubscription(params.subscriptionId, params.connectionId)) {
        throw new Error("fault.subscription.notOwned");
      }
      const routeKey = subscriptionRouteKey(
        params.topic,
        params.subscriptionId,
        params.connectionId,
      );
      const flushState = this.flushStates.get(routeKey);
      if (flushState?.timer) {
        clearTimeout(flushState.timer);
        flushState.timer = null;
      }
      const result = publisher.resyncReserved(params.subscriptionId, request);
      if (!result) throw new Error("fault.subscription.notOwned");
      try {
        return this.subscribeDispatch(result.ack, result.reservation, () => {
          const state = this.flushStates.get(routeKey);
          if (state) this.scheduleFlush(routeKey, state, publisher);
        });
      } catch (error) {
        // When physical encode fails before ACK admission, same-sub recovery
        // must leave no new inFlight nor cancel the old online flush; restore the old state atomically and re-attach the timer.
        result.rollback();
        if (flushState) this.scheduleFlush(routeKey, flushState, publisher);
        throw error;
      }
    }

    const indexWorkspaceId = parseSessionsIndexTopic(params.topic);
    if (indexWorkspaceId !== null) {
      const publisher = this.indexPublishers.get(indexWorkspaceId);
      if (!publisher?.hasSubscription(params.subscriptionId, params.connectionId)) {
        throw new Error("fault.subscription.notOwned");
      }
      const result = publisher.resyncReserved(params.subscriptionId, request);
      if (!result) throw new Error("fault.subscription.notOwned");
      try {
        return this.subscribeDispatch(
          {
            subscriptionId: result.subscriptionId,
            mode: result.mode,
            logEpoch: publisher.logEpoch,
          },
          result.reservation,
          () => this.flushIndex(indexWorkspaceId),
        );
      } catch (error) {
        result.rollback();
        throw error;
      }
    }

    const configWorkspaceId = parseWorkspaceConfigTopic(params.topic);
    if (configWorkspaceId !== null) {
      const publisher = this.configPublishers.get(configWorkspaceId);
      if (!publisher?.hasSubscription(params.subscriptionId, params.connectionId)) {
        throw new Error("fault.subscription.notOwned");
      }
      const result = publisher.resyncReserved(params.subscriptionId, request);
      if (!result) throw new Error("fault.subscription.notOwned");
      try {
        return this.subscribeDispatch(
          {
            subscriptionId: result.subscriptionId,
            mode: result.mode,
            logEpoch: publisher.logEpoch,
          },
          result.reservation,
          () => this.flushConfig(configWorkspaceId),
        );
      } catch (error) {
        result.rollback();
        throw error;
      }
    }
    throw new Error(`Unsupported topic: ${params.topic}`);
  }

  /**
   * v4/conversation/rowsRange: takes a window of
   * history rows upward by the beforeRowId cursor. A read-only query that builds no subscription; the data source is the full projection rows of that session - a cold session (history opened directly
   * after a restart) reuses the same cold-recovery + hydration pipeline as subscribe to build the projection first.
   */
  async rowsRange(rawParams: unknown): Promise<V4ConversationRowsRangeResult> {
    const params = v4ConversationRowsRangeParamsSchema.parse(rawParams);
    const existingReady = this.readyFlights.get(params.sessionId);
    if (
      params.residency === "resident-only" &&
      !existingReady &&
      !this.historyOpenings.has(params.sessionId) &&
      !this.publishers.has(params.sessionId) &&
      !this.hasLiveConversation(params.sessionId)
    ) {
      // Preloads a read-only hot session only: a cold session is not recovered (recovery reads the store, replays, and may renew the runtime); the caller skips it.
      throw new V4SessionNotResidentError(params.sessionId);
    }
    const publisher = this.historyOpenings.has(params.sessionId)
      ? await this.historyOpenings.get(params.sessionId)!.history
      : this.publishers.get(params.sessionId)?.getSnapshot().runtimeInitialization?.status ===
          "failed"
        ? this.publishers.get(params.sessionId)!
        : existingReady
          ? await existingReady
          : !this.hasLiveConversation(params.sessionId)
            ? await this.ensureColdReadyPublisher(params.sessionId, undefined, params.workspace)
            : await this.hydratePublisher(params.sessionId);
    return publisher.getRowsRange(
      {
        ...(params.beforeRowId !== undefined ? { beforeRowId: params.beforeRowId } : {}),
        limit: params.limit,
      },
      // clientMode decides the row-visibility filter level: desktop continuous (default) / replayable for disconnect recovery.
      params.clientMode === "desktop-continuous" ? "continuous" : "replayable",
    );
  }

  /** The final plan catalog of a fully valid projection; a cold session reuses the subscribe hydration. */
  async plans(rawParams: unknown): Promise<V4ConversationPlansResult> {
    const params = v4ConversationPlansParamsSchema.parse(rawParams);
    const existingReady = this.readyFlights.get(params.sessionId);
    const publisher = existingReady
      ? await existingReady
      : !this.hasLiveConversation(params.sessionId)
        ? await this.ensureColdReadyPublisher(params.sessionId, undefined, params.workspace)
        : await this.hydratePublisher(params.sessionId);
    return publisher.getPlans();
  }

  /**
   * Paged reading of a workflow run event log (cursor = journal sequence).
   *
   * Same family as rows/range and plans: read-only, stateless, safe to retry after timeout. Deliberately NOT a v4 command -
   * a command ACK result is that closed "change outcome" discriminated union, and one page of read-only events does not belong to that vocabulary.
   *
   * Both bounds of a page, entry count and bytes, are set here (docs/execution-engine.md "Reading the journal"): the count takes
   * the caller limit, defaulting to the protocol cap; the bytes are always the protocol cap, and the renderer cannot loosen it. `hasMore` is judged by the storage layer
   * - a page may end early on bytes, so "filled the limit" is no longer the criterion.
   */
  async workflowRunEvents(rawParams: unknown): Promise<V4ConversationWorkflowRunEventsResult> {
    const params = v4ConversationWorkflowRunEventsParamsSchema.parse(rawParams);
    if (!this.host.listDynamicWorkflowRunEvents) {
      throw new V4CapabilityUnsupportedError("listDynamicWorkflowRunEvents", params.sessionId);
    }
    await this.ensureHostRecordForJournalRead(params.sessionId, params.workspace);
    const page = await this.host.listDynamicWorkflowRunEvents(params.sessionId, {
      runId: params.runId,
      ...(params.afterSequence === undefined ? {} : { afterSequence: params.afterSequence }),
      limit: params.limit ?? WORKFLOW_RUN_EVENTS_PAGE_LIMITS.maxEvents,
      maxBytes: WORKFLOW_RUN_EVENTS_PAGE_LIMITS.maxBytes,
    });
    return v4ConversationWorkflowRunEventsResultSchema.parse(page);
  }

  /**
   * The enumeration query of dwf runs. Same family as
   * workflowRunEvents: read-only, stateless, safe to retry after timeout. The limit default and clamp live on the CLI side
   * (run service); here it is only passed through; `resumable` is computed by the CLI with the same predicate as the resume gate.
   */
  async workflowRuns(rawParams: unknown): Promise<V4ConversationWorkflowRunsResult> {
    const params = v4ConversationWorkflowRunsParamsSchema.parse(rawParams);
    if (!this.host.listDynamicWorkflowRuns) {
      throw new V4CapabilityUnsupportedError("listDynamicWorkflowRuns", params.sessionId);
    }
    await this.ensureHostRecordForJournalRead(params.sessionId, params.workspace);
    const runs = await this.host.listDynamicWorkflowRuns(params.sessionId, {
      ...(params.limit === undefined ? {} : { limit: params.limit }),
    });
    return v4ConversationWorkflowRunsResultSchema.parse({ runs });
  }

  /**
   * The **user-facing artifact** list of a workflow run.
   * Same family as workflowRunEvents: read-only, stateless, safe to retry after timeout.
   *
   * Note on terminology: the artifact here is output a script publishes to the user via `artifact.*`, not the run top-level
   * return value (the engine-internal same-name term for the latter).
   *
   * An unknown runId returns an empty list instead of an error: a run that has been culled / never existed has no artifacts, and that is a
   * fact, not a failure - the same stance as the event log on an out-of-range cursor.
   */
  async workflowRunArtifacts(
    rawParams: unknown,
  ): Promise<V4ConversationWorkflowRunArtifactsResult> {
    const params = v4ConversationWorkflowRunArtifactsParamsSchema.parse(rawParams);
    if (!this.host.listDynamicWorkflowRunArtifacts) {
      throw new V4CapabilityUnsupportedError("listDynamicWorkflowRunArtifacts", params.sessionId);
    }
    await this.ensureHostRecordForJournalRead(params.sessionId, params.workspace);
    const artifacts = await this.host.listDynamicWorkflowRunArtifacts(params.sessionId, {
      runId: params.runId,
    });
    return v4ConversationWorkflowRunArtifactsResultSchema.parse({ artifacts: artifacts ?? [] });
  }

  /**
   * The data side of a preset dashboard: paged feeding of a `report` entry for some artifact.
   *
   * The **default and clamp** of the entry count, and the byte upper bound, are all set here (the storage layer honors them exactly, never inventing a page size nor clamping again). `fields` passes through verbatim: the dashboard only wants the fields its spec names, fetched by SQLite; `hasMore` is judged by the storage layer - a page may end early on bytes, so the criterion must never be
   * "this page happened to be full", nor does the gateway fetch one extra row anymore.
   */
  async workflowRunArtifactData(
    rawParams: unknown,
  ): Promise<V4ConversationWorkflowRunArtifactDataResult> {
    const params = v4ConversationWorkflowRunArtifactDataParamsSchema.parse(rawParams);
    if (!this.host.listDynamicWorkflowRunArtifactItems) {
      throw new V4CapabilityUnsupportedError(
        "listDynamicWorkflowRunArtifactItems",
        params.sessionId,
      );
    }
    await this.ensureHostRecordForJournalRead(params.sessionId, params.workspace);
    const limit = Math.max(
      1,
      Math.min(
        params.limit ?? WORKFLOW_ARTIFACT_LIMITS.defaultItemsPerPage,
        WORKFLOW_ARTIFACT_LIMITS.maxItemsPerPage,
      ),
    );
    const page = await this.host.listDynamicWorkflowRunArtifactItems(params.sessionId, {
      runId: params.runId,
      artifactId: params.artifactId,
      ...(params.afterSequence === undefined ? {} : { afterSequence: params.afterSequence }),
      limit,
      maxBytes: WORKFLOW_ARTIFACT_LIMITS.maxPageBytes,
      ...(params.fields === undefined ? {} : { fields: params.fields }),
    });
    return v4ConversationWorkflowRunArtifactDataResultSchema.parse(page);
  }

  /**
   * The bytes of a content artifact, **verbatim per attachmentRead**: one chunk at a time, <= 512 KiB (the schema already pins the
   * limit upper bound); `nextOffset` being null means end of file.
   *
   * **Authorization is entirely on the host side** (the port implementation): the run must belong to the `sessionId` session and the journal must have
   * a completed row of `(artifactId, version)`, and only then is the **on-row** uri taken to the store to read. The gateway only does
   * argument validation and chunking - it has no journal, and it should not have a second authorization criterion (two places judging once each, the same id
   * would sooner or later get different interpretations on the two layers). A host `undefined` = no such version / not your run /
   * a dashboard (no bytes); to the caller all three are the same business fact, normalized here into a structured not found.
   *
   * An out-of-range `offset` is not an error: return an empty chunk + `nextOffset: null`, the same shape as end of file.
   */
  async workflowRunArtifactRead(
    rawParams: unknown,
  ): Promise<V4ConversationWorkflowRunArtifactReadResult> {
    const params = v4ConversationWorkflowRunArtifactReadParamsSchema.parse(rawParams);
    if (!this.host.readDynamicWorkflowRunArtifact) {
      throw new V4CapabilityUnsupportedError("readDynamicWorkflowRunArtifact", params.sessionId);
    }
    await this.ensureHostRecordForJournalRead(params.sessionId, params.workspace);
    const artifact = await this.readWorkflowArtifactPayload(params);
    const totalBytes = artifact.bytes.byteLength;
    const start = Math.min(params.offset, totalBytes);
    const end = Math.min(start + params.limit, totalBytes);
    const chunk = artifact.bytes.subarray(start, end);
    return v4ConversationWorkflowRunArtifactReadResultSchema.parse({
      dataBase64: Buffer.from(chunk).toString("base64"),
      mediaType: artifact.mediaType,
      totalBytes,
      nextOffset: end < totalBytes ? end : null,
    });
  }

  /**
   * The listing of a workspace transcript: the
   * `files.*` / `git.*` / `world.run` rows of a run, without bodies.
   *
   * A host `undefined` (unknown run / not your run) gets an empty list instead of an error: the same stance as the artifact list,
   * and also an authorization-chain requirement of "not telling the unauthorized which half they guessed right". A list over maxNodes is truncated and marked `truncated` -
   * a run that called `world.run` three thousand times in a loop should not blow up the side panel.
   */
  async workflowRunWorkspace(
    rawParams: unknown,
  ): Promise<V4ConversationWorkflowRunWorkspaceResult> {
    const params = v4ConversationWorkflowRunWorkspaceParamsSchema.parse(rawParams);
    if (!this.host.listDynamicWorkflowRunWorkspaceNodes) {
      throw new V4CapabilityUnsupportedError(
        "listDynamicWorkflowRunWorkspaceNodes",
        params.sessionId,
      );
    }
    await this.ensureHostRecordForJournalRead(params.sessionId, params.workspace);
    const nodes =
      (await this.host.listDynamicWorkflowRunWorkspaceNodes(params.sessionId, {
        runId: params.runId,
      })) ?? [];
    const truncated = nodes.length > WORKFLOW_WORKSPACE_LIMITS.maxNodes;
    return v4ConversationWorkflowRunWorkspaceResultSchema.parse({
      nodes: truncated ? nodes.slice(0, WORKFLOW_WORKSPACE_LIMITS.maxNodes) : nodes,
      ...(truncated ? { truncated: true } : {}),
    });
  }

  /**
   * The body of one workspace node, shape-preservingly bounded by `maxBytes` (default and cap are both resultMaxBytes, clamped here).
   * Authorization is entirely on the host side; a host `undefined` = no such node / not your run / not a world row, normalized into
   * a structured not found.
   */
  async workflowRunNodeResult(
    rawParams: unknown,
  ): Promise<V4ConversationWorkflowRunNodeResultResult> {
    const params = v4ConversationWorkflowRunNodeResultParamsSchema.parse(rawParams);
    if (!this.host.readDynamicWorkflowRunNodeResult) {
      throw new V4CapabilityUnsupportedError("readDynamicWorkflowRunNodeResult", params.sessionId);
    }
    await this.ensureHostRecordForJournalRead(params.sessionId, params.workspace);
    const maxBytes = Math.max(
      1,
      Math.min(
        params.maxBytes ?? WORKFLOW_WORKSPACE_LIMITS.resultMaxBytes,
        WORKFLOW_WORKSPACE_LIMITS.resultMaxBytes,
      ),
    );
    const result = await this.host.readDynamicWorkflowRunNodeResult(params.sessionId, {
      runId: params.runId,
      siteId: params.siteId,
      ordinal: params.ordinal,
      maxBytes,
    });
    if (result === undefined) {
      throw new Error(
        `fault.workflowRunNodeResult.notFound: ${params.runId}/${params.siteId}@${params.ordinal}`,
      );
    }
    return v4ConversationWorkflowRunNodeResultResultSchema.parse(result);
  }

  /**
   * The **whole** bytes of one artifact version, with caching.
   *
   * The port `readArtifact` returns whole bytes, while
   * `workflowRunArtifactRead` is a **chunked** query - without caching, a 20 MiB PDF fetched in 40 chunks of 512 KiB
   * would read the whole file from the store 40 times (800 MiB of I/O), and each chunk would re-walk the
   * journal authorization chain. `attachmentRead` has had this table for a long time; reuse it here (see {@link BinaryReadCacheEntry}
   * for the argument why the two families share one table).
   *
   * What is cached is the **promise, not the result**, written into the table before it is even started: concurrent fetches of multiple chunks therefore share
   * the same read, instead of each starting one and each writing the cache once.
   *
   * Authorization is not bypassed because of the cache: the key carries `sessionId`, and `sessionId` is exactly what that port authorization chain
   * (the run parentSessionId must equal it) compares against - a different session is a different key and necessarily re-walks
   * the port once. On session destroy the entries are cleared wholesale by `sessionId`, the same rule as attachments.
   *
   * A host `undefined` (not your run / no such version / a dashboard) **throws** here instead of being cached:
   * the existing catch branch deletes the entry, so a race of "the publish just landed in the store and the read was one step early" is not pinned by
   * a negative cache for 30 seconds.
   */
  private readWorkflowArtifactPayload(params: {
    sessionId: string;
    runId: string;
    artifactId: string;
    version: number;
  }): Promise<{ bytes: Uint8Array; mediaType: string }> {
    const now = this.now();
    this.pruneBinaryReadCache(now);
    // The first tag `dwfart`: shares the same table with attachment previews, isolated by the first tag (see BinaryReadCacheEntry).
    const key = `dwfart\u0000${params.sessionId}\u0000${params.runId}\u0000${params.artifactId}\u0000${params.version}`;
    const cached = this.binaryReadCache.get(key);
    if (cached) {
      cached.accessedAt = now;
      return cached.payload;
    }

    const payload = this.host.readDynamicWorkflowRunArtifact!(params.sessionId, {
      runId: params.runId,
      artifactId: params.artifactId,
      version: params.version,
    })
      .then((artifact) => {
        if (artifact === undefined) {
          throw new Error(
            `fault.workflowRunArtifactRead.notFound: ${params.runId}/${params.artifactId}@${params.version}`,
          );
        }
        const current = this.binaryReadCache.get(key);
        if (current) {
          current.bytes = artifact.bytes.byteLength;
          this.binaryReadCacheBytes += artifact.bytes.byteLength;
          this.pruneBinaryReadCache(this.now());
        }
        // contentType is normalized into the mediaType vocabulary of the table; the value is still the one recorded on the journal row
        // (the exact-match contract the UI uses to dispatch renderers), not the one the store re-infers from the filename.
        return { bytes: artifact.bytes, mediaType: artifact.contentType };
      })
      .catch((error: unknown) => {
        this.deleteBinaryReadCacheEntry(key);
        throw error;
      });
    this.binaryReadCache.set(key, {
      sessionId: params.sessionId,
      accessedAt: now,
      bytes: null,
      payload,
    });
    return payload;
  }

  /**
   * The host record precondition for the two dwf journal read faces.
   *
   * Both queries read the journal through app capabilities, while the host finds the record by sessionId - a history
   * session record is only activated by the **subscribe** path. In the renderer, the effect that fires the query is declared before the lease/subscribe
   * effect, and the CLI dispatches requests strictly serially (`zcode-protocol/transport.ts`, only session/stop
   * jumps the queue), so "open a history session after a restart" necessarily gets processed before subscribe and necessarily gets sessionNotFound:
   * the tool-card join fallback vanishes wholesale, the card falls back to compiled state, and an interrupted run has no entry at all.
   *
   * Pull only the record, NOT building a READY publisher: the journal is unrelated to the conversation log, and reading one run page
   * needs no projection (the same judgment as these two queries deliberately carrying no atSeq/atLogEpoch). The idiom is verbatim the same as attachmentBegin;
   * the host lifecycle owner single-flights per session, sharing one activation with concurrent subscriptions.
   *
   * The liveness judgment must use the same
   * `hasLiveConversation` as subscribe, not just `sessionExists`. A dwf actor transcript is a detached live
   * session - the real runtime lives in the run service and the host deliberately has no record; the nested SessionPane discovery
   * query arrives here carrying the actor id, and the old judgment would materialize a second (ghost) one for a **running**
   * runtime: it appends SessionResumed to the same event log, discards pending steer, replays resume hooks;
   * the double write scrambles the sequence ledger, and the transcript freezes from then on (the symptom is the live view stuck at "worked xx seconds").
   */
  private async ensureHostRecordForJournalRead(
    sessionId: string,
    workspace?: SparkWorkspaceRef,
  ): Promise<void> {
    const ready = this.readyFlights.get(sessionId);
    if (ready) await ready;
    if (this.publishers.get(sessionId)?.getSnapshot().runtimeInitialization?.status === "failed")
      throw new Error("fault.subscribe.resumeFailed");
    if (this.hasLiveConversation(sessionId)) return;
    await this.coldResume.ensureResumed(sessionId, undefined, workspace);
  }

  async fileChanges(rawParams: unknown): Promise<V4ConversationFileChangesResult> {
    const params = v4ConversationFileChangesParamsSchema.parse(rawParams);
    if (!this.host.getConversationFileChanges) {
      throw new Error("fault.fileChanges.unsupported");
    }
    const existingReady = this.readyFlights.get(params.sessionId);
    const publisher = existingReady
      ? await existingReady
      : !this.hasLiveConversation(params.sessionId)
        ? await this.ensureColdReadyPublisher(params.sessionId, undefined, params.workspace)
        : await this.hydratePublisher(params.sessionId);
    const resolution = this.resolveQueryRowTarget(publisher, params, "fileChanges");
    const messageIds = resolution.messageIds ?? [];
    const targetTurnId = toRuntimeTurnId(resolution.row.turnId);
    return this.host.getConversationFileChanges(
      params.sessionId,
      params.target.rowId,
      messageIds,
      targetTurnId,
    );
  }

  async backgroundBashOutput(rawParams: unknown): Promise<BackgroundBashOutputResult> {
    const { sessionId, workId } = v4BackgroundBashOutputParamsSchema.parse(rawParams);
    // An observation query must not hydrate/recover a cold session; the task is authorized by the existing runtime.
    if (!this.host.readBackgroundBashOutput) return { kind: "unsupported", workId };
    return backgroundBashOutputResultSchema.parse(
      await this.host.readBackgroundBashOutput(sessionId, workId),
    );
  }

  async fileRewindPreview(rawParams: unknown): Promise<V4ConversationFileRewindPreviewResult> {
    const params = v4ConversationFileRewindPreviewParamsSchema.parse(rawParams);
    if (!this.host.previewConversationFileRewind) {
      throw new Error("fault.fileRewindPreview.unsupported");
    }
    const existingReady = this.readyFlights.get(params.sessionId);
    const publisher = existingReady
      ? await existingReady
      : !this.host.sessionExists(params.sessionId)
        ? await this.ensureColdReadyPublisher(params.sessionId, undefined, params.workspace)
        : await this.hydratePublisher(params.sessionId);
    const resolution = this.resolveQueryRowTarget(publisher, params, "fileRewindPreview");
    const messageIds = resolution.messageIds ?? [];
    const targetTurnId = toRuntimeTurnId(resolution.row.turnId);
    return this.host.previewConversationFileRewind(
      params.sessionId,
      params.target.rowId,
      messageIds,
      targetTurnId,
    );
  }

  private resolveQueryRowTarget(
    publisher: ConversationTopicPublisher,
    params: {
      target: ConversationRowTarget;
      baseRevision: number;
      baseLogEpoch: string;
    },
    action: "fileChanges" | "fileRewindPreview",
  ): Extract<ReturnType<ConversationTopicPublisher["resolveRowActionTarget"]>, { ok: true }> {
    const snapshot = publisher.getSnapshot();
    if (params.baseLogEpoch !== snapshot.logEpoch) throw new Error("proto.staleLogEpoch");
    if (params.baseRevision !== snapshot.revision) throw new Error("proto.staleRevision");
    const resolution = publisher.resolveRowActionTarget(params.target, action);
    if (!resolution.ok) throw new Error(resolution.reasonCode);
    return resolution;
  }

  /** begin only admits metadata, never decoding/staging the full payload. */
  async attachmentBegin(rawParams: unknown): Promise<V4AttachmentBeginResult> {
    const params = v4AttachmentBeginParamsSchema.parse(rawParams);
    if (!this.host.putSessionAttachment) {
      throw new Error("fault.attachment.putUnsupported");
    }
    if (!this.host.sessionExists(params.sessionId)) {
      await this.coldResume.ensureResumed(params.sessionId, undefined, params.workspace);
    }
    return this.attachmentUploads.begin(params);
  }

  async attachmentChunk(rawParams: unknown): Promise<V4AttachmentChunkResult> {
    return this.attachmentUploads.chunk(v4AttachmentChunkParamsSchema.parse(rawParams));
  }

  attachmentCommit(rawParams: unknown): Promise<V4AttachmentCommitResult> {
    return this.attachmentUploads.commit(v4AttachmentCommitParamsSchema.parse(rawParams));
  }

  async attachmentAbort(rawParams: unknown): Promise<void> {
    await this.attachmentUploads.abort(v4AttachmentAbortParamsSchema.parse(rawParams));
  }

  async attachmentRead(rawParams: unknown): Promise<V4AttachmentReadResult> {
    const params = v4AttachmentReadParamsSchema.parse(rawParams);
    if (!this.host.readSessionAttachment) {
      throw new Error("fault.attachment.readUnsupported");
    }
    const existingReady = this.readyFlights.get(params.sessionId);
    const publisher = existingReady
      ? await existingReady
      : !this.host.sessionExists(params.sessionId)
        ? await this.ensureColdReadyPublisher(params.sessionId, undefined, params.workspace)
        : await this.hydratePublisher(params.sessionId);
    const resolution = this.resolveReadableMediaAttachment(
      publisher,
      params.sessionId,
      params.ref,
      params.target,
      params.attachmentIndex,
    );
    if (!resolution) {
      // A ref from the renderer must not become a file path directly; ownership must first be proven by the
      // authoritative user row of the current session, avoiding cross-session or arbitrary-path reads.
      throw new Error("fault.attachment.previewRefNotAuthorized");
    }

    const payload = await this.readAttachmentPayload(
      params.sessionId,
      params.ref,
      resolution.attachment.mime,
      resolution.messageId,
      resolution.attachmentIndex,
    );
    if (params.offset > payload.bytes.byteLength) {
      throw new Error("fault.attachment.previewRangeInvalid");
    }
    const end = Math.min(payload.bytes.byteLength, params.offset + params.limit);
    const chunk = payload.bytes.subarray(params.offset, end);
    return {
      dataBase64: Buffer.from(chunk).toString("base64"),
      mediaType: payload.mediaType,
      totalBytes: payload.bytes.byteLength,
      nextOffset: end < payload.bytes.byteLength ? end : null,
    };
  }

  async conversationAttachmentRead(
    rawParams: unknown,
  ): Promise<V4ConversationAttachmentReadResult> {
    const params = v4ConversationAttachmentReadParamsSchema.parse(rawParams);
    if (!this.host.readSessionAttachment) {
      throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.readUnsupported);
    }
    const existingReady = this.readyFlights.get(params.sessionId);
    const publisher = existingReady
      ? await existingReady
      : !this.host.sessionExists(params.sessionId)
        ? await this.ensureColdReadyPublisher(params.sessionId, undefined, params.workspace)
        : await this.hydratePublisher(params.sessionId);
    const row = publisher
      .getSnapshot()
      .rows.window.find(
        (candidate) =>
          candidate.rowId === params.target.rowId && candidate.entityId === params.target.entityId,
      );
    if (row?.kind !== "userInput") {
      throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.shareReadNotAuthorized);
    }
    const attachment = row.attachments?.[params.attachmentIndex];
    if (!attachment || (attachment.ref !== params.ref && attachment.previewRef !== params.ref)) {
      throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.shareReadNotAuthorized);
    }
    const messageId = publisher.getMessageIdForRow(row.rowId) ?? undefined;
    let payload: { bytes: Uint8Array; mediaType: string };
    try {
      payload = await this.readAttachmentPayload(
        params.sessionId,
        params.ref,
        attachment.mime,
        messageId,
        params.attachmentIndex,
        true,
      );
    } catch (error) {
      throw toShareStatFault(error);
    }
    if (params.offset > payload.bytes.byteLength) {
      throw new Error("fault.attachment.previewRangeInvalid");
    }
    const end = Math.min(payload.bytes.byteLength, params.offset + params.limit);
    const chunk = payload.bytes.subarray(params.offset, end);
    return v4ConversationAttachmentReadResultSchema.parse({
      dataBase64: Buffer.from(chunk).toString("base64"),
      mediaType: payload.mediaType,
      totalBytes: payload.bytes.byteLength,
      nextOffset: end < payload.bytes.byteLength ? end : null,
    });
  }

  async conversationAttachmentStat(
    rawParams: unknown,
  ): Promise<V4ConversationAttachmentStatResult> {
    const params = v4ConversationAttachmentStatParamsSchema.parse(rawParams);
    if (!this.host.statSessionAttachment) {
      throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.statUnsupported);
    }
    const existingReady = this.readyFlights.get(params.sessionId);
    const publisher = existingReady
      ? await existingReady
      : !this.host.sessionExists(params.sessionId)
        ? await this.ensureColdReadyPublisher(params.sessionId, undefined, params.workspace)
        : await this.hydratePublisher(params.sessionId);
    const row = publisher
      .getSnapshot()
      .rows.window.find(
        (candidate) =>
          candidate.rowId === params.target.rowId && candidate.entityId === params.target.entityId,
      );
    if (row?.kind !== "userInput") {
      throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.shareStatNotAuthorized);
    }
    const attachment = row.attachments?.[params.attachmentIndex];
    if (!attachment || (attachment.ref !== params.ref && attachment.previewRef !== params.ref)) {
      throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.shareStatNotAuthorized);
    }
    const messageId = publisher.getMessageIdForRow(row.rowId) ?? undefined;
    let result: { totalBytes: number; mediaType: string; mtimeMs?: number };
    try {
      result = await this.host.statSessionAttachment(params.sessionId, {
        ref: params.ref,
        mime: attachment.mime,
        ...(messageId ? { messageId } : {}),
        attachmentIndex: params.attachmentIndex,
      });
    } catch (error) {
      // "The attachment is definitely gone" is the only classification the share preflight can definitively judge as skip, and it must be raised with a stable code;
      // otherwise the service can only guess from error text.
      throw toShareStatFault(error);
    }
    // The stat result was once blocked by the 30MiB schema cap, and an oversized attachment threw a ZodError here,
    // so the share preflight downgraded the definite block "known over capacity" to deferred and silently dropped content.
    // After the cap was loosened an explicit exit is still needed: when truly beyond the protocol-expressible range, give a stable code.
    if (result.totalBytes > PROTOCOL_V4_LIMITS.attachmentStatMaxBytes) {
      throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.shareStatTooLarge);
    }
    return v4ConversationAttachmentStatResultSchema.parse(result);
  }

  async attachmentPreviewSource(rawParams: unknown): Promise<V4AttachmentPreviewSourceResult> {
    const params = v4AttachmentPreviewSourceParamsSchema.parse(rawParams);
    const existingReady = this.readyFlights.get(params.sessionId);
    const publisher = existingReady
      ? await existingReady
      : !this.host.sessionExists(params.sessionId)
        ? await this.ensureColdReadyPublisher(params.sessionId, undefined, params.workspace)
        : await this.hydratePublisher(params.sessionId);
    const resolution = this.resolveReadableMediaAttachment(
      publisher,
      params.sessionId,
      params.ref,
      params.target,
      params.attachmentIndex,
    );
    if (!resolution) {
      throw new Error("fault.attachment.previewRefNotAuthorized");
    }
    if (
      params.clientMode !== "desktop-continuous" ||
      !resolution.attachment.mime.startsWith("video/") ||
      !this.host.resolveSessionAttachmentPreviewSource
    ) {
      return { kind: "chunked" };
    }
    const result = await this.host.resolveSessionAttachmentPreviewSource(params.sessionId, {
      ref: params.ref,
      mime: resolution.attachment.mime,
      ...(resolution.messageId ? { messageId: resolution.messageId } : {}),
      ...(resolution.attachmentIndex !== undefined
        ? { attachmentIndex: resolution.attachmentIndex }
        : {}),
    });
    return v4AttachmentPreviewSourceResultSchema.parse(result);
  }

  private resolveReadableMediaAttachment(
    publisher: ConversationTopicPublisher,
    sessionId: string,
    ref: string,
    target?: { rowId: number; entityId: string },
    attachmentIndex?: number,
  ): { attachment: AttachmentRef; messageId?: string; attachmentIndex?: number } | null {
    const isPreviewable = (attachment: AttachmentRef) => {
      const mime = attachment.mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
      // Root cause: the old preview only allowed images, videos and PDFs; a text attachment was rejected even when it belonged to the current row.
      // Text only opens the existing material markers; it must still pass the ownership checks of the authoritative row, the attachment index and the ref.
      return (
        mime.startsWith("image/") ||
        mime.startsWith("video/") ||
        mime === "application/pdf" ||
        (mime === "text/plain" &&
          (attachment.sourceKind === "topic-history" || attachment.sourceKind === "clipboard-text"))
      );
    };
    const matchesRef = (attachment: AttachmentRef) =>
      attachment.ref === ref || attachment.previewRef === ref;
    if (target && attachmentIndex !== undefined) {
      const row = publisher
        .getSnapshot()
        .rows.window.find(
          (candidate) => candidate.rowId === target.rowId && candidate.entityId === target.entityId,
        );
      if (row?.kind !== "userInput") return null;
      const attachment = row.attachments?.[attachmentIndex];
      if (!attachment || !isPreviewable(attachment) || !matchesRef(attachment)) {
        return null;
      }
      // A hot renderer may still hold the original ref, while the hydrated authoritative row already carries
      // previewRef; both belong to the same row/index, and authorization must not misjudge a cross-row read because of projection timing.
      const messageId = publisher.getMessageIdForRow(row.rowId);
      return {
        attachment,
        attachmentIndex,
        ...(messageId ? { messageId } : {}),
      };
    }

    // An old renderer has no row target and cannot locate a durable artifact by message; once
    // previewRef exists it may only authorize that durable ref, never re-allow the mutable original path.
    for (const row of publisher.getSnapshot().rows.window) {
      if (row.kind === "userInput") {
        for (const attachment of row.attachments ?? []) {
          if (!isPreviewable(attachment)) continue;
          if ((attachment.previewRef ?? attachment.ref) === ref) return { attachment };
        }
      }
      if (
        row.kind === "assistantText" &&
        artifactRefBelongsToSession(ref, sessionId) &&
        extractMarkdownArtifactImageRefs(row.text).includes(ref)
      ) {
        // Assistant Markdown may reference a session artifact produced by a tool,
        // but the old authorization only looked at userInput.attachments, so a legitimate image was intercepted by harden
        // after reaching the UI. Authorize the exact ref still against the authoritative projection of the current session, never accepting any
        // artifact/path the renderer self-reports. Markdown is model-controllable text, so the URI authority
        // must also match the current request session exactly; merely "appeared in the current projection" cannot prove it is entitled to
        // read another session's artifact.
        return {
          attachment: {
            ref,
            fileName: "assistant-image",
            mime: "image/*",
            bytes: 0,
          },
        };
      }
    }
    return null;
  }

  /**
   * Reads all bytes of an attachment (with TTL/capacity cache).
   *
   * Note the semantics: the offset/limit of conversationAttachmentRead is **slicing**, not streaming -
   * every first request materializes the whole attachment into memory and then slices it; later chunks hit the same cache.
   * Callers must not plan oversized files around the chunk protocol as "pull segments on demand"; true range reading
   * needs host-side readBinaryFile offset support (not implemented yet).
   */
  private readAttachmentPayload(
    sessionId: string,
    ref: string,
    mime: string,
    messageId?: string,
    attachmentIndex?: number,
    allowGeneric = false,
  ): Promise<{ bytes: Uint8Array; mediaType: string }> {
    const now = this.now();
    this.pruneBinaryReadCache(now);
    // The first tag `att`: this table is shared with dwf artifact bytes (see BinaryReadCacheEntry); the two key spaces
    // can only be isolated by a first tag that can never be equal.
    const key = `att\u0000${sessionId}\u0000${messageId ?? "legacy"}\u0000${attachmentIndex ?? -1}\u0000${ref}`;
    const cached = this.binaryReadCache.get(key);
    if (cached) {
      cached.accessedAt = now;
      return cached.payload;
    }

    // Preview reads once reused the upload 20MiB total cap; video uses the existing global input cap,
    // while image and the upload transaction keep their original bounds.
    const maxBytes = allowGeneric
      ? PROTOCOL_V4_LIMITS.attachmentPreviewMaxBytes
      : mime.startsWith("video/")
        ? PROTOCOL_V4_LIMITS.attachmentPreviewMaxBytes
        : PROTOCOL_V4_LIMITS.attachmentMaxBytes;
    const payload = this.host.readSessionAttachment!(sessionId, {
      ref,
      mime,
      maxBytes,
      ...(messageId ? { messageId } : {}),
      ...(attachmentIndex !== undefined ? { attachmentIndex } : {}),
    })
      .then((result) => {
        const resultMime = result.mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
        if (
          !allowGeneric &&
          !resultMime.startsWith("image/") &&
          !resultMime.startsWith("video/") &&
          resultMime !== "application/pdf" &&
          !(
            resultMime === "text/plain" &&
            mime.split(";", 1)[0]?.trim().toLowerCase() === "text/plain"
          )
        ) {
          throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.previewNotMedia);
        }
        if (result.bytes.byteLength > maxBytes) {
          throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.previewTooLarge);
        }
        const current = this.binaryReadCache.get(key);
        if (current) {
          current.bytes = result.bytes.byteLength;
          this.binaryReadCacheBytes += result.bytes.byteLength;
          this.pruneBinaryReadCache(this.now());
        }
        return result;
      })
      .catch((error) => {
        this.deleteBinaryReadCacheEntry(key);
        throw error;
      });
    this.binaryReadCache.set(key, { sessionId, accessedAt: now, bytes: null, payload });
    return payload;
  }

  private pruneBinaryReadCache(now = this.now()): void {
    for (const [key, entry] of this.binaryReadCache) {
      if (now - entry.accessedAt > PROTOCOL_V4_LIMITS.attachmentReadCacheTtlMs) {
        this.deleteBinaryReadCacheEntry(key);
      }
    }
    if (this.binaryReadCacheBytes <= PROTOCOL_V4_LIMITS.attachmentReadCacheMaxBytes) return;
    const oldest = [...this.binaryReadCache.entries()]
      .filter(([, entry]) => entry.bytes !== null)
      .sort((left, right) => left[1].accessedAt - right[1].accessedAt);
    for (const [key] of oldest) {
      this.deleteBinaryReadCacheEntry(key);
      if (this.binaryReadCacheBytes <= PROTOCOL_V4_LIMITS.attachmentReadCacheMaxBytes) break;
    }
  }

  private deleteBinaryReadCacheEntry(key: string): void {
    const entry = this.binaryReadCache.get(key);
    if (!entry) return;
    this.binaryReadCache.delete(key);
    this.binaryReadCacheBytes = Math.max(0, this.binaryReadCacheBytes - (entry.bytes ?? 0));
  }

  /** v4/conversation/unsubscribe。 */
  unsubscribe(rawParams: unknown): void {
    const params = v4ConversationUnsubscribeParamsSchema.parse(rawParams);
    const sessionId = parseConversationTopic(params.topic);
    if (sessionId === null) {
      const workspaceId = parseSessionsIndexTopic(params.topic);
      if (workspaceId !== null) {
        this.indexPublishers
          .get(workspaceId)
          ?.unsubscribe(params.subscriptionId, params.connectionId);
        return;
      }
      const configWorkspaceId = parseWorkspaceConfigTopic(params.topic);
      if (configWorkspaceId !== null) {
        this.configPublishers
          .get(configWorkspaceId)
          ?.unsubscribe(params.subscriptionId, params.connectionId);
      }
      return;
    }
    const routeKey = subscriptionRouteKey(params.topic, params.subscriptionId, params.connectionId);
    const state = this.flushStates.get(routeKey);
    if (!state) return;
    if (state?.timer) clearTimeout(state.timer);
    this.flushStates.delete(routeKey);
    // A bare subscriptionId can collide across topic/connection; the old gateway reverse-looked by subId
    // and then broadcast-deleted across the three publisher classes, deleting other connections. topic + connection must hit together.
    this.publishers.get(sessionId)?.unsubscribe(params.subscriptionId, params.connectionId);
  }

  /**
   * v4/command: the inbox six-state adjudication; on accepted, executes the side effect and returns the final state with the response.
   *
   * This once "immediately returned the initial ACK and settled in the background",
   * so callers of createSession/forkAssistant could not get result.sessionId (settle only backfilled
   * the idempotency table, readable only by a retry with the same commandId) - violating
   * "accepted carries the result immediately". The command side effect itself returns fast (sendPrompt starts the turn in the background),
   * so awaiting does not hang the RPC until the whole turn ends; wait synchronously for the final state.
   * settle still fixes the result for duplicate replay.
   */
  async handleCommand(rawParams: unknown): Promise<CommandAck> {
    let ttftCapacityRejected = false;
    const ttftCommand =
      typeof rawParams === "object" && rawParams !== null && "ttft" in rawParams
        ? parseCommandEnvelope(rawParams)
        : undefined;
    if (ttftCommand?.ok && ttftCommand.envelope.ttft) {
      const sessionId = ttftCommand.envelope.sessionId;
      const control = sessionId ? this.publishers.get(sessionId)?.getSnapshot().control : undefined;
      ttftCapacityRejected = !this.localTtft.receive(
        ttftCommand.envelope,
        control?.canStop === true,
      );
    }
    // READY exists only inside the cold-recovery window; a normal command enters the inbox directly, avoiding repeated envelope parsing.
    if (this.readyFlights.size > 0) {
      const parsed = parseCommandEnvelope(rawParams);
      const sessionId = parsed.ok ? parsed.envelope.sessionId : null;
      const ready = sessionId === null ? undefined : this.readyFlights.get(sessionId);
      if (ready && sessionId !== null && !this.historyOpenings.has(sessionId)) await ready;
    }

    const outcome = await this.inbox.handle(rawParams);
    if (outcome.kind === "ack")
      return {
        ...outcome.ack,
        ...(ttftCapacityRejected ? { ttftExcluded: "capacity" as const } : {}),
      };
    this.localTtft.admitted(outcome.envelope.commandId);
    let durableInputIntent: ConversationInputIntent | null = null;
    let settledAck: CommandAck | null = null;
    type CommandFinal = Parameters<typeof outcome.settle>[0];
    const reportError = (scope: string, error: unknown): void => {
      try {
        this.host.onError?.(scope, error);
      } catch {
        // An error observer must not inversely break the command final and session FIFO closure.
      }
    };
    const settleOnce = (final: CommandFinal): CommandAck => {
      if (settledAck) return settledAck;
      const ack = {
        ...outcome.ack,
        ...final,
        ...(ttftCapacityRejected ? { ttftExcluded: "capacity" as const } : {}),
      };
      outcome.settle(final);
      settledAck = ack;
      return ack;
    };
    const cancelDurableInput = async (reason: string): Promise<void> => {
      if (!durableInputIntent) return;
      try {
        await this.host.cancelCommandInput?.(outcome.envelope, outcome.queueItemId, reason);
      } catch (cancelError) {
        // The original command ACK must keep the real execution result; a ledger cancel failure alarms separately and must not override the original error.
        reportError("v4.command.input.cancel", cancelError);
      }
    };
    const releaseDurableInput = (
      final: Pick<CommandAck, "status" | "reasonCode" | "message" | "result">,
    ) => {
      if (!durableInputIntent || outcome.envelope.sessionId === null) return;
      try {
        this.inbox.releaseLiveInput(
          {
            sessionId: outcome.envelope.sessionId,
            commandId: durableInputIntent.sourceCommandId,
          },
          { ...outcome.ack, ...final },
        );
      } catch (releaseError) {
        reportError("v4.command.input.release", releaseError);
      }
    };
    try {
      const admission = {
        admissionSeq: outcome.admissionSeq,
        admittedAt: outcome.admittedAt,
        queueItemId: outcome.queueItemId,
      };
      const admissionPublisher =
        outcome.envelope.type === "createSession"
          ? new ConversationTopicPublisher(`pending-${outcome.envelope.commandId}`, "admission", {
              now: this.now,
            })
          : outcome.envelope.sessionId === null
            ? null
            : this.ensurePublisher(outcome.envelope.sessionId);
      const admissionProjectionBytes = admissionPublisher?.measureInputAdmissionProjectionBytes(
        outcome.envelope,
        admission,
      );
      if (
        admissionProjectionBytes !== null &&
        admissionProjectionBytes !== undefined &&
        admissionProjectionBytes > PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes
      ) {
        return settleOnce({
          status: "failed",
          reasonCode: "proto.payloadTooLarge",
          message: `conversation projection would exceed ${PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes} bytes`,
        });
      }
      durableInputIntent =
        (await this.host.admitCommandInput?.(outcome.envelope, admission)) ?? null;
      if (durableInputIntent && outcome.envelope.sessionId !== null) {
        this.inbox.pinLiveInput(outcome.envelope.sessionId, durableInputIntent);
      }
      const result = await this.host.executeCommand(outcome.envelope, admission);
      // Bug root cause: the first-input title was emitted before deferred promotion, and the list filters it; after ACK, if initialization/Hook
      // has not finished there is no next event. Re-emit the current digest at the successful-execution boundary instead of waiting for TurnStarted.
      const admittedSessionId =
        result?.type === "createSession" ? result.sessionId : outcome.envelope.sessionId;
      if (admittedSessionId) this.publishCurrentSummaryToIndex(admittedSessionId);
      // New/side-chat commands adopt the resulting session switches, avoiding mis-recording the parent session or current App settings onto the new session.
      const telemetrySessionId =
        result?.type === "createSession" || result?.type === "createSelectionSideSession"
          ? result.sessionId
          : outcome.envelope.sessionId;
      const memoryEnabled = telemetrySessionId
        ? this.host.getSessionMemoryEnabled?.(telemetrySessionId)
        : undefined;
      const final = {
        status: "accepted" as const,
        ...(result ? { result } : {}),
        ...(memoryEnabled !== undefined ? { memoryEnabled } : {}),
      };
      return settleOnce(final);
    } catch (error) {
      // A noop is not a failure (same-value switch closure): it does not enter onError, and a noop ACK is returned.
      if (error instanceof V4CommandNoopError) {
        await cancelDurableInput(error.reasonCode);
        const final = {
          status: "noop" as const,
          reasonCode: error.reasonCode,
        };
        releaseDurableInput(final);
        return settleOnce(final);
      }
      reportError("v4.command.execute", error);
      // A domain error carrying reasonCode (V4PromptRejectedError / heldQueueDispositionRequired etc.)
      // passes through verbatim, so the client can route by guard error code; otherwise it normalizes to executionFailed.
      const domainReasonCode =
        typeof (error as { reasonCode?: unknown } | null)?.reasonCode === "string"
          ? String((error as { reasonCode: string }).reasonCode)
          : null;
      const final = {
        status: "failed" as const,
        reasonCode:
          error instanceof V4CommandNotImplementedError
            ? "fault.command.notImplemented"
            : (domainReasonCode ?? "fault.command.executionFailed"),
        message: error instanceof Error ? error.message : String(error),
      };
      await cancelDurableInput(final.reasonCode);
      releaseDurableInput(final);
      return settleOnce(final);
    } finally {
      if (!settledAck) {
        // A synchronous exception in publisher/measure/admission used to skip settle,
        // leaving the same command waiting forever and the same-session FIFO unable to admit again.
        const final = {
          status: "failed" as const,
          reasonCode: "fault.command.executionFailed",
          message: "command admission terminated before a durable final was recorded",
        };
        releaseDurableInput(final);
        settleOnce(final);
      }
    }
  }

  /** v4/commands/query: shares the CommandInbox gate with handleCommand on the same key. */
  async queryCommands(rawParams: unknown): Promise<CommandsQueryResult> {
    const receivedAt = localTtftNow();
    const params = commandsQueryParamsSchema.parse(rawParams);
    // Calibration is a pure clock probe and must not trigger a command-ledger query, recovery, or the admission gate.
    if (params.clock)
      return {
        results: params.commands.map((key) => ({ key, result: "unknown" as const })),
        clock: { instanceId: this.localTtft.instanceId, receivedAt, sentAt: localTtftNow() },
      };
    await Promise.all(
      params.commands.map((key) => {
        const ready = key.sessionId === null ? undefined : this.readyFlights.get(key.sessionId);
        return ready;
      }),
    );
    const results = await this.inbox.query(params.commands);
    return commandsQueryResultSchema.parse({
      results: results.map((item) => {
        const turn = this.commandTurn(item.key);
        return turn ? { ...item, turn } : item;
      }),
    });
  }

  /**
   * Fix reason: the Host can only find the turnHeader by sourceCommandId inside the snapshot tail window (60 rows); after a long turn header
   * scrolls out of the window, wait gets unknown and the approval matches no turn. The projection-internal snapshot keeps full rows, answered by the owner directly.
   * Takes the first matching header, consistent with the client matching rule inside the tail window.
   */
  private commandTurn(key: { sessionId: string | null; commandId: string }) {
    if (key.sessionId === null) return undefined;
    const header = this.publishers
      .get(key.sessionId)
      ?.getSnapshot()
      .rows.window.find(
        (row) => row.kind === "turnHeader" && row.sourceCommandId === key.commandId,
      );
    return header?.kind === "turnHeader"
      ? { turnId: header.turnId, state: header.state }
      : undefined;
  }

  getQueueItem(sessionId: string, queueItemId: string): QueueItem | null {
    const snapshot = this.publishers.get(sessionId)?.getSnapshot();
    const item = snapshot?.queue.items.find((candidate) => candidate.queueItemId === queueItemId);
    return item ?? null;
  }

  hasQueueItemKind(sessionId: string, kind: QueueItem["kind"]): boolean {
    return Boolean(
      this.publishers
        .get(sessionId)
        ?.getSnapshot()
        .queue.items.some((candidate) => candidate.kind === kind),
    );
  }

  hasQueuedDelivery(sessionId: string, delivery: "guide" | "queue"): boolean {
    return Boolean(
      this.publishers
        .get(sessionId)
        ?.getSnapshot()
        .queue.items.some((candidate) => candidate.delivery.admitted === delivery),
    );
  }

  getQueueLength(sessionId: string): number {
    return this.publishers.get(sessionId)?.getSnapshot().queue.items.length ?? 0;
  }

  /** Resident reclaim protection: it must not close while either the publisher queue or CommandInbox pinned facts exists. */
  hasResidencyBlockingCommands(sessionId: string): boolean {
    return this.getQueueLength(sessionId) > 0 || this.inbox.hasPinnedSessionState(sessionId);
  }

  getQueueHead(sessionId: string): {
    autoDrain: boolean;
    dispatchState: QueueItem["dispatch"]["state"];
    editLocked: boolean;
    kind: QueueItem["kind"];
    queueItemId: string;
    text: string;
  } | null {
    const snapshot = this.publishers.get(sessionId)?.getSnapshot();
    const item = snapshot?.queue.items[0];
    if (!snapshot || !item) return null;
    return {
      autoDrain: snapshot.queue.autoDrain,
      dispatchState: item.dispatch.state,
      editLocked: item.editLock !== undefined,
      kind: item.kind,
      queueItemId: item.queueItemId,
      text: item.text,
    };
  }

  /**
   * The current input routing mode (a v4 native capability, for the command layer host.getInputRoutingMode):
   * the held choice adjudication (heldQueueInputRequiresChoice) reads projection inputRouting.mode.
   */
  getInputRoutingMode(
    sessionId: string,
  ): "startNow" | "enqueue" | "guide" | "reject" | "choice" | null {
    return this.publishers.get(sessionId)?.getSnapshot().inputRouting.mode ?? null;
  }

  getSessionFollowupMode(sessionId: string): "queue" | "guide" | null {
    return this.publishers.get(sessionId)?.getSnapshot().config.followupMode ?? null;
  }

  /**
   * rowId -> authoritative messageId (a v4 native capability, for forkAssistant/retryTurn locating the assistant row).
   * No publisher / missing row / non-assistant row -> null (the command layer rejects on this, no silent fallback).
   */
  getMessageIdForRow(sessionId: string, rowId: number): string | null {
    return this.publishers.get(sessionId)?.getMessageIdForRow(rowId) ?? null;
  }

  resolveRowActionTarget(
    sessionId: string,
    target: ConversationRowTarget,
    action: ConversationRowTargetAction,
  ) {
    return this.publishers.get(sessionId)?.resolveRowActionTarget(target, action) ?? null;
  }

  /** rowId -> all transcript messageIds inside the owning product turn (file summary undo / diff queries). */
  getMessageIdsForTurnRow(sessionId: string, rowId: number): string[] {
    return this.publishers.get(sessionId)?.getMessageIdsForTurnRow(rowId) ?? [];
  }

  /** The fork target must be the last assistantText segment of the owning turn (no projection -> null, treated as unknown). */
  isLatestAssistantSegmentRow(sessionId: string, rowId: number): boolean | null {
    return this.publishers.get(sessionId)?.isLatestAssistantSegmentRow(rowId) ?? null;
  }

  resolveStableForkCandidate(sessionId: string, rowId: number) {
    return this.publishers.get(sessionId)?.resolveStableForkCandidate(rowId) ?? null;
  }

  /** latestAssistantRetryOnly: the retry target must be the newest assistantText of the whole timeline with a realUser cause. */
  isLatestRetryAssistantRow(sessionId: string, rowId: number): boolean | null {
    return this.publishers.get(sessionId)?.isLatestRetryAssistantRow(rowId) ?? null;
  }

  /** latestQueryEditOnly: the edit target must be the last realUser userInput row of the current projection. */
  isLatestEditableUserRow(sessionId: string, rowId: number): boolean | null {
    return this.publishers.get(sessionId)?.isLatestEditableUserRow(rowId) ?? null;
  }

  /** rowId -> product turnId (editUserQuery looks back up the user messageId when there is no assistant anchor). */
  getTurnIdForRow(sessionId: string, rowId: number): string | null {
    return this.publishers.get(sessionId)?.getTurnIdForRow(rowId) ?? null;
  }

  /**
   * rowId -> the rewind anchor messageId of the owning turn (for editUserQuery: a user row has no messageId,
   * so the messageId of an assistant row in the same turn serves as the `/rewind` target).
   */
  getTurnRewindAnchor(sessionId: string, rowId: number): string | null {
    return this.publishers.get(sessionId)?.getTurnRewindAnchor(rowId) ?? null;
  }

  /** Closing only releases runtime state; session.removed is sent to the list only when the CLI has persisted the soft delete.
   * Fix reason: the Host treats removed as a deletion fact, and an ordinary tab close must not delete a persisted session. */
  disposeSession(sessionId: string, options: { deleted?: boolean } = {}): void {
    this.cleanupSessionRuntime(sessionId, {
      clearCommandInbox: false,
      notifyIndexRemoved: options.deleted === true,
    });
  }

  /** Waits for the old hydration to truly exit before releasing; cancelling the ready Promise does not mean the async rebuild has stopped. */
  async releaseSessionProjection(sessionId: string): Promise<void> {
    const opening = this.historyOpenings.get(sessionId);
    const hydration = this.hydrationInFlight.get(sessionId);
    this.disposeSession(sessionId);
    await Promise.allSettled([opening?.history, opening?.finished, hydration]);
    this.disposeSession(sessionId);
  }

  /** The old runner finally may already have published a final state; clean again after the release barrier, never left for a new instance to inherit. */
  async finishSessionRelease(sessionId: string): Promise<void> {
    await this.inbox.resetReleasedSession(sessionId);
    this.disposeSession(sessionId);
  }

  /**
   * Removes the session from all sessions-index projections after a thorough deletion (project data deletion). When the session is not loaded there is no
   * registry record to look up the workspace, so iterate all projections; session IDs are globally unique, no other session gets mis-deleted.
   * Not removing would let an existing projection carry the session back in the next snapshot, and the Host would re-register it as a newly discovered session.
   */
  forgetIndexedSession(sessionId: string): void {
    for (const workspaceId of this.indexPublishers.keys()) {
      if (this.indexPublishers.get(workspaceId)?.removeSession(sessionId))
        this.flushIndex(workspaceId);
    }
  }

  /**
   * Resident capacity deactivation: the same in-memory runtime cleanup as disposeSession, but NOT removing the session from sessions-index
   * (no session.removed) - deactivation is a pure memory optimization, the sidebar list item must stay exactly as is,
   * and a re-subscribe rebuilds transparently through cold recovery.
   */
  deactivateSession(sessionId: string): void {
    this.cleanupSessionRuntime(sessionId, {
      clearCommandInbox: true,
      notifyIndexRemoved: false,
    });
  }

  /**
   * Resident reclaim pure preflight: the caller can refuse an unsafe reclaim before tearing down the runtime event subscription.
   * deactivateSession still reuses the same validation inside, preventing a future new caller from bypassing the execution-side preflight.
   */
  assertSessionRuntimeDeactivatable(sessionId: string): void {
    if (!this.inbox.hasPinnedSessionState(sessionId)) return;
    throw new Error(`Session command inbox is still pinned: ${sessionId}`);
  }

  /** Resident reclaim judgment: whether the session still has conversation subscribers (desktop tab / phone remote). */
  hasConversationSubscribers(sessionId: string): boolean {
    return this.publishers.get(sessionId)?.hasSubscribers() ?? false;
  }

  /**
   * In-memory diagnostic counters. Read-only size, never touching state.
   * detachedLive observes whether a child session publisher is released with the parent session.
   */
  collectMemoryDiagnostics(): Record<string, number> {
    return {
      publishers: this.publishers.size,
      detachedLive: this.detachedLiveSessions.size,
      detachedTerminal: this.detachedTerminalAt.size,
      rawSeqStates: this.rawSequenceStates.size,
      hydrations: this.hydrationInFlight.size,
      historyOpenings: this.historyOpenings.size,
      binaryCacheEntries: this.binaryReadCache.size,
      binaryCacheBytes: this.binaryReadCacheBytes,
    };
  }

  private cleanupSessionRuntime(
    sessionId: string,
    options: { clearCommandInbox: boolean; notifyIndexRemoved: boolean },
  ): void {
    if (options.clearCommandInbox) {
      // Clearing in-flight/live commands would break idempotency and FIFO. Resident facts are already
      // intercepted before reclaim; if this still hits, it must fail before tearing down the publisher, never leaving a half-cleared state.
      this.assertSessionRuntimeDeactivatable(sessionId);
    }
    this.rejectProjectionEventWaiters(
      sessionId,
      new ProjectionEventCommitWaitError(
        "fault.projectionEventCommit.disposed",
        `conversation session disposed while waiting for projection event commit: ${sessionId}`,
      ),
    );
    this.attachmentUploads.clearSession(sessionId);
    for (const [key, entry] of this.binaryReadCache) {
      if (entry.sessionId === sessionId) this.deleteBinaryReadCacheEntry(key);
    }
    if (options.notifyIndexRemoved) {
      // Take workspaceId first (while the session record still exists) and push session.removed to list subscribers.
      try {
        const workspaceId = this.host.getSessionWorkspaceId?.(sessionId) ?? null;
        if (workspaceId !== null) {
          const indexPublisher = this.indexPublishers.get(workspaceId);
          // The projection must be updated first even with no subscribers, avoiding an existing publisher reviving a deleted session
          // in the next subscribe snapshot; flushIndex on empty subscriptions is naturally a no-op.
          if (indexPublisher?.removeSession(sessionId)) {
            this.flushIndex(workspaceId);
          }
        }
      } catch (error) {
        this.host.onError?.("v4.sessionsIndex.remove", error);
      }
    }
    this.indexFanoutThrottle.clearSession(sessionId);
    for (const [routeKey, state] of this.flushStates) {
      if (state.sessionId !== sessionId) continue;
      if (state.timer) clearTimeout(state.timer);
      this.flushStates.delete(routeKey);
    }
    this.publishers.delete(sessionId);
    this.hydratedSessions.delete(sessionId);
    const hydrationBuffer = this.hydrationBuffers.get(sessionId);
    if (hydrationBuffer) hydrationBuffer.cancelled = true;
    this.hydrationBuffers.delete(sessionId);
    this.hydrationInFlight.delete(sessionId);
    this.readyFlights.delete(sessionId);
    this.historyOpenings.get(sessionId)?.cancel();
    this.rawSequenceStates.delete(sessionId);
    if (options.clearCommandInbox) this.inbox.clearSession(sessionId);
    this.telemetryNormalizer.clearSession(sessionId);
    this.detachedLiveSessions.delete(sessionId);
    this.projectionFaultedSessions.delete(sessionId);
    // Detached child attribution cleanup: as a child, detach itself from the parent table; as a parent, release recordless children along with it.
    this.detachedTerminalAt.delete(sessionId);
    const parentId = this.detachedChildParent.get(sessionId);
    if (parentId !== undefined) {
      this.detachedChildParent.delete(sessionId);
      const siblings = this.detachedChildrenByParent.get(parentId);
      siblings?.delete(sessionId);
      if (siblings && siblings.size === 0) this.detachedChildrenByParent.delete(parentId);
    }
    const children = this.detachedChildrenByParent.get(sessionId);
    if (children) {
      this.detachedChildrenByParent.delete(sessionId);
      for (const childId of children) {
        this.detachedChildParent.delete(childId);
        if (this.host.sessionExists(childId)) continue;
        this.releaseDetachedChild(childId);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.localTtft.clear();
    for (const sessionId of this.projectionEventCommitWaiters.keys()) {
      this.rejectProjectionEventWaiters(
        sessionId,
        new ProjectionEventCommitWaitError(
          "fault.projectionEventCommit.gatewayDisposed",
          "conversation gateway disposed while waiting for projection event commit",
        ),
      );
    }
    clearInterval(this.attachmentPruneTimer);
    this.indexFanoutThrottle.clear();
    this.attachmentUploads.clear();
    this.binaryReadCache.clear();
    this.binaryReadCacheBytes = 0;
    for (const state of this.flushStates.values()) {
      if (state.timer) clearTimeout(state.timer);
    }
    this.flushStates.clear();
    this.publishers.clear();
    this.hydratedSessions.clear();
    for (const buffer of this.hydrationBuffers.values()) buffer.cancelled = true;
    this.hydrationBuffers.clear();
    this.hydrationInFlight.clear();
    this.readyFlights.clear();
    for (const opening of this.historyOpenings.values()) opening.cancel();
    this.historyOpenings.clear();
    this.rawSequenceStates.clear();
    this.telemetryEventIds.clear();
    this.detachedLiveSessions.clear();
    this.detachedChildParent.clear();
    this.detachedChildrenByParent.clear();
    this.detachedTerminalAt.clear();
    this.projectionFaultedSessions.clear();
    this.indexPublishers.dispose();
    this.configPublishers.clear();
    this.pausedConnections.clear();
  }

  /** Test probe: immediately drain a subscription (bypassing the timer). */
  flushNow(subscriptionId: string): ConversationTopicFrame | null {
    const match = [...this.flushStates.entries()].find(
      ([, state]) => state.subscriptionId === subscriptionId,
    );
    const state = match?.[1];
    if (!state) return null;
    if (this.pausedConnections.has(state.connectionId)) return null;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    const publisher = this.publishers.get(state.sessionId);
    if (!publisher) return null;
    const reservation = publisher.reserveFlush(state.subscriptionId);
    if (!reservation || !reservation.commit()) return null;
    return reservation.frame;
  }

  private ensurePublisher(sessionId: string): ConversationTopicPublisher {
    let publisher = this.publishers.get(sessionId);
    if (!publisher) {
      publisher = new ConversationTopicPublisher(sessionId, this.createLogEpoch(sessionId), {
        now: this.now,
      });
      this.publishers.set(sessionId, publisher);
      // config seed: injected with runtime truth at creation (no delta / no revision bump).
      this.seedPublisherConfig(sessionId, publisher);
    }
    return publisher;
  }

  /**
   * config seed injection (defensive: a seed failure must not interrupt the conversation main path).
   * Idempotent and event-first (seedConfig skips fields an event has touched), so called at both publisher creation and
   * hydration closeout - creation may be earlier than the record being fully in place (during createSessionRecord
   * event wiring), and the hydration call backstops that window.
   */
  private seedPublisherConfig(sessionId: string, publisher: ConversationTopicPublisher): void {
    const getSeed = this.host.getSessionConfigSeed;
    if (!getSeed) return;
    try {
      const seed = getSeed.call(this.host, sessionId);
      if (seed) publisher.seedConfig(seed);
    } catch (error) {
      this.host.onError?.("v4.configSeed", error);
    }
  }

  /**
   * The lifecycle owner only reuses history results and activates the execution instance directly; it must not wait on the projection activation callback.
   * The old implementation dropped the new callback when reusing opening, so ensureReady never saw activated.
   */
  async prepareSessionHistory(
    sessionId: string,
    workspace?: SparkWorkspaceRef,
  ): Promise<MessageWithParts[]> {
    const history = this.ensureHistoryReadyPublisher(
      sessionId,
      undefined,
      workspace,
      undefined,
      this.publishers.get(sessionId)?.getSnapshot().runtimeInitialization?.attemptId,
    );
    const opening = this.historyOpenings.get(sessionId)!;
    await history;
    // start only observes the same lifecycle result and is not awaited by the caller; the projection completes even with no subscribers.
    opening.start();
    // Let the registered history first frame enter the outbox first, then the owner runs the activation that may synchronously scan plugins.
    await new Promise<void>((resolve) => setImmediate(resolve));
    return opening.messages;
  }

  /** The first frame lands in the transport queue before starting the runtime that synchronously scans plugins; a reconnect does not re-run failed hooks. */
  private ensureHistoryReadyPublisher(
    sessionId: string,
    thought?: string,
    workspace?: SparkWorkspaceRef,
    additionalDirectories?: string[],
    retryAttempt?: string,
  ): Promise<ConversationTopicPublisher> {
    const existing = this.historyOpenings.get(sessionId);
    if (existing) return existing.history;
    const publisher = this.publishers.get(sessionId);
    const failed = publisher?.getSnapshot().runtimeInitialization;
    if (failed?.status === "failed" && failed.attemptId !== retryAttempt)
      return Promise.resolve(publisher!);
    // The failed app is already reclaimed; the old raw tail does not belong to the event watermark of the next runtime.
    if (failed?.status === "failed") this.rawSequenceStates.delete(sessionId);
    const attemptId = randomUUID();
    const initializationStartedAt = performance.now();
    let resolveReady!: (publisher: ConversationTopicPublisher) => void;
    let rejectReady!: (error: unknown) => void;
    const ready = new Promise<ConversationTopicPublisher>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    // With no old client waiting, a failure is still consumed by the status bar, avoiding an unawaited rejection.
    void ready.catch(() => undefined);
    this.readyFlights.set(sessionId, ready);
    let messages: MessageWithParts[] | undefined;
    let started = false;
    const clear = () => {
      messages = undefined;
      if (this.readyFlights.get(sessionId) === ready) this.readyFlights.delete(sessionId);
      if (this.historyOpenings.get(sessionId) === opening) this.historyOpenings.delete(sessionId);
    };
    const finished = Promise.withResolvers<void>();
    const persistedMessages = Promise.resolve().then(() =>
      this.host.loadPersistedMessages!(sessionId),
    );
    const opening = {
      messages: persistedMessages,
      finished: finished.promise,
      cancel: () => {
        if (!started) finished.resolve();
        rejectReady(new Error("cold opening disposed"));
        clear();
      },
      history: persistedMessages
        .then(async (loadedMessages) => {
          messages = loadedMessages;
          if (this.disposed || this.historyOpenings.get(sessionId) !== opening)
            throw new Error("cold opening disposed");
          const result = await this.hydratePublisher(sessionId, messages, true);
          this.setInitialization(sessionId, result, { status: "initializing", attemptId });
          return result;
        })
        .catch((error: unknown) => {
          rejectReady(error);
          clear();
          throw error;
        }),
      start: () => {
        if (started) return;
        started = true;
        // The post-response commit has confirmed the first frame is queued; the next tick gives stdio I/O a chance to deliver, instead of timing-guessing the UI.
        setImmediate(() => {
          let releaseRuntime: (() => void) | undefined;
          void (async () => {
            if (this.disposed || this.historyOpenings.get(sessionId) !== opening)
              throw new Error("cold opening disposed");
            releaseRuntime = await this.host.retainSessionRuntime?.(sessionId);
            if (this.disposed || this.historyOpenings.get(sessionId) !== opening)
              throw new Error("cold opening disposed");
            const restored = await this.coldResume.ensureResumed(
              sessionId,
              thought,
              workspace,
              additionalDirectories,
              messages,
            );
            if (this.disposed || this.historyOpenings.get(sessionId) !== opening)
              throw new Error("cold opening disposed");
            const result = await this.hydratePublisher(sessionId, restored ?? messages, true);
            this.setInitialization(sessionId, result, { status: "ready", attemptId });
            this.host.onDebug?.(
              `v4 runtime ready session=${sessionId} attempt=${attemptId} runtimeReadyMs=${Math.round(performance.now() - initializationStartedAt)}`,
            );
            resolveReady(result);
          })()
            .catch(async (error: unknown) => {
              // An instance failure is cleaned by the lifecycle owner; a pure projection failure must not tear down an already-ready execution environment.
              if (!this.disposed && this.historyOpenings.get(sessionId) === opening) {
                const result = this.publishers.get(sessionId);
                if (result)
                  this.setInitialization(sessionId, result, {
                    status: "failed",
                    attemptId,
                    reasonCode: "fault.subscribe.resumeFailed",
                    message: error instanceof Error ? error.message : String(error),
                  });
                this.host.onError?.("v4.initialize", error, { sessionId, attemptId });
              }
              rejectReady(error);
            })
            .finally(() => {
              releaseRuntime?.();
              clear();
              finished.resolve();
            });
        });
      },
    };
    this.historyOpenings.set(sessionId, opening);
    return opening.history;
  }

  private setInitialization(
    sessionId: string,
    publisher: ConversationTopicPublisher,
    state: NonNullable<ConversationSnapshot["runtimeInitialization"]>,
  ): void {
    publisher.setRuntimeInitialization(state);
    const sequence = this.rawSequenceStates.get(sessionId);
    if (sequence) {
      sequence.lastTransportSeq = publisher.getSnapshot().seq;
      sequence.offset = sequence.lastTransportSeq - sequence.sourceEventSeq;
    }
    for (const connectionId of new Set(
      [...this.flushStates.values()]
        .filter((entry) => entry.sessionId === sessionId)
        .map((entry) => entry.connectionId),
    )) {
      if (!this.pausedConnections.has(connectionId)) this.flushConnection(connectionId);
    }
  }

  /**
   * The cold-recovery READY is created only at entries that clearly need activation; hydratePublisher stays projection-only.
   * Register the promise earlier than activation, avoiding concurrent command/query crossing the recovery watermark after the record enrolls early.
   */
  private ensureColdReadyPublisher(
    sessionId: string,
    resumeThoughtLevel?: string,
    workspace?: SparkWorkspaceRef,
    additionalDirectories?: string[],
  ): Promise<ConversationTopicPublisher> {
    const existingFlight = this.readyFlights.get(sessionId);
    if (existingFlight) return existingFlight;
    // Register the same READY first, then start all time-consuming work.
    const operation = Promise.resolve().then(async () => {
      const persistedMessages = await this.coldResume.ensureResumed(
        sessionId,
        resumeThoughtLevel,
        workspace,
        additionalDirectories,
      );
      return this.hydratePublisher(sessionId, persistedMessages);
    });
    this.readyFlights.set(sessionId, operation);
    // Success and failure are both released by the same cleanup function; no derived promise that would re-propagate the rejection is created.
    const clear = () => {
      if (this.readyFlights.get(sessionId) === operation) this.readyFlights.delete(sessionId);
    };
    void operation.then(clear, clear);
    return operation;
  }

  /**
   * Projection rebuild on first subscribe (hydration). Semantics in the subscribe comment;
   * synthesized events dedupe by sequenceNumber (live events the publisher already ingested are not replayed).
   */
  private hydratePublisher(
    sessionId: string,
    persistedMessages?: MessageWithParts[],
    forceRebuild = false,
  ): Promise<ConversationTopicPublisher> {
    const existing = this.publishers.get(sessionId);
    // An already-hydrated live publisher: reuse directly (avoiding duplicate rebuild / double counting).
    if (!forceRebuild && existing && this.hydratedSessions.has(sessionId))
      return Promise.resolve(existing);

    const inFlight = this.hydrationInFlight.get(sessionId);
    if (inFlight) return inFlight;
    const buffer: HydrationBuffer = {
      cancelled: false,
      eventIds: new Set<string>(),
      rawEvents: [],
    };
    this.hydrationBuffers.set(sessionId, buffer);
    const hydration = this.performHydration(
      sessionId,
      buffer,
      persistedMessages,
      forceRebuild,
    ).finally(() => {
      if (this.hydrationBuffers.get(sessionId) === buffer) {
        this.hydrationBuffers.delete(sessionId);
      }
      if (this.hydrationInFlight.get(sessionId) === hydration) {
        this.hydrationInFlight.delete(sessionId);
      }
    });
    this.hydrationInFlight.set(sessionId, hydration);
    return hydration;
  }

  private async performHydration(
    sessionId: string,
    buffer: HydrationBuffer,
    persistedMessages?: MessageWithParts[],
    forceRebuild = false,
  ): Promise<ConversationTopicPublisher> {
    const existingAtStart = this.publishers.get(sessionId);
    const liveSessionAtStart = this.host.sessionExists(sessionId);
    const hydrationStartedAt = performance.now();
    this.host.onDebug?.(
      `v4 hydrate started session=${sessionId} liveSessionAtStart=${String(liveSessionAtStart)} ` +
        `existingPublisherAtStart=${String(existingAtStart !== undefined)} ` +
        `persistedMessages=${String(persistedMessages?.length ?? 0)}`,
    );
    const loaded: PersistedEventsLoadResult = this.host.loadPersistedEvents
      ? await this.host.loadPersistedEvents(sessionId, persistedMessages).catch((error) => {
          this.host.onError?.("v4.hydrate", error, {
            durationMs: Math.max(0, Math.round(performance.now() - hydrationStartedAt)),
            existingPublisherAtStart: existingAtStart !== undefined,
            liveSessionAtStart,
            phase: "loadPersistedEvents",
            persistedMessages: persistedMessages?.length ?? 0,
            sessionId,
          });
          if (this.historyOpenings.has(sessionId)) throw error;
          return { events: [] as SessionEvent[], synthesized: false, sourceEventSeq: 0 };
        })
      : { events: [] as SessionEvent[], synthesized: false, sourceEventSeq: 0 };

    this.host.onDebug?.(
      `v4 hydrate loaded session=${sessionId} events=${loaded.events.length} ` +
        `synthesized=${String(loaded.synthesized)} sourceEventSeq=${String(loaded.sourceEventSeq ?? 0)} ` +
        `durationMs=${String(Math.max(0, Math.round(performance.now() - hydrationStartedAt)))}`,
    );

    if (this.disposed || buffer.cancelled) {
      throw new Error(`v4 hydration cancelled for session ${sessionId}`);
    }

    // assistant conservation: a publisher that rejected a body stream is untrustworthy - it was built after
    // TurnStarted, and a missing segment cannot be appended into the middle by append-only replay; only a whole rebuild works.
    const latestPublisher = this.publishers.get(sessionId);
    const existingDroppedContent =
      latestPublisher !== undefined && latestPublisher.getDroppedContentStreamEventCount() > 0;
    // The event log is complete (synthesized=false) and a healthy live publisher (streaming) already exists -> keep, no replay.
    if (
      existingAtStart &&
      latestPublisher === existingAtStart &&
      !loaded.synthesized &&
      !forceRebuild &&
      !existingDroppedContent
    ) {
      // The creation-time seed may have missed (the record not enrolled yet); first subscribe retries once (idempotent, event-first).
      this.hydrationBuffers.delete(sessionId);
      this.seedPublisherConfig(sessionId, latestPublisher);
      if (loaded.sharedContextImport) {
        latestPublisher.seedSharedContextImport(loaded.sharedContextImport);
      }
      await this.seedPublisherUsage(
        sessionId,
        latestPublisher,
        persistedMessages,
        loaded.usageSeed,
      );
      this.hydratedSessions.add(sessionId);
      this.publishCurrentSummaryToIndex(sessionId);
      return latestPublisher;
    }

    // Remembering only the pre-await existing reference is not enough: raw events keep advancing this publisher
    // during the load wait, yet after synthesized returns it would be deleted wholesale and queue/stream would vanish
    // with it. The rebuild takes sourceEventSeq as the raw snapshot boundary and backfills the events from the wait window.
    const publisher = latestPublisher ?? existingAtStart ?? this.ensurePublisher(sessionId);
    this.rejectProjectionEventWaiters(
      sessionId,
      new ProjectionEventCommitWaitError(
        "fault.projectionEventCommit.rehydrated",
        `conversation projection rehydrated while waiting for event commit: ${sessionId}`,
      ),
    );
    publisher.rehydrate(loaded.events, {
      // On recovery the transcript/event store may still hold oversized bodies rejected at runtime. The same fact must not
      // deadlock subscribe again after a CLI restart; skip that untransportable projection event and keep folding
      // the later persisted TurnError/TurnComplete, so the cold snapshot stops at the last recoverable boundary.
      onPayloadTooLarge: (error) =>
        this.host.onError?.("v4.hydrate.payloadTooLarge", error, {
          phase: "publisher.rehydrate",
          sessionId,
        }),
    });
    if (loaded.sharedContextImport) {
      publisher.seedSharedContextImport(loaded.sharedContextImport);
    }
    if (loaded.subagentsSeed || loaded.workflowActivityHistory !== undefined) {
      publisher.seedSubagents(loaded.subagentsSeed, loaded.workflowActivityHistory);
    }
    // The same-recovery seed applies first, then the live buffer backfills; the newer usage and model-selection events always win.
    if (loaded.usageSeed) publisher.seedUsage(loaded.usageSeed);
    const sourceEventSeq = Math.max(
      0,
      loaded.sourceEventSeq ??
        (loaded.synthesized
          ? 0
          : loaded.events.reduce((maximum, event) => Math.max(maximum, event.sequenceNumber), 0)),
    );
    const previousSequenceState = this.rawSequenceStates.get(sessionId);
    const sequenceState: RawSequenceState = {
      sourceEventSeq,
      offset: publisher.getSnapshot().seq - sourceEventSeq,
      lastTransportSeq: publisher.getSnapshot().seq,
      seenEventIds: new Set(loaded.events.map((event) => String(event.id))),
      appliedEventIds: new Set(loaded.events.map((event) => String(event.id))),
      failedEventById: new Map(previousSequenceState?.failedEventById),
      pendingByRawSeq: new Map(),
      recentRawEventsById: new Map(),
    };
    this.rawSequenceStates.set(sessionId, sequenceState);
    // The persistent-read sourceEventSeq is the watermark at load start; the hydration buffer
    // can only record events after load started. If seq=N already entered the live publisher before the buffer was created, and
    // load only read up to N-1, rehydrate cannot replay only N+1: raw reorder would wait forever on the already-
    // dropped N, making running Agent control rows vanish with it. Keep a raw tail the same size as the publisher,
    // merge it with the await-window buffer, and replay continuously from the persistent boundary.
    const replayByEventId = new Map<string, SessionEvent>();
    for (const rawEvent of previousSequenceState?.recentRawEventsById.values() ?? []) {
      if (rawEvent.sequenceNumber <= 0 || rawEvent.sequenceNumber > sourceEventSeq) {
        replayByEventId.set(String(rawEvent.id), rawEvent);
      }
    }
    for (const rawEvent of buffer.rawEvents) {
      if (rawEvent.sequenceNumber <= 0 || rawEvent.sequenceNumber > sourceEventSeq) {
        replayByEventId.set(String(rawEvent.id), rawEvent);
      }
    }
    const replayEvents = [...replayByEventId.values()].sort((left, right) => {
      if (left.sequenceNumber > 0 && right.sequenceNumber > 0) {
        return left.sequenceNumber - right.sequenceNumber;
      }
      if (left.sequenceNumber > 0) return -1;
      if (right.sequenceNumber > 0) return 1;
      return 0;
    });
    for (const rawEvent of replayEvents) {
      for (const normalized of this.normalizeRuntimeEventSequence(sessionId, rawEvent)) {
        try {
          publisher.ingest(normalized);
          this.resolveProjectionEventCommit(sessionId, String(normalized.id));
        } catch (error) {
          this.rejectProjectionEventCommit(
            sessionId,
            String(normalized.id),
            new ProjectionEventCommitWaitError(
              "fault.projectionEventCommit.applyFailed",
              `projection failed to apply hydrated event ${String(normalized.id)}`,
              { cause: error },
            ),
          );
          if (!(error instanceof ProjectionPayloadTooLargeError)) throw error;
          this.host.onError?.("v4.hydrate.payloadTooLarge", error, {
            phase: "replayBufferedEvents",
            sessionId,
          });
        }
      }
    }
    // The publisher is already replaced and the buffer already backfilled synchronously; inside the async wait window of the usage seed, new raw
    // events enter the new publisher directly through the per-session sequence state above, needing no second replay.
    if (this.hydrationBuffers.get(sessionId) === buffer) {
      this.hydrationBuffers.delete(sessionId);
    }
    // Cold-recovery seed (after replay): resume already wrote the last selection of a history session back to runtime
    // (reconcileResumedRuntimeSettings), while synthesized/persisted events may have no ModelSelected -
    // the seed only fills fields untouched by events; when the log has a value, the log wins (the cold-recovery stance).
    this.seedPublisherConfig(sessionId, publisher);
    if (loaded.usageSeed === undefined) {
      await this.seedPublisherUsage(sessionId, publisher, persistedMessages);
    }
    for (const [routeKey, state] of this.flushStates) {
      if (state.sessionId !== sessionId) continue;
      if (!publisher.hasSubscription(state.subscriptionId, state.connectionId)) continue;
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      if (this.pausedConnections.has(state.connectionId)) continue;
      const reservation = publisher.reserveFlush(state.subscriptionId);
      if (!reservation) continue;
      try {
        this.emitReservation(reservation);
      } catch (error) {
        this.host.onError?.("v4.hydrate.subscriptionResync", error, {
          phase: "subscriptionResync",
          sessionId,
        });
        this.scheduleFlush(routeKey, state, publisher);
      }
    }
    this.hydratedSessions.add(sessionId);
    this.publishCurrentSummaryToIndex(sessionId);
    return publisher;
  }

  /**
   * Cold synthesis renumbers events as 1..N while the runtime still uses eventStore raw seq. Here the
   * source cursor builds the N-C offset; raw seq=0 (live-only child) is deferred, and later offsets are corrected along.
   * eventId backstops the race where snapshot/buffer both see the same event; the cursor backstops events already in the snapshot.
   */
  private normalizeRuntimeEventSequence(sessionId: string, event: SessionEvent): SessionEvent[] {
    const state = this.getOrCreateRawSequenceState(sessionId);
    const eventId = String(event.id);
    if (state.seenEventIds.has(eventId)) return [];

    const rawSeq = event.sequenceNumber;
    // EventStore slimming replaces objects, so the old messages this cache holds cannot be released; replay needs only metadata and sequence numbers.
    state.recentRawEventsById.set(eventId, slimRetainedModelRequest(event));
    while (state.recentRawEventsById.size > PROTOCOL_V4_LIMITS.eventRetentionPerSession) {
      const oldestEventId = state.recentRawEventsById.keys().next().value;
      if (oldestEventId === undefined) break;
      state.recentRawEventsById.delete(oldestEventId);
    }
    if (rawSeq <= 0) {
      state.seenEventIds.add(eventId);
      state.lastTransportSeq += 1;
      return [{ ...event, sequenceNumber: state.lastTransportSeq }];
    }
    if (event.type === SessionEventType.SessionResumed) {
      // The old runtime may have missed tail raw events inside the unsubscribe/rebuild window. When the new runtime
      // continues from the persisted eventStore high watermark, the raw seq of SessionResumed will be greater than the old cursor;
      // if only seq rollback were handled, resume and the later TurnStarted would wait forever on an old gap that can never be filled.
      // SessionResumed is an explicit epoch boundary: drop the old pending before the boundary, keep possibly-out-of-order earlier-arriving
      // new-epoch follow-up events, then drain continuously from resume itself.
      for (const pendingSeq of state.pendingByRawSeq.keys()) {
        if (pendingSeq <= rawSeq) state.pendingByRawSeq.delete(pendingSeq);
      }
      state.sourceEventSeq = rawSeq - 1;
      state.offset = state.lastTransportSeq - state.sourceEventSeq;
    }
    if (rawSeq <= state.sourceEventSeq) {
      state.seenEventIds.add(eventId);
      this.resolveProjectionEventCommit(sessionId, eventId);
      return [];
    }

    state.seenEventIds.add(eventId);
    if (!state.pendingByRawSeq.has(rawSeq)) state.pendingByRawSeq.set(rawSeq, event);
    const ready: SessionEvent[] = [];
    // eventStore numbers first, and each event notifies only after its own persistence await,
    // so N+1 may arrive before N. A high-watermark filter would misjudge the late N as a duplicate;
    // events must be staged by raw seq and only drained continuously to preserve the queue/stream total order.
    for (;;) {
      const nextRawSeq = state.sourceEventSeq + 1;
      const next = state.pendingByRawSeq.get(nextRawSeq);
      if (!next) break;
      state.pendingByRawSeq.delete(nextRawSeq);
      let transportSeq = nextRawSeq + state.offset;
      if (transportSeq <= state.lastTransportSeq) {
        transportSeq = state.lastTransportSeq + 1;
        state.offset = transportSeq - nextRawSeq;
      }
      state.sourceEventSeq = nextRawSeq;
      state.lastTransportSeq = transportSeq;
      // waiter timeout/abort clearing only the listener is not enough; the events already in the raw gap must also be
      // terminated. After a command returns failed, a missing seq arriving later would still project the same TurnStarted.
      // A failed event still consumes the raw sequence to unblock later events, but must never again become a canonical fact.
      if (state.failedEventById.has(String(next.id))) {
        continue;
      }
      ready.push(
        transportSeq === next.sequenceNumber ? next : { ...next, sequenceNumber: transportSeq },
      );
    }
    return ready;
  }

  private getOrCreateRawSequenceState(sessionId: string): RawSequenceState {
    const existing = this.rawSequenceStates.get(sessionId);
    if (existing) return existing;
    const created: RawSequenceState = {
      sourceEventSeq: 0,
      offset: 0,
      lastTransportSeq: 0,
      seenEventIds: new Set(),
      appliedEventIds: new Set(),
      failedEventById: new Map(),
      pendingByRawSeq: new Map(),
      recentRawEventsById: new Map(),
    };
    this.rawSequenceStates.set(sessionId, created);
    return created;
  }

  private resolveProjectionEventCommit(sessionId: string, eventId: string): void {
    const state = this.getOrCreateRawSequenceState(sessionId);
    state.failedEventById.delete(eventId);
    state.appliedEventIds.add(eventId);
    const waiters = this.projectionEventCommitWaiters.get(sessionId)?.get(eventId);
    if (!waiters) return;
    for (const waiter of [...waiters]) waiter.resolve();
  }

  private rejectProjectionEventCommit(sessionId: string, eventId: string, error: Error): void {
    const state = this.getOrCreateRawSequenceState(sessionId);
    state.failedEventById.set(eventId, error);
    const waiters = this.projectionEventCommitWaiters.get(sessionId)?.get(eventId);
    if (!waiters) return;
    for (const waiter of [...waiters]) waiter.reject(error);
  }

  private rejectProjectionEventWaiters(sessionId: string, error: Error): void {
    const byEvent = this.projectionEventCommitWaiters.get(sessionId);
    if (!byEvent) return;
    for (const waiters of byEvent.values()) {
      for (const waiter of [...waiters]) waiter.reject(error);
    }
    this.projectionEventCommitWaiters.delete(sessionId);
  }

  /**
   * A running subagent has no independent bootstrap record, but raw child events build the publisher first.
   * An existing publisher means conversation live is subscribable; the same child must not be cold-resumed into
   * a second runtime; a true history session is still owned by host record / persisted resume.
   */
  private hasLiveConversation(sessionId: string): boolean {
    return this.host.sessionExists(sessionId) || this.detachedLiveSessions.has(sessionId);
  }

  private async seedPublisherUsage(
    sessionId: string,
    publisher: ConversationTopicPublisher,
    persistedMessages?: MessageWithParts[],
    loadedSeed?: SessionUsageSeed | null,
  ): Promise<void> {
    if (loadedSeed !== undefined) {
      if (loadedSeed) publisher.seedUsage(loadedSeed);
      return;
    }
    const getSeed = this.host.getSessionUsageSeed;
    if (!getSeed) return;
    try {
      const seed = await getSeed.call(this.host, sessionId, persistedMessages);
      if (seed) publisher.seedUsage(seed);
    } catch (error) {
      this.host.onError?.("v4.usageSeed", error);
    }
  }

  private scheduleFlush(
    routeKey: string,
    state: FlushState,
    publisher: ConversationTopicPublisher,
  ): void {
    if (this.pausedConnections.has(state.connectionId)) return;
    if (state.timer !== null) return;
    const timer = setTimeout(() => {
      state.timer = null;
      // A SAT may arrive after the timer is queued; a second check before reserve is required, no racy frame may be produced.
      if (this.pausedConnections.has(state.connectionId)) return;
      // Lazy cleanup: the subscription has been replaced/unsubscribed -> delete the scheduling state, produce no frame.
      if (!publisher.hasSubscription(state.subscriptionId, state.connectionId)) {
        this.flushStates.delete(routeKey);
        return;
      }
      const reservation = publisher.reserveFlush(state.subscriptionId);
      if (!reservation) return;
      try {
        this.emitReservation(reservation);
      } catch (error) {
        this.host.onError?.("v4.frame.emit", error);
      }
    }, state.flushWindowMs);
    // A CLI process exit is not held up by the flush timer.
    timer.unref?.();
    state.timer = timer;
  }

  private emitReservation<F extends RoutedTopicFrame>(
    reservation: TopicFrameReservation<F>,
  ): boolean {
    // When resync/subscribe recovery has already entered the request-scoped outbox, an online
    // flush reusing the same inFlight would put the physical wire out before the ACK response.
    if (this.controlReservations.has(reservation)) return false;
    const sessionId = parseConversationTopic(reservation.frame.topic);
    const route = this.flushStates.get(
      subscriptionRouteKey(
        reservation.frame.topic,
        reservation.frame.subscriptionId,
        sessionId
          ? (this.publishers
              .get(sessionId)
              ?.connectionIdForSubscription(reservation.frame.subscriptionId) ?? "")
          : "",
      ),
    );
    if (
      sessionId &&
      route?.deliveryProfile === "continuous" &&
      reservation.deliveryKind === "online" &&
      reservation.frame.payload.kind === "deltas" &&
      this.localTtft.forSession(sessionId)
    ) {
      const rows = this.publishers.get(sessionId)?.getSnapshot().rows.window ?? [];
      const turns = new Set<string>();
      for (const delta of reservation.frame.payload.deltas) {
        if (delta.op === "row.appended" || delta.op === "row.upserted") turns.add(delta.row.turnId);
        else if (delta.op === "row.delta") {
          const row = rows.find((item) => item.rowId === delta.rowId);
          if (row) turns.add(row.turnId);
        }
      }
      const related = rows
        .filter((row) => row.kind === "turnHeader" && turns.has(row.turnId))
        .flatMap((header) =>
          header.kind === "turnHeader" && header.sourceCommandId
            ? [this.localTtft.forSession(sessionId, header.sourceCommandId)]
            : [],
        )
        .filter((facts) => facts !== undefined);
      const candidates = related.length ? related : [this.localTtft.forSession(sessionId)];
      const observations: import("@spark/shared").LocalTtftFacts[] = [];
      for (const facts of candidates) {
        if (!facts || observations.some((item) => item.observationId === facts.observationId))
          continue;
        const header = rows.find(
          (row) => row.kind === "turnHeader" && row.sourceCommandId === facts.commandId,
        );
        const observation = localTtftFactsSchema.safeParse({
          ...facts,
          ...(this.host.cliVersion ? { cliVersion: this.host.cliVersion } : {}),
          ...(header ? { productTurnId: header.turnId } : {}),
        });
        // Content before/after promotion may be sent in the same batch; carry the fact by the original input the actual row belongs to, never taking the latest queue item.
        if (observation.success) observations.push(observation.data);
      }
      if (observations.length) {
        (reservation.frame as ConversationTopicFrame).ttft = observations[0];
        if (observations.length > 1)
          (reservation.frame as ConversationTopicFrame).ttftRelated = observations.slice(1, 17);
      }
    }
    const wires = encodeReservedTopicFrame(reservation as TopicFrameReservation<RoutedTopicFrame>);
    for (const wire of wires) this.host.emitWireFrame(wire);
    return reservation.commit();
  }

  private subscribeDispatch<F extends RoutedTopicFrame>(
    ack: SubscribeAck,
    reservation: TopicFrameReservation<F> | null,
    afterCommit?: () => void,
  ): V4SubscribeDispatchResult<F> {
    const initialWires = reservation
      ? encodeReservedTopicFrame(reservation as TopicFrameReservation<RoutedTopicFrame>)
      : [];
    if (reservation) this.controlReservations.add(reservation);
    let afterCommitRan = false;
    return {
      ack,
      initialFrame: reservation?.frame ?? null,
      initialWires,
      commit: () => {
        if (!reservation) return true;
        this.controlReservations.delete(reservation);
        const committed = reservation.commit();
        if (committed && !afterCommitRan) {
          afterCommitRan = true;
          // While a control reservation waits for ACK/outbox admission, an existing flush timer
          // may already have fired and been suppressed by the same inFlight. After commit the publisher must be actively re-driven,
          // otherwise the delta accumulated in the window stays invisible until the next ingest/publish.
          afterCommit?.();
        }
        return committed;
      },
    };
  }
}

/** The host executor throws this error for an unwired command -> ACK failed fault.notImplemented. */
export class V4CommandNotImplementedError extends Error {
  constructor(type: string) {
    super(`v4 command not implemented in M3: ${type}`);
    this.name = "V4CommandNotImplementedError";
  }
}

/**
 * The noop closure channel of a command handler ("a same-value switch ACK must be discriminable"):
 * thrown when the handler judges the command has nothing to do (e.g. switchModelConfig/switchCollaborationMode hitting
 * the current runtime value); the gateway maps it to ACK status="noop" + reasonCode -
 * it must not be silently swallowed as accepted (no result), so the client can tell "already effective" from "this was already the value".
 */
export class V4CommandNoopError extends Error {
  constructor(
    readonly reasonCode: string,
    message?: string,
  ) {
    super(message ?? `v4 command is a no-op (${reasonCode})`);
    this.name = "V4CommandNoopError";
  }
}
