import type { GenUiModelContext } from "@spark/shared/gen-ui";
import type { RuntimeInputPresentation } from "./runtime-input-presentation.js";
// ============================================================
// Session Ports - Core interfaces for session management
// ============================================================

import type { ErrorAttribution, SessionEvent } from "../events/session.events.js";
import type {
  InteractionRequestOrigin,
  MessageId,
  QueryId,
  SessionId,
  TurnId,
  TraceId,
} from "./shared.js";
import type { TraceContext } from "../tracing/tracer.js";
import type { CompactProjectionInfo } from "../compact/index.js";
import type { CheckpointProjectionInfo, RewindProjectionInfo } from "../rewind/index.js";
import type {
  StreamRecoveryAnchorProjectionInfo,
  StreamingToolLedgerProjectionInfo,
} from "../events/stream-recovery.events.js";
import type { SessionGoal } from "../tools/target.js";
import type { GoalCompletionVerificationOutput } from "../tools/target.js";
import type { PermissionOptionsPolicy, PermissionUpdate } from "./permission.port.js";
import type { ToolResultDisplayPayload } from "../tools/tool-result-metadata.js";
import type { ModelSelection } from "../model/model.js";

// -----------------------------------------------
// Collaboration Mode and Risk Level
// -----------------------------------------------

export type CollaborationMode = "plan" | "build" | "edit" | "yolo" | "guarded" | "auto";

/** A parent guarded only tightens internal YOLO derivation; other explicit child modes keep their own policies. */
export function inheritPermissionMode<T extends CollaborationMode | undefined>(
  parent: CollaborationMode | undefined,
  resolved: T,
): T | "guarded" {
  return parent === "guarded" && resolved === "yolo" ? "guarded" : resolved;
}

/**
 * Ordered strict to loose by each mode default policy; auto is not implemented yet and takes no part in the comparison.
 * Exception: guarded dangerous-command approval precedes allow rules, so with allow rules configured, build/edit may pass commands guarded would ask about.
 */
const PERMISSION_MODE_STRICTNESS: readonly CollaborationMode[] = [
  "plan",
  "build",
  "edit",
  "guarded",
  "yolo",
];

/** A child mode may only tighten the parent: returns the stricter of the two; when either side is incomparable, inherits the parent. */
export function restrictPermissionMode(
  parent: CollaborationMode,
  child: CollaborationMode,
): CollaborationMode {
  const parentRank = PERMISSION_MODE_STRICTNESS.indexOf(parent);
  const childRank = PERMISSION_MODE_STRICTNESS.indexOf(child);
  return parentRank >= 0 && childRank >= 0 && childRank < parentRank ? child : parent;
}
export type SessionStatus = "idle" | "running" | "waiting" | "paused" | "completed" | "error";
export type RiskLevel = "low" | "medium" | "high" | "critical";
export type InputDelivery = "auto" | "start_turn" | "steer_active_turn";
export type TurnSteerRejectReason =
  | "no_active_turn"
  | "expected_turn_mismatch"
  | "turn_not_steerable"
  | "empty_input"
  | "input_too_large";

// -----------------------------------------------
// Session Event Store Port
// -----------------------------------------------

/** The resident size of the in-memory event store; used only for local memory diagnostic logs. */
export interface SessionEventStoreStats {
  sessions: number;
  events: number;
  /** The cumulative count of transient events retired by the per-turn window policy; always 0 in unbounded mode. */
  evictedEvents?: number;
  /** The number of transient events still resident (the in-flight turn + one lagging turn). */
  retainedTransient?: number;
}

export interface SessionEventStorePort {
  append(event: SessionEvent): Promise<SessionEvent>;
  getEvents(sessionId: SessionId): Promise<SessionEvent[]>;
  getEventsAfter(sessionId: SessionId, sequenceNumber: number): Promise<SessionEvent[]>;
  getLatestSequenceNumber(sessionId: SessionId): Promise<number>;
  deleteSession(sessionId: SessionId): Promise<void>;
  /** Synchronous, O(sessions) read-only statistics; persistent implementations need not provide it. */
  getStats?(): SessionEventStoreStats;
  /**
   * Time-based fallback retirement of transient events, driven by a low-frequency tick;
   * returns the retired count. Persistent implementations need not provide it.
   */
  pruneTransientEvents?(nowMs?: number): number;
}

// -----------------------------------------------
// Live Session Event Sink Port
// -----------------------------------------------

export interface SessionEventSink {
  onSessionEvent(event: SessionEvent): void | Promise<void>;
}

// -----------------------------------------------
// Session Projection Port
// -----------------------------------------------

export interface SessionProjection {
  id: SessionId;
  createdAt: Date;
  updatedAt: Date;
  mode: CollaborationMode;
  planEnabled?: boolean;
  status: SessionStatus;
  turnCount: number;
  totalTokenCount: number;
  contextUsed: number;
  contextWindow: number;
  pendingPermissions: PendingPermission[];
  pendingSteerInputs: PendingSteerInputInfo[];
  activeToolCalls: ActiveToolCall[];
  streamingToolLedger: StreamingToolLedgerProjectionInfo[];
  backgroundTasks: BackgroundTaskInfo[];
  currentTurnId?: TurnId;
  lastError?: ErrorInfo;
  lastCompact?: CompactProjectionInfo;
  lastCheckpoint?: CheckpointProjectionInfo;
  lastStreamRecoveryAnchor?: StreamRecoveryAnchorProjectionInfo;
  lastRewind?: RewindProjectionInfo;
  target?: SessionGoal | null;
  targetCompletionVerifications: GoalCompletionVerificationOutput[];
  targetCompletionVerificationTimeline: TargetCompletionVerificationProjectionInfo[];
}

export interface TargetCompletionVerificationProjectionInfo {
  targetId: string;
  status: "started" | "completed" | "failed_closed" | "cancelled";
  verificationId: string;
  verification?: GoalCompletionVerificationOutput;
  goalIteration?: number;
  anchorAssistantMessageId?: MessageId;
  anchorTurnId?: TurnId;
  startedAt?: Date;
  updatedAt: Date;
}

export interface PendingPermission {
  approvalMode?: "user-once";
  requestId?: string;
  toolCallId: string;
  toolName: string;
  reason?: string;
  riskLevel: RiskLevel;
  input?: unknown;
  suggestedPermissionUpdates?: PermissionUpdate[];
  origin?: InteractionRequestOrigin;
  /** The ask preview carried by the request event; a cold-restored session dialog still needs the image, so it must enter projection state. */
  display?: ToolResultDisplayPayload;
  optionsPolicy?: PermissionOptionsPolicy;
  requestedAt: Date;
}

export interface PendingSteerInputInfo {
  pendingInputId: string;
  input: string;
  inputPreview: string;
  inputSize: number;
  commandKind?: TurnSteerCommandKind;
  source?: TurnSteerSource;
  inputPresentation?: RuntimeInputPresentation;
  /** The trusted automation identity injected at Host admission; must be restored verbatim at queue promotion. */
  automationId?: string;
  /** The tool-hide list attached to the currently queued input; an automation busy enqueue must keep applying at consumption. */
  toolDisallowlist?: readonly string[];
  queuedAt: Date;
  targetTurnId: TurnId;
  traceId: TraceId;
  intent?: TurnInputIntentMetadata;
}

export interface ActiveToolCall {
  toolCallId: string;
  toolName: string;
  status: ToolCallStatus;
  startedAt?: Date;
}

export type ToolCallStatus = "pending" | "running" | "completed" | "failed" | "denied";

export type BackgroundTaskInfoStatus =
  | "running"
  | "completed"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "spawn_error"
  | "lost";

export interface BackgroundTaskInfo {
  taskId: string;
  toolCallId?: string;
  toolName?: string;
  taskKind?: "bash" | "subagent" | "workflow";
  childSessionId?: string;
  blocked?: boolean;
  blockedReason?: string;
  cancellable?: boolean;
  cancelRequestedAt?: Date;
  command?: string;
  description?: string;
  status: BackgroundTaskInfoStatus;
  pid?: number;
  startedAt?: Date;
  completedAt?: Date;
  outputPath?: string;
  stderrPersistedOutputPath?: string;
  stdoutPersistedOutputPath?: string;
  outputBytes?: number;
  outputTruncated?: boolean;
  outputTail?: string;
  stderrBytes?: number;
  stderrTail?: string;
  stdoutBytes?: number;
  stdoutTail?: string;
  terminalId?: string;
}

export interface BackgroundTaskCancelResult {
  cancelled: boolean;
  reason?: string;
  snapshot?: BackgroundTaskInfo;
  status: BackgroundTaskInfoStatus;
  taskId: string;
}

export interface ErrorInfo {
  attribution?: ErrorAttribution;
  code?: string;
  detail?: string;
  type: string;
  message: string;
}

// -----------------------------------------------
// Event Reducer Port
// -----------------------------------------------

export interface EventReducerPort {
  reduce(events: SessionEvent[]): SessionProjection;
  apply(projection: SessionProjection, event: SessionEvent): SessionProjection;
}

// -----------------------------------------------
// Session Manager Port
// -----------------------------------------------

export interface SessionManagerPort {
  createSession(config: SessionConfig): Promise<Session>;
  resumeSession(sessionId: SessionId): Promise<Session>;
  forkSession(sessionId: SessionId, forkPoint?: number): Promise<Session>;
  getSession(sessionId: SessionId): Promise<Session | null>;
  listSessions(): Promise<SessionSummary[]>;
}

export interface SessionConfig {
  mode?: CollaborationMode;
  contextWindow?: number;
  traceId?: TraceId;
}

export interface Session {
  id: SessionId;
  config: SessionConfig;
  eventStore: SessionEventStorePort;
  projection: SessionProjection;
  eventReducer: EventReducerPort;
}

export interface TurnSteerInput {
  /** A one-off selection must not become the resume default of an ordinary Session; carries no request credentials. */
  modelSelectionScope?: "execution";
  /** Only accelerator-card input carries an ordinary model snapshot, no credentials; used to update the Session at admission. */
  highspeedFallbackSelection?: ModelSelection;
  input: string;
  inputId?: string;
  queryId?: QueryId;
  expectedTurnId?: TurnId;
  commandKind?: TurnSteerCommandKind;
  source?: TurnSteerSource;
  inputPresentation?: RuntimeInputPresentation;
  delivery?: TurnSteerDeliveryMode;
  intent?: TurnInputIntentMetadata;
  attachments?: PendingTurnAttachment[];
  pendingInputId?: string;
  traceContext?: TraceContext;
  /** The trusted automation identity injected at Host admission; cannot be inferred from inputId/queryId. */
  automationId?: string;
  /** The tool names not exposed to the provider while this input is consumed. */
  toolDisallowlist?: readonly string[];
}

export type TurnSteerCommandKind = "sendText" | "sendGoalCommand" | "compact";
export type TurnSteerSource = "plan_approval_feedback" | "workflow_refine_feedback";

/**
 * Input delivery semantics:
 * - "queue": a queued future intent, switching to a new product turn at consumption (one turn each, its own reply/work-hours/edit scope);
 * - "guide": supplementary guidance for work in flight, inlined into the current turn without switching turns.
 * The runtime injection mechanism is identical for both (boundary injection); only the product presentation and ledger semantics differ.
 */
export type TurnSteerDeliveryMode = "guide" | "queue";

/** The persistence contract of message.data metadata.highspeed; carries no runtime credentials. */
export interface HighspeedMessageMetadata {
  schemaVersion: 1;
  ownerKey?: string;
  cardId: string;
  taskId: string;
  provider: string;
  model: string;
  issuedAt: number;
  expiresAt: number;
  regularTps?: number;
  outputTokens?: number;
  durationMs?: number;
  savedDurationMs?: number;
  modelDurationMs?: number;
  toolDurationMs?: number;
  otherDurationMs?: number;
  fallbackAt?: number;
  fallbackReason?:
    | "highspeed_card_expired"
    | "highspeed_request_failed"
    | "highspeed_selection_unavailable";
}

/**
 * Protocol-agnostic input intent metadata; bootstrap v4 assembles it into a ConversationInputIntent at the event boundary.
 * One-to-one with the @spark/shared conversationInputSourceSchema (docs/design/v2/conversation-input-source.md).
 */
export type TurnInputSourceMetadata =
  | { kind: "pluginUi"; pluginId: string; toolCallId: string }
  | { kind: "genUi"; path: string; title?: string }
  // title reads old data only (spec 0.13): a title is a mutable derived display field; new data carries identity only.
  | { kind: "session"; sessionId: string; title?: string }
  // Extensions relay through the Window Host; injected by the Host only, never settable by model or tools.
  | { kind: "extension"; pluginId: string }
  // v122 (idea 2): an AI! / AI? comment picked up by the workspace file watch; path+line locate it.
  | { kind: "aiComment"; path: string; line: number };

// Carries this input capability only within the current CLI instance. Symbol keys never enter the JSON history, so a cold restore cannot inherit the old end authorization.
export const PLUGIN_DISCOVERY_INPUT = Symbol("pluginDiscoveryInput");
export interface TurnInputIntentMetadata {
  [PLUGIN_DISCOVERY_INPUT]?: true;
  planEnabled?: boolean;
  conversationQuotes?: Array<{
    text: string;
    path?: string;
    senderName?: string;
    senderId?: string;
    messageId?: string;
    sentAt?: string;
    /** The user annotation on the selection, fed to the model as material together with the reference. */
    comment?: string;
    /** The agent type when the selection came from a sub-agent output. */
    agent?: string;
  }>;
  inputOrigin?: "desktop" | "mobile";
  botGroupSource?: {
    botIdentity?: { name: string; openId?: string };
    mentionedBot?: boolean;
    appId?: string;
    contentParts?: import("@spark/shared").ChannelContentPart[];
    messages?: Array<{
      mentionedBot?: boolean;
      messageId: string;
      senderId: string;
      senderName: string;
      text: string;
      attachmentIndexes: number[];
      contentParts?: import("@spark/shared").ChannelContentPart[];
    }>;
    /** Injected by the Host at enqueue; a historical resource request cannot borrow a later re-authorized version. */
    authorizationId?: string;
    botId: string;
    provider: "feishu" | "lark";
    chatId: string;
    threadId?: string;
    rootMessageId?: string;
    topicContext?: {
      checkpoint: string;
      hasGap: boolean;
      messages: Array<{
        id: string;
        chatId: string;
        threadId: string;
        senderId: string;
        senderType: "user" | "app";
        text: string;
        createdAt: number;
        kind: string;
        deleted?: boolean;
      }>;
    };
    senderId: string;
    senderName: string;
    messageId: string;
  };
  sourceCommandId: string;
  queueItemId: string;
  clientId: string;
  kind: TurnSteerCommandKind;
  /** The canonical command text spanning the full ConversationInputIntent at transcript hydration. */
  text?: string;
  /** Fixed at Admission; Queue/Guide must never re-read the latest Composer or Session selection later. */
  modelSelection?: ModelSelection;
  /** The collaboration mode fixed together with this user Submission. */
  mode?: "build" | "edit" | "plan" | "yolo" | "guarded";
  admissionSeq: number;
  admittedAt: number;
  requestedDelivery: "auto" | "startNow" | "queue" | "guide";
  admittedDelivery: "startNow" | "queue" | "guide";
  queuePosition?: number;
  fallbackReasonCode?: string;
  attachmentRefs?: Array<{
    ref: string;
    fileName: string;
    mime: string;
    bytes: number;
    previewRef?: string;
    sourceKind?: "clipboard-text" | "topic-history";
    messageCount?: number;
  }>;
  highspeed?: HighspeedMessageMetadata;
  /** The page state frozen at send time; must not be mixed into the user body or re-read at dequeue. */
  genUiContext?: GenUiModelContext;
  sharedContextRefs?: Array<{
    kind: "shared_context_import";
    context_id: string;
  }>;
  /** The stable trace from a new command rebuilt by edit/retry back to the original canonical input cause. */
  provenance?: {
    sourceCommandId: string;
    queueItemId?: string;
    clientId?: string;
  };
  /** The structured origin of a plugin, interactive view or session relay; absent when the user typed it personally. */
  source?: TurnInputSourceMetadata;
}

/** Attachment descriptions not yet resolved, kept inside the queue; consumed through the same resolver as an ordinary turn. */
export interface PendingTurnAttachment {
  type: "file" | "image" | "video" | "pdf" | "url";
  path?: string;
  content?: string;
  sourceKind?: "clipboard-text" | "topic-history";
  messageCount?: number;
  filename?: string;
  mimeType?: string;
  sizeBytes?: number;
}

export interface PendingTurnInput {
  id: string;
  input: string;
  queuedAt: Date;
  traceId: TraceId;
  queryId?: QueryId;
  commandKind?: TurnSteerCommandKind;
  source?: TurnSteerSource;
  inputPresentation?: RuntimeInputPresentation;
  delivery?: TurnSteerDeliveryMode;
  intent?: TurnInputIntentMetadata;
  attachments?: PendingTurnAttachment[];
  /** The trusted automation identity injected at Host admission; queue edits and promotion must keep it verbatim. */
  automationId?: string;
  /** The tool names not exposed to the provider after the current pending input drains. */
  toolDisallowlist?: readonly string[];
  turnId: TurnId;
}

export type TurnSteerResult =
  | {
      kind: "queued";
      pendingInputId: string;
      queueLength: number;
      turnId: TurnId;
    }
  | {
      activeTurnId?: TurnId;
      kind: "rejected";
      reason: TurnSteerRejectReason;
    };

export interface SessionSummary {
  id: SessionId;
  createdAt: Date;
  updatedAt: Date;
  mode: CollaborationMode;
  status: SessionStatus;
  turnCount: number;
}
