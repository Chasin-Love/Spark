// The core capability contract of the v4 native command layer (native rework).
//
// Layering discipline (no bridging):
// - This directory is the native implementation of commands: decision logic (steer routing / draft promotion / abort lifecycle /
//   goal-pause barrier) drives core (SparkApp / runtime) directly in handlers, never through old-protocol ops.
// - The session registry still belongs to the host: the old
//   ZCodeProtocolSessionRecord passes through via V4CommandCoreHost as a "structured narrow view" (same object reference, field changes visible both ways, no second registry).
// - Environment capabilities (model readiness / legacy broadcast / shell parsing) are injected hooks: the old-protocol binder provides
//   implementations during the transition, living as long as the old protocol - every hook is annotated with its transition destination, and new hooks must be annotated.
import type {
  SessionTaskType,
  StableForkGoalBoundaryMetadata,
  TraceContext,
} from "@spark/contracts";
import type {
  DynamicWorkflowMode,
  ModelSelection,
  SparkAutomationBotDeliveryTarget,
} from "@spark/shared";
import type {
  CommandAck,
  CommandEnvelope,
  CommandPayloadMap,
  ConversationInputIntent,
  QueueItem,
  StableForkTarget,
  StableForkTargetResolution,
  ConversationRowTarget,
} from "@spark/shared/zcode-protocol-v4";
import type { SparkApp } from "../../app/types.js";
import type { V4InteractionRegistry } from "../interaction-registry.js";
import type {
  ConversationEditTarget,
  ConversationRowTargetAction,
  ConversationRowTargetResolution,
} from "../product-projection.js";

/** The minimal logging surface (structured fields passed straight to the host logger). */
export interface V4CommandLogger {
  info?(message: string, fields?: Record<string, unknown>): void;
  warn?(message: string, fields?: Record<string, unknown>): void;
}

export type V4QueueItemCommand = QueueItem;

/** The protocol prototype of one turn of execution material. */
export type V4TurnExecution = NonNullable<CommandPayloadMap["sendText"]["modelExecution"]>;

/**
 * The temporary execution package of a Highspeed queue item. QueueItem.modelSelection stores only the ordinary submitted model;
 * an acceleration Selection must reside in memory together with dynamic credentials, frozen into the turn at promotion.
 */
export interface V4QueuedTurnExecution {
  modelSelection: NonNullable<CommandPayloadMap["sendText"]["modelSelection"]>;
  modelExecution: V4TurnExecution;
}

export type V4StableForkTargetResolution =
  | {
      ok: true;
      target: StableForkTarget;
      goalBoundary: StableForkGoalBoundaryMetadata;
    }
  | Extract<StableForkTargetResolution, { ok: false }>;

/**
 * A structured narrow view of the old ZCodeProtocolSessionRecord (only the fields the command layer needs are declared).
 * Structurally compatible: the binder passes the old record object straight through; once v4 holds its own session registry it provides a same-shaped object.
 */
export interface V4SessionRecordView {
  app: SparkApp;
  /** The original Session selection kept for cold recovery; still kept while the runtime binding is temporarily unavailable, cleared by owner after an explicit model selection. */
  restoredModelSelection?: ModelSelection;
  /**
   * The session root traceContext (traceId sits above sessionId, corresponding to the whole task chain).
   * Passed through when the command layer calls runtime methods or re-emits core events; never start another trace midway.
   * The old record already carried this field; the narrow view passes it through directly.
   */
  traceContext: TraceContext;
  workspace: { workspacePath: string };
  /** draft semantics: deferred = first message not yet sent, not entering sqlite; promoted to immediate at the first send. */
  persistence: "immediate" | "deferred";
  /** active turn lock: present = a turn is running (sendText takes steer routing, stop has a target). */
  activeAbortController?: AbortController;
  /** The reference count of record/runtime still used by state mutation closeout after the ready lock was released. */
  residencyFinalizationCount?: number;
  /** The currently executing automation dispatch turn; exists only while the turn runs. */
  activeAutomationId?: string;
  /** The currently executing idle dispatch turn; exists only while the turn runs. */
  activeOffPeakTaskId?: string;
  /** The stable reply address of the current Bot inbound turn; must be restored after the turn ends. */
  activeBotDeliveryTarget?: SparkAutomationBotDeliveryTarget;
  /** Recovery failure alarm: when present, reject new turns (corrupted history must not be silently continued). */
  restoreWarning?: { message: string; type: string };
  taskType?: SessionTaskType;
}

export interface V4CommandCoreHost {
  /** Session lookup (same registry object reference; missing returns undefined -> the handler rejects). */
  getRecord(sessionId: string): V4SessionRecordView | undefined;
  logger?: V4CommandLogger;

  // -- v4 native capabilities (not transition hooks) --
  /** The complete authoritative intent of a queue item; sendQueuedNow must not degrade into a text-only resend. */
  getQueueItem?(sessionId: string, queueItemId: string): V4QueueItemCommand | null;
  /** typed maintenance command dedup; the criterion comes from the same projection queue, no side-channel set is maintained. */
  hasQueueItemKind?(sessionId: string, kind: QueueItem["kind"]): boolean;
  /** guide eligibility: only blocks an existing ordinary queue; an existing guide still keeps FIFO admission. */
  hasQueuedDelivery?(sessionId: string, delivery: "guide" | "queue"): boolean;
  getQueueLength?(sessionId: string): number;
  /** The queue head is frozen by the composer edit state (projection queue.items[0].editLock). */
  isQueueHeadEditLocked?(sessionId: string): boolean;
  /** The execution material of a Highspeed queue carries credentials, may only reside in memory, and must never enter queue event/snapshot. */
  retainQueuedTurnExecution?(
    sessionId: string,
    sourceCommandId: string,
    execution: V4QueuedTurnExecution,
  ): void;
  readQueuedTurnExecution?(
    sessionId: string,
    sourceCommandId: string,
  ): V4QueuedTurnExecution | undefined;
  deleteQueuedTurnExecution?(sessionId: string, sourceCommandId: string): void;
  clearQueuedTurnExecutions?(sessionId: string): void;
  /** The dedup fact of successful side effects without a user message, like timeline/child. */
  recordPersistentCommandFact?(
    sessionId: string,
    source: "timeline" | "child",
    ack: CommandAck,
    metadata?: Record<string, unknown>,
  ): Promise<void>;
  /** The durable admission boundary shared by createSession.firstInput / selection side firstInput and ordinary send. */
  admitInputCommand?(
    envelope: CommandEnvelope,
    sessionId: string,
    admission: { admissionSeq: number; admittedAt: number; queueItemId: string },
  ): Promise<ConversationInputIntent | null>;
  cancelInputCommand?(sessionId: string, queueItemId: string, reason: string): Promise<void>;
  discardSharedContext?(sessionId: string, contextId: string): Promise<boolean>;
  /**
   * The current input routing mode (data source = v4 projection inputRouting.mode).
   * The held choice adjudication of sendText/sendGoalCommand (heldQueueInputRequiresChoice) relies on it to judge whether heldQueueDisposition must be carried.
   * A session with no projection (no events yet) -> null (treated as non-held).
   */
  getInputRoutingMode?(
    sessionId: string,
  ): "startNow" | "enqueue" | "guide" | "reject" | "choice" | null;
  /** After a runtime event notification, waits for the target event to truly finish reorder drain + projection apply. */
  waitForProjectionEventCommit?(
    sessionId: string,
    eventId: string,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  /**
   * rowId -> authoritative messageId (data source = v4 projection rowId->messageId translation table).
   * History compatibility query: translates a projection rowId (assistant row) into the
   * transcript messageId. Untranslatable (non-assistant row / late rowId) -> null -> the handler
   * rejects, never silently falling back to latestCheckpoint (which would fork/rewind the wrong point).
   */
  getMessageIdForRow?(sessionId: string, rowId: number): string | null;
  /** The single row target resolver shared by row.actions/CommandInbox/handler. */
  resolveRowActionTarget?(
    sessionId: string,
    target: ConversationRowTarget,
    action: ConversationRowTargetAction,
  ): ConversationRowTargetResolution | null;
  /**
   * rowId -> all transcript messageIds inside the owning product turn (for file summary undo).
   * Multi-segment assistant / multiple checkpoints must be handed to core at once, avoiding undoing only the last segment files.
   */
  getMessageIdsForTurnRow?(sessionId: string, rowId: number): string[];
  /**
   * core-side strong validation: fork only attaches to the last segment at a turn end.
   * true=it is the turn-tail segment; false=middle segment (reject); null=no projection/unknown (treated as translation failure).
   */
  isLatestAssistantSegmentRow?(sessionId: string, rowId: number): boolean | null;
  /** The single stable fork resolver: projection gate + transcript persistent anchor/fallback. */
  resolveStableForkTarget?(sessionId: string, rowId: number): Promise<V4StableForkTargetResolution>;
  /**
   * latestAssistantRetryOnly core-side defense: retryTurn may only point at the last
   * assistantText row in the current projection. false/null are both rejected by the handler, keeping old clients from bypassing the UI.
   */
  isLatestRetryAssistantRow?(sessionId: string, rowId: number): boolean | null;
  /**
   * latestQueryEditOnly core-side defense: editUserQuery may only point at the last
   * realUser userInput row in the current projection. false/null are both rejected by the handler, keeping old clients from bypassing the UI.
   */
  isLatestEditableUserRow?(sessionId: string, rowId: number): boolean | null;
  /** rowId -> product turnId (for editUserQuery store lookup when there is no assistant anchor). */
  getTurnIdForRow?(sessionId: string, rowId: number): string | null;
  /**
   * restoreWarning timing self-heal probe: whether the current-process Registry has already published a usable model.
   * binder implementation; host unsupported -> no self-heal, keep rejecting.
   */
  hasUsableRuntimeModelTarget?(record: V4SessionRecordView): boolean;
  /**
   * rowId -> the rewind anchor messageId of the owning turn (same data source as above).
   * editUserQuery targets a user row (a user row has no messageId), while rewind needs a messageId -
   * use the messageId of an assistant row in the same turn as the anchor.
   */
  getTurnRewindAnchor?(sessionId: string, rowId: number): string | null;
  /**
   * The fallback for a running latest edit while the assistant anchor has not yet appeared:
   * after stop, look up the real user messageId in sessionStore by the turn the row belongs to.
   */
  resolveUserMessageIdForRow?(sessionId: string, rowId: number): Promise<string | null>;
  /**
   * The original prompt resolution of retryTurn: assistant messageId -> parentID (user message) -> text.
   * Data source = core sessionStore (transcript authority), not the old protocol - the binder implementation exists only
   * because the deps injection point is on the host; once v4 holds its own session registry this is held natively with the host.
   * Not found (no parent / no store) -> null -> the handler only truncates without resending.
   */
  resolveTurnUserPrompt?(sessionId: string, assistantMessageId: string): Promise<string | null>;
  /** Assistant feedback persists transcript metadata first, then publishes the projection event of the same entity. */
  setAssistantFeedback?(
    sessionId: string,
    input: {
      entityId: string;
      messageId: string;
      feedback: "like" | "dislike" | null;
    },
  ): Promise<void>;
  /** Highspeed completion stats update user transcript metadata first, then publish the projection event of the same entity. */
  setHighspeedMetrics?(
    sessionId: string,
    input: {
      entityId: string;
      messageId: string;
      metrics: {
        regularTps: number;
        outputTokens: number;
        durationMs: number;
        highspeedTps: number;
        savedDurationMs: number;
        modelDurationMs?: number;
        toolDurationMs?: number;
        otherDurationMs?: number;
      };
    },
  ): Promise<void>;
  /**
   * The interaction-answer registry (v4 native infrastructure, not a transition hook): interaction-broker registers a deferred
   * when issuing a reverse request (permission/AskUserQuestion), and the resolveInteraction command
   * delivers the answer through it. The binder injects the same instance as the broker; optionality is only for test-fixture convenience -
   * when not injected, treat as a miss (idempotent success closure).
   */
  interactions?: V4InteractionRegistry;

  // -- Transition-period hooks (legacy compatibility window) --
  /**
   * Before switching models, the Agent-process Registry validates the target Provider. An ordinary model command carries only a Selection,
   * so this must not accept or install a Host runtime snapshot.
   */
  ensureProviderAvailable?(
    sessionId: string,
    providerId: string,
  ): Promise<{ available: boolean; reason?: string }>;
  /**
   * legacy broadcast (state.updated + record.stateRevision): old-protocol consumers (sidebar/task index)
   * still rely on it to sense state changes before the sidebar migration completes. The v4 own projection ingests gateway events
   * and does not depend on this hook; when the old broadcast mechanism closes, this hook closes with it.
   */
  afterLegacyStateMutation?(record: V4SessionRecordView, reason: string): Promise<void>;
  /**
   * Session deletion (the execution side of deleteSession: soft-delete persistence -> unsubscribe events -> app.close -> registry removal ->
   * gateway channel cleanup).
   * Transition form: the session registry currently belongs to the old-protocol host, binder inline implementation (order aligned with the old closeSession op,
   * see zcode-protocol/server-operations.ts); folded into a native implementation once v4 holds its own session registry.
   */
  deleteSession?(sessionId: string): Promise<void>;
  /**
   * Session record creation (the execution side of createSession: record build/event wiring/model catalog sync/
   * failure cleanup, all entangled with the old-protocol host). The binder implementation calls the old createSession op;
   * replaced by a native implementation once v4 holds its own session registry.
   * Semantic decisions (draft persistence / firstInput submission) stay in the native handler, never entering the hook.
   */
  createSessionRecord?(params: {
    sessionId?: string;
    additionalDirectories?: string[];
    workspaceId: string;
    /** The session cwd differs from workspace (managed worktree); only a local workspace is allowed. */
    cwd?: string;
    permissionScope?: "session";
    mcpServers?: CommandPayloadMap["createSession"]["mcpServers"];
    /** The host-judged Off-Peak tool gate; by default no tools are registered. */
    offPeakToolEnabled?: boolean;
    /**
     * The host-judged dynamic workflow rollout gate;
     * by default it falls back to the process-level workspace conclusion, still fail-closed.
     */
    dynamicWorkflowEnabled?: boolean;
    /** The rollout mode accompanying the boolean (launch.md "On demand: activation"); defaults to alwaysOn. */
    dynamicWorkflowMode?: DynamicWorkflowMode;
  }): Promise<{ sessionId: string }>;
  /** Creates a hidden selection_side_chat child from the parent session stable persistence boundary. */
  createSelectionSideSession?(
    sessionId: string,
    options: {
      sourceCommandId: string;
      revisionAtDecision: number;
      modelSelection?: NonNullable<
        CommandPayloadMap["createSelectionSideSession"]["firstInput"]
      >["modelSelection"];
    },
  ): Promise<{ sessionId: string }>;
  /** conversation-only stable fork; must not stop the parent, rewind the workspace, or copy active work/queue. */
  forkStableConversation?(
    sessionId: string,
    options: {
      target: StableForkTarget;
      goalBoundary: StableForkGoalBoundaryMetadata;
      sourceCommandId: string;
      revisionAtDecision: number;
      /** Passed through per protocol verbatim; validation (local only) and project identity derivation are the host responsibility. */
      targetCwd?: CommandPayloadMap["forkAssistant"]["targetCwd"];
    },
  ): Promise<{ forkedSessionId: string }>;
  /** @deprecated only for old host structure compatibility; the new editUserQuery never calls it, and explicit forkAssistant is unaffected. */
  forkConversationBeforeInput?(
    sessionId: string,
    options: {
      editTarget: ConversationEditTarget;
      envelope: CommandEnvelope;
      admission: { admissionSeq: number; admittedAt: number; queueItemId: string };
    },
  ): Promise<{ forkedSessionId: string }>;
  /** Runtime synchronous start failure after the bundle is committed: record only the child failure; the parent fork ACK stays accepted. */
  recordForkStartFailure?(
    sessionId: string,
    envelope: CommandEnvelope,
    error: unknown,
  ): Promise<void>;
}
