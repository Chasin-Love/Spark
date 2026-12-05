import type { ExecutionOutputPreview } from "../interfaces/execution.port.js";
import type { RuntimeInputPresentation } from "../interfaces/runtime-input-presentation.js";
/* eslint-disable max-lines -- session event contracts are exported from a single file, avoiding drift after app/agent protocol types scatter. */
// ============================================================
// Session Events - All event types for the agent loop
// ============================================================

import type {
  CompactBoundaryPayload,
  CompactTimelinePayload,
  MicrocompactBoundaryPayload,
} from "../compact/index.js";
import type { HookRunLifecyclePayload } from "../hooks/index.js";
import type { HttpClientEgressInfo } from "../interfaces/http-client.port.js";
import type { PermissionOptionsPolicy, PermissionUpdate } from "../interfaces/permission.port.js";
import type {
  MessageVisibility,
  SessionTitleSource,
  SyntheticUserMessageSource,
} from "../interfaces/session-store.port.js";
import type {
  CollaborationMode,
  HighspeedMessageMetadata,
  RiskLevel,
  TurnInputIntentMetadata,
  TurnSteerCommandKind,
  TurnSteerDeliveryMode,
  TurnSteerRejectReason,
  TurnSteerSource,
} from "../interfaces/session.port.js";
import type {
  EventId,
  InteractionRequestOrigin,
  MessageId,
  PartId,
  QueryId,
  SessionId,
  ToolCallId,
  TraceId,
  TurnId,
} from "../interfaces/shared.js";
import type {
  ModelNetworkStatusEvent,
  ModelSelection,
  ModelUsage,
  ModelUsageSummary,
} from "../model/index.js";
import { createModelUsageSummary } from "../model/index.js";
import type { CheckpointCreatedPayload, RewindTriggeredPayload } from "../rewind/index.js";
import type { SkillTelemetryMetadata } from "../skills/index.js";
import type { ModelApiErrorPhase, ModelFailureExceptionKind } from "../telemetry/index.js";
import type { ToolSideEffectScope } from "../tools/contract.js";
import type { SavedWorkflowScope } from "../tools/saved-workflow.js";
import type { GoalCompletionVerificationOutput, SessionGoal } from "../tools/target.js";
import type { ToolResultDisplayPayload } from "../tools/tool-result-metadata.js";
import type {
  StreamRecoveryAnchorPayload,
  StreamRecoveryAnchorSelectedPayload,
  StreamRecoveryBlockedPayload,
  StreamRecoveryRetryStartedPayload,
  StreamRecoveryStartedPayload,
  StreamRecoveryTailDiscardedPayload,
  StreamingToolLedgerPayload,
} from "./stream-recovery.events.js";

// Re-export for convenience
export type { CollaborationMode, RiskLevel } from "../interfaces/session.port.js";

// Re-export ModelToolCall as ToolCall for core usage
export type { ModelToolCall as ToolCall } from "../model/index.js";

// Base Event
export interface SessionEvent {
  id: EventId;
  sessionId: SessionId;
  turnId?: TurnId;
  type: SessionEventType;
  timestamp: Date;
  traceId: TraceId;
  sequenceNumber: number;
  payload: unknown;
}

export const SessionEventType = {
  SessionCreated: "session_created",
  SessionResumed: "session_resumed",
  SessionForked: "session_forked",
  // The managed worktree creation result (docs/git/worktree.md section 6.6.4); projected as the worktreeCreated timeline marker.
  WorktreeCreated: "worktree_created",
  SessionCompacted: "session_compacted",
  SessionTitleUpdated: "session_title_updated",
  SessionModeChanged: "session_mode_changed",
  SessionEnded: "session_ended",
  TurnStarted: "turn_started",
  TurnInputReceived: "turn_input_received",
  TurnSteerQueued: "turn_steer_queued",
  // When a guide closes without meeting a usable tool batch, the original intent is redirected to an ordinary queue in place.
  TurnSteerDeliveryChanged: "turn_steer_delivery_changed",
  // sendQueuedNow atomic promotion: reservation/promoting/rollback all enter the event stream; the projection does not guess locally.
  TurnSteerDispatchChanged: "turn_steer_dispatch_changed",
  // The composer edit state freezes queue items: the lock lives only inside the CLI process, and the projection pauses auto-resume and hides the actions accordingly.
  TurnSteerEditLockChanged: "turn_steer_edit_lock_changed",
  TurnSteerDrained: "turn_steer_drained",
  TurnSteerRejected: "turn_steer_rejected",
  TurnSteerDiscarded: "turn_steer_discarded",
  // session_input and user message/parts were promoted in the same transaction; the CommandInbox may safely unpin.
  SessionInputPromoted: "session_input_promoted",
  // v4 queue reorder: queue item order changed (the reducer reorders queue rows by orderedPendingInputIds).
  TurnSteerReordered: "turn_steer_reordered",
  // v4 input control: the queue autoDrain switch (the authorization bit held derives heldQueueInputRequiresChoice).
  QueueAutoDrainChanged: "queue_auto_drain_changed",
  // v4 input control: the followup routing mode (enqueue vs guide while running).
  FollowupModeChanged: "followup_mode_changed",
  TurnComplete: "turn_complete",
  TurnError: "turn_error",
  UserMessage: "user_message",
  AssistantMessage: "assistant_message",
  AssistantFeedbackUpdated: "assistant_feedback_updated",
  HighspeedMetricsUpdated: "highspeed_metrics_updated",
  // (2026-09-12): the former ToolWidgetStateUpdated / SessionPluginUiStateUpdated have been deleted,
  // and plugin UI widgetState falls back to renderer memory, no longer crossing the CLI event stream.
  SystemMessage: "system_message",
  ModelRequest: "model_request",
  ModelSelected: "model_selected",
  TurnExecutionModelFallback: "turn_execution_model_fallback",
  ModelStreaming: "model_streaming",
  StreamingToolLedgerUpdated: "streaming_tool_ledger_updated",
  StreamRecoveryAnchorCreated: "stream_recovery_anchor_created",
  StreamRecoveryStarted: "stream_recovery_started",
  StreamRecoveryAnchorSelected: "stream_recovery_anchor_selected",
  StreamRecoveryTailDiscarded: "stream_recovery_tail_discarded",
  StreamRecoveryRetryStarted: "stream_recovery_retry_started",
  StreamRecoveryBlocked: "stream_recovery_blocked",
  ModelNetworkStatus: "model_network_status",
  ModelAnomalyWarning: "model_anomaly_warning",
  NetworkRequestStatus: "network_request_status",
  ModelComplete: "model_complete",
  ModelError: "model_error",
  ToolCallScheduled: "tool_call_scheduled",
  ToolCallStarted: "tool_call_started",
  ToolCallProgress: "tool_call_progress",
  ToolCallResult: "tool_call_result",
  ToolCallError: "tool_call_error",
  ToolBatchComplete: "tool_batch_complete",
  BackgroundTaskStarted: "background_task_started",
  BackgroundTaskUpdated: "background_task_updated",
  BackgroundTaskCompleted: "background_task_completed",
  // The live progress of a workflow run: one engine RunEvent, one event, appended to the **parent session** (the run has no session of its own).
  // Reduced to the workflowRuns state key on the v4 side; stripped in shouldExposeSessionEventToProtocol on the v3 side.
  // The name deliberately carries dynamic_: the legacy `Workflow` tool script run events (workflow_started /
  // workflow_completed, script-workflow-runtime.ts) are another set of logs, and the same name would genuinely confuse.
  DynamicWorkflowRunProgress: "dynamic_workflow_run_progress",
  PermissionRequested: "permission_requested",
  PluginInstallRequested: "plugin_install_requested",
  PluginInstallResolved: "plugin_install_resolved",
  PermissionResolved: "permission_resolved",
  PermissionDenied: "permission_denied",
  // An MCP resource change the plugin UI subscribed to. Enters the live projection only (v4Gateway.ingest, seq 0); not persisted, not in cold restore.
  PluginUiResourceUpdated: "plugin_ui_resource_updated",
  PluginUiResourceListChanged: "plugin_ui_resource_list_changed",
  /** App-Provided Tools: model-initiated page tool calls, entering the live projection only (the instance mailbox), not persisted. */
  PluginUiInstanceClosed: "plugin_ui_instance_closed",
  PluginUiAppToolCallRequested: "plugin_ui_app_tool_call_requested",
  UserInputAutoResolutionUpdated: "user_input_auto_resolution_updated",
  WorkspaceHookReviewRequested: "workspace_hook_review_requested",
  WorkspaceHookReviewSettled: "workspace_hook_review_settled",
  WorkspaceHookReviewSuperseded: "workspace_hook_review_superseded",
  // Soft gate: emitted when the admission state changes; the projection layer clears the snapshot field at pendingCount=0.
  WorkspaceHookAdmissionUpdated: "workspace_hook_admission_updated",
  WorkspaceMcpAdmissionUpdated: "workspace_mcp_admission_updated",
  HookRunStarted: "hook_run_started",
  HookRunProgress: "hook_run_progress",
  HookRunCompleted: "hook_run_completed",
  HookRunFailed: "hook_run_failed",
  HookRunBlocked: "hook_run_blocked",
  CompactStarted: "compact_started",
  CompactCompleted: "compact_completed",
  CompactFailed: "compact_failed",
  CompactBoundary: "compact_boundary",
  MicrocompactBoundary: "microcompact_boundary",
  RewindTriggered: "rewind_triggered",
  CheckpointCreated: "checkpoint_created",
  TargetChanged: "target_changed",
  TargetCompletionVerification: "target_completion_verification",
  SubagentSpawned: "subagent_spawned",
  SubagentMessage: "subagent_message",
  SubagentStopped: "subagent_stopped",
  Interrupt: "interrupt",
  Cancel: "cancel",
  Resume: "resume",
  Error: "error",
} as const;

export type SessionEventType = (typeof SessionEventType)[keyof typeof SessionEventType];

// -----------------------------------------------
// Event Payloads
// -----------------------------------------------

export interface SessionCreatedPayload {
  planEnabled?: boolean;
  mode: CollaborationMode;
  contextWindow: number;
}

export interface SessionResumedPayload {
  directory: string;
  interruptedToolCount: number;
  messageCount: number;
  partCount: number;
  recoveredCompactTimelineCount?: number;
  recoveredSteerInputCount?: number;
  resumedTodoCount?: number;
}

export interface SessionForkedPayload {
  forkedSessionId?: SessionId;
  originalSessionId: SessionId;
  restoredFileCount?: number;
  restoredSnapshotRef?: string;
  strategy?: "fork_required";
  targetCheckpointId?: string;
  targetMessageId?: MessageId;
  /** @deprecated Use targetMessageId for message-level forks. */
  forkPoint: number;
}

/** Same shape as WorktreeCreationFact; the event layer does not depend on session-store port types. */
export interface WorktreeCreatedPayload {
  path: string;
  sha: string;
  ref: string | null;
  output: string;
}

export interface SessionCompactedPayload {
  compactBoundary: CompactBoundaryPayload;
  summary?: string;
  preservedEventCount?: number;
  removedEventCount?: number;
}

export type CompactLifecyclePayload = CompactTimelinePayload;

export type MicrocompactBoundaryEventPayload = MicrocompactBoundaryPayload;

/**
 * Attachment rendering (additive): the lightweight display metadata of user input attachments, sent down with TurnStarted,
 * and the v4 projection fills the userInput row attachments from it.
 * Carries only display fields, no content body (content goes through resolve/persist as FilePart/artifact).
 */
export interface TurnAttachmentMeta {
  fileName: string;
  mime: string;
  bytes: number;
  /** The content reference (local path / artifact URI); absent when there is no stable reference such as a data URL. */
  ref?: string;
}

/**
 * The structured payload of a workflow notification.
 * Minted bounded on the emit side (summary<=500 / result<=4000 / error<=2000 / reports.preview each<=500, <=8 entries /
 * artifacts <=8 entries, title<=120 / question,context<=4000); kept in manual sync with the shared
 * workflowNotificationMetaSchema.
 * Batch notification turns deliberately do not carry it - the one-manifest-per-turn correspondence does not hold in a batch.
 */
export type WorkflowNotificationMeta =
  | {
      kind: "terminal";
      status: "completed" | "errored" | "stopped";
      /** Present only on `status === "stopped"`. */
      stopReason?: "user" | "model" | "provider" | "interrupted" | "superseded";
      summary: string;
      result?: string;
      resultForm?: "prose" | "json";
      resultTruncated?: true;
      error?: string;
      reports?: { count: number; shown: number; preview: string[] };
      /**
       * The chips payload of user-facing products: <= 8 entries,
       * with the overflow (including ones filtered out by kind) setting `artifactsTruncated`.
       *
       * Note on terminology: the artifact here is a product the script published to the user via `artifact.*`, a different thing from the
       * `result` on the same payload (the script top-level return value, also called artifact inside the engine).
       */
      artifacts?: {
        id: string;
        kind: "file" | "markdown" | "chart" | "table" | "metrics" | "board";
        title?: string;
        version: number;
        contentType?: string;
        /** The run deliverable; the manifest leads with it. Only it carries `description` (the completion card deliverable line reads it aloud). */
        primary?: true;
        description?: string;
      }[];
      artifactsTruncated?: true;
      durationMs?: number;
    }
  | {
      kind: "escalation";
      qid: string;
      actor: string;
      question: string;
      context?: string;
      askedAt?: number;
    }
  /**
   * The script reached a hole (the `hole` payload of docs/dynamic-workflow/transcript-and-notifications.md):
   * the main agent owes this run a piece of code. `prompt` <=4000 (same bound as escalation questions); `before` / `after` are the phase names
   * around the hole, and `draftPath` / `line` point at that line in the run draft. Exactly one per `hole-reached`.
   */
  | {
      kind: "hole";
      siteId: string;
      ordinal: number;
      name: string;
      type: string;
      prompt?: string;
      draftPath?: string;
      line?: number;
      before?: string;
      after?: string;
      reachedAt?: number;
    }
  /** Run-level stall: one per stall segment, not a terminal state. */
  | {
      kind: "stall";
      sinceMs: number;
      reason?: string;
      cap?: number;
    };

/**
 * The reminder when the main agent is idle while a run still owes decisions: one per run, carrying the open-question count, waiting-hole count and
 * the longest wait among them at emit time. Not a run event - sent by the parent session idle clock.
 *
 * It is a separate key on originMeta, not a member of WorkflowNotificationMeta: that union is a closed set on the wire, and one more
 * kind would make clients that do not know it refuse the whole frame and fail to open the session; an unknown key is merely stripped.
 * （docs/dynamic-workflow/transcript-and-notifications.md「The payload」）。
 */
export interface WorkflowBlockedMeta {
  questions: number;
  holes: number;
  sinceMs: number;
}

/** The terminal state of a background Agent; product state reads it instead of parsing notification text. error appears only on failed, same reason as in summary. */
export interface SubagentResultMeta {
  status: "completed" | "failed" | "killed";
  error?: string;
}

/** The display metadata of a standalone background result turn; a batch turn may reuse the representative task identity and synthesize a title, never reverse-parsing notification text. */
export interface BackgroundResultOriginMeta {
  /** `workflow` is a dynamic-workflow run (workId = runId), reusing the whole background notification pipeline. */
  backgroundSource: "bash" | "subagent" | "workflow";
  workId: string;
  title: string;
  /** Present only on a single-notification turn with backgroundSource === "workflow"; the sole data source of manifest rendering. */
  workflowNotification?: WorkflowNotificationMeta;
  /** The idle-reminder payload; at most one of it and workflowNotification is present. */
  workflowBlocked?: WorkflowBlockedMeta;
  /** Present only on a single-notification turn with backgroundSource === "subagent"; merged turns do not carry it. */
  subagentResult?: SubagentResultMeta;
  /**
   * A background Agent no-progress reminder (not a result). The App schema strips it and the interface shows the title as an ordinary background result turn;
   * the CLI uses it to keep the reminder out of the "consumed a background Agent result" tracking.
   */
  subagentStall?: {
    noProgressForMs: number;
    /** The Agent last-progress time when the reminder was generated; dropped at dequeue if new progress has arrived (the content no longer holds). */
    lastProgressAt?: number;
    /** The execution at reminder-generation time; once the same agentId resumes into a new execution via SendMessage, the old reminder is dropped. */
    executionId?: string;
  };
}

/**
 * Whether the turn carries a real Agent execution. controlOnly only builds a timeline boundary for visible control input;
 * it must not advance session running/activeWorks, nor produce "working/worked" states.
 */
export type TurnExecutionKind = "agent" | "controlOnly";

export type OffPeakRunType = "init" | "resume";

export type TurnBackgroundAttribution =
  | { automationId: string; offPeakTaskId?: never; offPeakRunType?: never }
  | {
      offPeakTaskId: string;
      offPeakRunType?: OffPeakRunType;
      automationId?: never;
    }
  | {
      automationId?: undefined;
      offPeakTaskId?: undefined;
      offPeakRunType?: never;
    };

/**
 * The launch-turn metadata of the hub directly launching a saved workflow. The same copy goes into both the user message `metadata` (the cold-restore source) and the `TurnStarted`
 * payload (the live-projection source) - same shape hot and cold, and the projection draws a launch card from it rather than showing text.
 */
/** The display on launch metadata allows only the create_workflow projection (same shape as the shared row schema). */
export type WorkflowLaunchDisplay = Extract<ToolResultDisplayPayload, { kind: "create_workflow" }>;

/**
 * The "what changed" of a settings turn (docs/dynamic-workflow/launch.md "The settings turn"): only changed settings are present,
 * and a from / to pair missing one end means that end is the default (model = session model, ceiling = default concurrency). `ceiling` is the default concurrency D
 * (the wire key predates the concept "default concurrency", kept for old-client compatibility), supporting readings like "default 13 -> 4". Same shape as the shared `workflowSettingsAmendMetaSchema`.
 */
export interface WorkflowSettingsAmendMeta {
  /**
   * The run this adjustment replaces (or continues). **Absent means it takes effect in place**
   * (docs/dynamic-workflow/launch.md "The settings turn"): when only the concurrency ceiling changes and the run is still live,
   * that "settings change" neither stops this run nor starts another, so there is no predecessor to point at - `runId` points at the one being adjusted.
   * Same shape as the shared `workflowSettingsAmendMetaSchema` (the skew on the old desktop is recorded there).
   */
  predecessorRunId?: string;
  subagentModel?: { from?: string; to?: string };
  maxConcurrency?: { from?: number; to?: number };
  ceiling?: number;
}

export interface WorkflowLaunchMeta {
  /** The run identity (= backgroundTaskId = the workId of cancelBackgroundWork). */
  runId: string;
  /**
   * The synthetic toolCall id that launched this run (`launch-<uuid>` for a hub launch, `settings-<uuid>` for a settings turn;
   * the tool card -> detail page correlation key).
   */
  toolCallId: string;
  /**
   * The workflow name (the resolution result, not overridable by user/model); both the launch card title and the session title take it. Always present on a hub launch; a settings turn takes the
   * adjusted run own name, absent for an unnamed run (the UI switches to a fallback word rather than using the run id as title).
   */
  name?: string;
  /** The resolved actual scope (not the possibly absent scope in the request). Hub launches only: a settings turn has no saved file to point at. */
  scope?: SavedWorkflowScope;
  /** Where the saved file landed, for details/diagnostics; takes no part in execution. Hub launches only. */
  path?: string;
  /** The actual arguments of this run (validated against the declarations, defaults backfilled); bounds at {@link boundWorkflowLaunchMeta}. */
  args?: Record<string, unknown>;
  /** The workflow description (the description of the saved metadata), bounded to <= 500 chars. */
  description?: string;
  /**
   * The `create_workflow` result display compiled before launch (the bounded causality graph + diagnostics), the same projection and constructor as the CreateWorkflow tool row
   * `display`. The run detail side panel finds the "launching row" by toolCallId for the graph - a direct launch has no
   * tool row, so the graph comes from here.
   */
  display?: WorkflowLaunchDisplay;
  /**
   * The script source text this run actually executes (the same copy as `port.submit.scriptText`). The tool path puts it on the tool input
   * `input.script` for the side panel Script section; here it is the launch-turn landing of the same fact; bounds at
   * {@link WORKFLOW_LAUNCH_SCRIPT_MAX_CHARS} (over the bound it is absent wholesale, and the side panel Script section goes absent with it).
   */
  script?: string;
  /** Settings turns only: which run this run was revised from by "settings", and what changed. */
  amend?: WorkflowSettingsAmendMeta;
}

/** The JSON serialization ceiling (bytes) of {@link WorkflowLaunchMeta.args}. Over the bound it is dropped, replaced by a marker key. */
export const WORKFLOW_LAUNCH_ARGS_MAX_BYTES = 4_096;
/** The character ceiling of {@link WorkflowLaunchMeta.description}. */
export const WORKFLOW_LAUNCH_DESCRIPTION_MAX_CHARS = 500;
/**
 * The character ceiling of {@link WorkflowLaunchMeta.script}. The tool path `input.script` enters the transcript unbounded anyway,
 * so here a cap far above any reasonable dwf script, yet able to block a whole mistakenly-stuffed repo; over the bound it is absent wholesale, not truncated
 * (half a script means nothing to the Script section; the graph still lives in display).
 */
export const WORKFLOW_LAUNCH_SCRIPT_MAX_CHARS = 256_000;
/**
 * The stand-in key when args exceed the bound. The real arguments always travel the model-facing canonical sentence (that one is not truncated); this metadata only feeds the launch card,
 * and a 4KB argument bag is unshowable on a card anyway, so it is swapped wholesale for a single readable marker instead of force-fitted. An ellipsis as the key:
 * it falls outside `SAVED_WORKFLOW_NAME_PATTERN`, so it can never collide with a real argument name.
 */
export const WORKFLOW_LAUNCH_ARGS_TRUNCATED_KEY = "…";

/**
 * Bounds the launch-turn metadata. args serialized over {@link WORKFLOW_LAUNCH_ARGS_MAX_BYTES} is swapped wholesale
 * for the `{ "...": "arguments omitted (N bytes)" }` marker (see {@link WORKFLOW_LAUNCH_ARGS_TRUNCATED_KEY});
 * description over {@link WORKFLOW_LAUNCH_DESCRIPTION_MAX_CHARS} is truncated with an ellipsis. Called in place on the mint side,
 * so message metadata and the TurnStarted payload get the same bounded value.
 */
export function boundWorkflowLaunchMeta(input: WorkflowLaunchMeta): WorkflowLaunchMeta {
  const bounded: WorkflowLaunchMeta = {
    runId: input.runId,
    toolCallId: input.toolCallId,
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.scope === undefined ? {} : { scope: input.scope }),
    ...(input.path === undefined ? {} : { path: input.path }),
  };
  if (input.args !== undefined) {
    const serialized = JSON.stringify(input.args);
    const bytes = serialized === undefined ? 0 : Buffer.byteLength(serialized, "utf8");
    bounded.args =
      bytes > WORKFLOW_LAUNCH_ARGS_MAX_BYTES
        ? { [WORKFLOW_LAUNCH_ARGS_TRUNCATED_KEY]: `arguments omitted (${bytes} bytes)` }
        : input.args;
  }
  if (input.description !== undefined) {
    bounded.description =
      input.description.length > WORKFLOW_LAUNCH_DESCRIPTION_MAX_CHARS
        ? `${input.description.slice(0, WORKFLOW_LAUNCH_DESCRIPTION_MAX_CHARS - 1)}…`
        : input.description;
  }
  // display is already length-bounded at construction (createCreateWorkflowDisplay + boundCausalityGraph) and passes through verbatim.
  if (input.display !== undefined) bounded.display = input.display;
  if (input.script !== undefined && input.script.length <= WORKFLOW_LAUNCH_SCRIPT_MAX_CHARS) {
    bounded.script = input.script;
  }
  // The amend block itself is bounded (both model strings are taken by the caller from parsed canonical forms, the same ceiling as run state).
  if (input.amend !== undefined) bounded.amend = input.amend;
  return bounded;
}

export interface TurnStartedPayloadBase {
  /** Confirmed by the persisted admission history; absent when old history cannot confirm. */
  isFirstMessage?: boolean;
  /** The client source of the current input/background causal chain, for statistics only. */
  inputOrigin?: "desktop" | "mobile";
  /** The monotonic epoch ms of the execution entry; hooks/persistence happen before TurnStarted is published, so the publish time cannot back-derive the execution start. */
  executionStartedAt?: number;
  turnNumber: number;
  input: string;
  /**
   * The v4 file digest queries by turn rowId, but the workspace checkpoint anchors on the user messageId
   * for restore; TurnStarted must carry the same persistent id so the projection can trace the userInput row
   * back to the matching checkpoint.
   */
  messageId?: MessageId;
  inputId?: string;
  /** Passed through by admission to bodyless telemetry facts only; cannot be back-derived from session attribution. */
  /** The stable cancel identity covering primary turn -> goal verify/continue within one runtime command. */
  foregroundExecutionId?: string;
  queryId?: QueryId;
  inputSource?: SyntheticUserMessageSource;
  inputVisibility?: MessageVisibility;
  /**
   * The launch-turn metadata of the hub directly launching a saved workflow (present on `inputSource === "workflow_launch"`).
   * The live projection draws the launch card from it; aligned with the same copy in the message metadata (same shape hot and cold).
   */
  workflowLaunch?: WorkflowLaunchMeta;
  /** Defaults to agent, compatible with old events and historical transcripts. */
  executionKind?: TurnExecutionKind;
  /**
   * `input` from this index on is engine-appended text (a dwf ask tail note / nudge), and the GUI folds it into disclosure; 0 = the whole message is;
   * absent = none. Aligned with the same copy in the message metadata (same shape hot and cold).
   */
  epilogueStart?: number;
  /** The structured source of an idle background wake; an active-loop merge does not create a standalone TurnStarted. */
  originMeta?: BackgroundResultOriginMeta;
  /** Passed through only when every member of a background notification batch shares one source; left empty for mixed sources. */
  backgroundSource?: BackgroundResultOriginMeta["backgroundSource"];
  targetId?: string;
  /** The attachment metadata of this turn user input (absent without attachments). */
  attachments?: TurnAttachmentMeta[];
  /** CLI admission metadata; inputId stays as the sourceCommandId compatibility anchor. */
  intent?: TurnInputIntentMetadata;
}

export type TurnStartedPayload = TurnStartedPayloadBase & TurnBackgroundAttribution;

export interface TurnInputReceivedPayload {
  input: string;
  attachments?: Attachment[];
}

export interface TurnSteerQueuedPayload {
  pendingInputId: string;
  inputId?: string;
  queryId?: QueryId;
  input: string;
  inputPreview: string;
  inputSize: number;
  commandKind?: TurnSteerCommandKind;
  source?: TurnSteerSource;
  inputPresentation?: RuntimeInputPresentation;
  /** The trusted automation identity injected at Host admission; forbidden from being restored from tracing fields. */
  automationId?: string;
  /** The tool names not exposed to the provider while the currently queued input is consumed. */
  toolDisallowlist?: readonly string[];
  /** Delivery semantics: queue = switch to a new product turn at consumption; guide = inline into the current turn. */
  delivery?: TurnSteerDeliveryMode;
  targetTurnId: TurnId;
  queueLength: number;
  intent?: TurnInputIntentMetadata;
}

export interface TurnSteerDeliveryChangedPayload {
  pendingInputId: string;
  targetTurnId: TurnId;
  requestedDelivery: "guide";
  admittedDelivery: "queue";
  fallbackReasonCode: string;
  /** The complete intent after redirection; the reducer/cold replay never guesses delivery from side state. */
  intent?: TurnInputIntentMetadata;
}

export interface TurnSteerReorderedPayload {
  orderedPendingInputIds: string[];
  targetTurnId: TurnId;
}

export interface TurnSteerDispatchChangedPayload {
  pendingInputId: string;
  reservationId?: string;
  state: "queued" | "reserved" | "promoting";
  targetTurnId: TurnId;
}

/** editorId = the editor instance of one window/tab; clientId is shared across windows of one device and cannot attribute alone. */
export interface PendingInputEditLock {
  editorId: string;
  clientId: string;
  inputOrigin?: "desktop" | "mobile";
}

export interface TurnSteerEditLockChangedPayload {
  pendingInputId: string;
  targetTurnId: TurnId;
  /** Absent = released. */
  editLock?: PendingInputEditLock;
}

export interface QueueAutoDrainChangedPayload {
  autoDrain: boolean;
}

export interface FollowupModeChangedPayload {
  mode: "queue" | "guide";
}

export interface TurnSteerDrainedPayload {
  pendingInputIds: string[];
  queryIds?: QueryId[];
  targetTurnId: TurnId;
  injectedMessageIds: MessageId[];
  /**
   * The drain fact carries text and the persistent messageId itself, so the projection no longer depends on
   * in-memory queue state for text (a missing queue item silently dropped the user row).
   * delivery decides the turn-switch semantics; absent defaults to queue (one turn each).
   */
  drainedInputs?: Array<{
    pendingInputId: string;
    messageId: MessageId;
    text: string;
    delivery?: TurnSteerDeliveryMode;
    intent?: TurnInputIntentMetadata;
    toolDisallowlist?: readonly string[];
  }>;
}

export interface TurnSteerRejectedPayload {
  reason: TurnSteerRejectReason;
  activeTurnId?: TurnId;
  expectedTurnId?: TurnId;
  inputPreview?: string;
  inputSize?: number;
}

export interface TurnSteerDiscardedPayload {
  pendingInputIds: string[];
  targetTurnId: TurnId;
  // user_removed (v4 queue single-item delete): the user explicitly removed an item from the queue, distinct from turn-lifecycle discard.
  // promoted: sendQueuedNow has taken execution rights and is only removed from the queue projection; session_input must keep
  // admitted until the user message atomic promotion (or discarded after a restart).
  reason: "turn_cancelled" | "turn_failed" | "session_resumed" | "user_removed" | "promoted";
}

export interface SessionInputPromotedPayload {
  pendingInputId: string;
  sourceCommandId: string;
  messageId: MessageId;
}

export interface TurnCompletePayload {
  response: string;
  tokenCount: number;
  usage?: ModelUsageSummary;
  toolCallCount: number;
  /** The number of model products of the current query successfully committed to the provider-visible persistent history. */
  historyRoundCount?: number;
  duration: number;
  inputId?: string;
  resultType: TurnResultType;
  /** Whether the current turn consumed a background result notification sourced from a subagent. */
  backgroundSubagentResultConsumed?: boolean;
  /** Whether the current turn consumed a background notification sourced from a workflow (dynamic-workflow run). */
  workflowResultConsumed?: boolean;
  /** An internal preemption (e.g. sendQueuedNow) only ends the current turn; it is not equivalent to the user manually Stopping the queue. */
  preserveQueueAutoDrainOnCancel?: boolean;
}

export interface TurnErrorPayload {
  error: ErrorPayload;
  turnPhase: string;
  inputId?: string;
  /** Whether the current turn consumed a background result notification sourced from a subagent. */
  backgroundSubagentResultConsumed?: boolean;
  /** Whether the current turn consumed a background notification sourced from a workflow (dynamic-workflow run). */
  workflowResultConsumed?: boolean;
}

export type TurnResultType =
  | "success"
  // "cancelled": a user-initiated interrupt (TurnCancelled) is a normal ending, reported by reusing TurnComplete rather than TurnError.
  | "cancelled"
  | "error_max_turns"
  | "error_max_budget"
  | "error_during_execution"
  | "error_max_tool_calls";

export interface UserMessagePayload {
  content: string;
  attachments?: Attachment[];
}

export interface AssistantMessagePayload {
  content: string;
  toolCalls?: ToolCallPayload[];
}

export interface AssistantFeedbackUpdatedPayload {
  entityId: string;
  feedback: "like" | "dislike" | null;
}

export interface HighspeedMetricsUpdatedPayload {
  entityId: string;
  highspeed: HighspeedMessageMetadata;
}

export interface SystemMessagePayload {
  type: "init" | "compact_boundary" | "interrupted";
  content: string;
  compactBoundary?: CompactBoundaryPayload;
}

export interface SessionTitleUpdatedPayload {
  messageID?: MessageId;
  previousTitle: string;
  source: SessionTitleSource;
  title: string;
}

export interface SessionModeChangedPayload {
  permissionGrant?: { interactionId: string; queueItemIds: string[] };
  planEnabled?: boolean;
  previousPlanEnabled?: boolean;
  mode: CollaborationMode;
  previousMode: CollaborationMode;
  source: "tool" | "command" | "system";
  toolCallId?: ToolCallId;
}

export type TargetCompletionVerificationStatus =
  | "started"
  | "completed"
  | "failed_closed"
  | "cancelled";

export interface TargetCompletionVerificationPayload {
  targetId: string;
  status: TargetCompletionVerificationStatus;
  verificationId: string;
  /** Shared with the foreground runtime command that triggered this verification, for the Stop stale guard. */
  foregroundExecutionId?: string;
  /** sendQueuedNow preempting the verifier pauses the goal only, not the future queue. */
  preserveQueueAutoDrainOnCancel?: boolean;
  verification?: GoalCompletionVerificationOutput;
  goalIteration?: number;
  anchorAssistantMessageId?: MessageId;
  anchorTurnId?: TurnId;
}

export interface ModelRequestPayload {
  messages: ModelMessage[];
  providerId: string;
  modelId: string;
  querySource?: string;
  temperature?: number;
  maxTokens?: number;
}

export type ModelSelectionOrigin = "registryFallback";

export interface ModelSelectedPayload {
  modelSelection: ModelSelection;
  /** The reasoning resolved by the Active Model, for execution-fact/display projection only, not part of the sparse Selection. */
  effectiveReasoningLevel?: string;
  /** Absent means only the current selection is updated; null means an explicit empty->selection model boundary. */
  previousModelSelection?: ModelSelection | null;
  /** Carried only when the Agent auto-restores the model; absent means an ordinary selection or an old event. */
  origin?: ModelSelectionOrigin;
  /** The thinking-level capability of the current selection; published atomically in the same event as the model selection. */
  supportedThoughtLevels?: string[];
  /** The context window the runtime actually applies for the current selection; null means an explicit clear, and a missing field stays compatible with old events. */
  contextWindow?: number | null;
}

/**
 * The reason an execution Selection fell back to the session Selection, same value domain as the @spark/shared selectionFallback rules:
 * card expiry hits by the declared provider error code; every other accelerator request failure classifies as request_failed.
 */
export type TurnExecutionModelFallbackReason =
  | "highspeed_card_expired"
  | "highspeed_request_failed"
  | "highspeed_selection_unavailable";

export interface TurnExecutionModelFallbackPayload {
  inputId?: string;
  reason: TurnExecutionModelFallbackReason;
  /**
   * After the Provider refactor, the per-turn execution model is uniformly expressed as a sparse Selection (the old ModelRef is deleted):
   * from is this round execution-scope accelerator Selection, to is the session-resident Selection.
   */
  fromModelSelection: ModelSelection;
  toModelSelection: ModelSelection;
}

export type ModelStreamingKind =
  | "start"
  | "text_start"
  | "text_delta"
  | "text_end"
  | "reasoning_start"
  | "reasoning_delta"
  | "reasoning_end"
  | "tool_input_start"
  | "tool_input_delta"
  | "tool_input_end"
  | "tool_call"
  | "finish"
  | "error";

export interface ModelStreamingPayload {
  delta: string;
  done: boolean;
  kind?: ModelStreamingKind;
  assistantMessageId?: MessageId;
  partId?: PartId;
  toolCallId?: ToolCallId;
  toolName?: string;
  input?: unknown;
  providerExecuted?: boolean;
}

export type ModelNetworkStatusPayload = ModelNetworkStatusEvent;

export type ModelAnomalyWarningCategory =
  | "tool_call_budget"
  | "repeated_tool_call"
  | "provider_finish_mismatch"
  | "malformed_tool_call";

export type ModelAnomalyWarningSeverity = "info" | "warning";

export interface ModelAnomalyWarningPayload {
  category: ModelAnomalyWarningCategory;
  severity: ModelAnomalyWarningSeverity;
  observedCount?: number;
  threshold?: number;
  toolName?: string;
  toolCallId?: ToolCallId;
  warningInjected: boolean;
  modelVisibleMessageId?: MessageId;
}

export type NetworkRequestSource = "http_client" | "model" | "tool" | "mcp" | "plugin" | "unknown";

export type NetworkRequestLifecycleStatus = "pending" | "complete" | "error";

export interface NetworkRequestStatusPayload {
  requestId: string;
  source: NetworkRequestSource;
  status: NetworkRequestLifecycleStatus;
  method: string;
  url: string;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  statusCode?: number;
  error?: string;
  toolCallId?: ToolCallId | string;
  toolName?: string;
  attempt?: number;
  egress?: HttpClientEgressInfo;
}

export interface ModelCompletePayload {
  cacheHit?: {
    inputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    latestHitRate: number | null;
    hitRate: number | null;
    hitRateRequestCount: number;
    totalInputTokens: number;
    totalCacheReadTokens: number;
    totalCacheWriteTokens: number;
  };
  content: string;
  contextUsageBreakdown?: ContextUsageBreakdownItem[];
  contextWindow?: number;
  fileChanges?: TurnFileChangeSummary;
  querySource?: string;
  stopReason: string;
  /** The full tool call count assembled by the current model request; old events may lack it. */
  toolCallCount?: number;
  usage: TokenUsage | ModelUsage;
}

export interface TurnFileChangeSummary {
  additions: number;
  deletions: number;
  files: number;
  items: TurnFileChangeSummaryItem[];
}

export interface TurnFileChangeSummaryItem {
  additions: number;
  deletions: number;
  path: string;
  toolNames?: string[];
  writeCount: number;
}

export type ContextUsageBreakdownSource =
  | "system_prompt"
  | "meta_user_context"
  | "skills"
  | "tool_prompt"
  | "system_tool_schemas"
  | "mcp_tool_schemas"
  | "messages";

export interface ContextUsageBreakdownItem {
  source: ContextUsageBreakdownSource;
  chars: number;
}

export interface ModelErrorPayload {
  error: ErrorPayload;
  retryable: boolean;
}

export interface ToolCallScheduledPayload {
  toolCallId: ToolCallId;
  assistantMessageId?: MessageId;
  toolName: string;
  input: unknown;
  dependencies?: ToolCallId[];
  parallelGroupIndex?: number;
  canRunParallel?: boolean;
  display?: ToolResultDisplayPayload;
  schedule: ToolSchedulePayload;
}

export interface ToolCallStartedPayload {
  toolCallId: ToolCallId;
  toolName?: string;
  startedAt: Date;
  display?: ToolResultDisplayPayload;
  /**
   * The **resolved** side-effect capabilities of this call (tool metadata + runtime capabilities resolved from the arguments, e.g. the Bash read-only command judgment).
   * The event is emitted before the handler acts, so subscribers know "a write is coming" before the first byte lands - the dynamic-workflow
   * driver uses it to close the amend-resume import cache (`isWorkspaceMutatingToolCall`). Optional: events older than this field lack it.
   */
  readOnly?: boolean;
  sideEffectScope?: ToolSideEffectScope;
}

export interface ToolCallProgressPayload {
  toolCallId: ToolCallId;
  toolName?: string;
  elapsedMs?: number;
  /** MCP `notifications/progress` (A8): progress / total / message forwarded verbatim. */
  progress?: number;
  total?: number;
  message?: string;
  pid?: number;
  stdoutBytes?: number;
  stderrBytes?: number;
  outputBytes?: number;
  outputPreview?: ExecutionOutputPreview;
  stdoutTail?: string;
  stderrTail?: string;
}

export interface ToolCallResultPayload {
  toolCallId: ToolCallId;
  result: ToolResultPayload;
  duration: number;
  /** Skill metadata is telemetry-only, never entering the model-visible result.content. */
  skillMetadata?: SkillTelemetryMetadata;
  /** The plugin attribution of the ToolEntry at execution time, never inferred from the tool name. */
  pluginId?: string;
}

export interface ToolCallErrorPayload {
  toolCallId: ToolCallId;
  error: ErrorPayload;
  /** Skill metadata is telemetry-only, never entering the model-visible error body. */
  skillMetadata?: SkillTelemetryMetadata;
  /** The plugin attribution of the ToolEntry at execution time, never inferred from the tool name. */
  pluginId?: string;
}

export interface ToolBatchCompletePayload {
  toolCallIds: ToolCallId[];
  successCount: number;
  errorCount: number;
}

export type BackgroundTaskStatus =
  | "running"
  | "completed"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "spawn_error"
  | "lost";

export interface BackgroundTaskPayloadBase {
  taskId: string;
  toolCallId?: ToolCallId | string;
  toolName?: string;
  // "workflow" = a workflow run (CreateWorkflow). Tracker behavior already dispatches by per-tool lifecycleProvider,
  // and taskKind only decides panel grouping and icons, so widening it is a pure display fix and changes no lifecycle semantics.
  taskKind?: "bash" | "subagent" | "workflow";
  childSessionId?: SessionId | string;
  blocked?: boolean;
  blockedReason?: "interactive_prompt_detected" | "no_output_progress" | string;
  cancellable?: boolean;
  cancelRequestedAt?: Date;
  command?: string;
  description?: string;
  status: BackgroundTaskStatus;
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

export type BackgroundTaskStartedPayload = BackgroundTaskPayloadBase & {
  status: "running";
};

export type BackgroundTaskUpdatedPayload = BackgroundTaskPayloadBase;

export type BackgroundTaskCompletedPayload = BackgroundTaskPayloadBase & {
  status: Exclude<BackgroundTaskStatus, "running">;
};

/**
 * One workflow run progress event (parent session). Fields are the same shape as {@link DynamicWorkflowRunEvent} -
 * **one serialization, two consumers**: the `listEvents` event page and the session event here share one bounded payload,
 * so the read side needs no second set of interpretation rules. `type` is taken by the session event envelope, so the engine event kind is called `eventType`.
 */
export interface DynamicWorkflowRunProgressPayload {
  runId: string;
  /** The CreateWorkflow tool call that launched this run (the tool card -> detail page correlation key). */
  toolCallId?: ToolCallId | string;
  /** The settlement a cold restore derived from the run rows; occupies no real journal event watermark. */
  syntheticSettlement?: boolean;
  /** The journal sequence (allocated monotonically by `appendEvent`); the event log cursor shares the same ruler. */
  sequence: number;
  /** The engine event kind: run-started / actor-created / node-* / usage-updated / log / report / phase-entered / run-settled. */
  eventType: string;
  payload: Record<string, unknown>;
  truncated?: boolean;
  /** A derived field (toProgressPayload): the subagent session id on `actor-created` (the driver-minted `sess_dwf-...`). */
  actorSessionId?: string;
  /**
   * A derived field (same family as `actorSessionId`, see toProgressPayload): this run `run-launched.inputId`.
   * Attached only to `actor-created` / `run-settled` events, letting downstream attribute the subagent to the turn that launched the run. A run from before the upgrade has no `run-launched`, and the field is absent.
   */
  launchInputId?: string;
}

export interface PermissionRequestedPayload {
  approvalMode?: "user-once";
  requestId?: string;
  toolCallId: ToolCallId;
  toolName: string;
  riskLevel: RiskLevel;
  reason: string;
  input: unknown;
  suggestedPermissionUpdates?: PermissionUpdate[];
  origin?: InteractionRequestOrigin;
  /**
   * The tool self-reported confirmation preview, produced by the `prepareApproval` hook. Reuses the display projection of the result channel,
   * so the ask and the result card share one bounded shape and no unbounded field is added.
   */
  display?: ToolResultDisplayPayload;
  fullAccessSupported?: boolean;
  optionsPolicy?: PermissionOptionsPolicy;
}

/** Subscribers identify sandbox instances by (scopeId, generation); the renderer delivers only to instances with a matching generation. */
export interface PluginUiResourceSubscriberRef {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  scopeId: string;
  generation: number;
}
export interface PluginUiResourceUpdatedPayload {
  pluginId: string;
  serverName: string;
  uri: string;
  subscribers: PluginUiResourceSubscriberRef[];
}
export interface PluginUiResourceListChangedPayload {
  pluginId: string;
  serverName: string;
  subscribers: PluginUiResourceSubscriberRef[];
}
/** App-Provided Tools: one page tool call pending execution, delivered to the sole instance in subscribers. */
export interface PluginUiAppToolCallRequestedPayload {
  activity?: boolean;
  cancelled?: boolean;
  pluginId: string;
  serverName: string;
  subscribers: PluginUiResourceSubscriberRef[];
  callId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

export interface PermissionResolvedPayload {
  requestId?: string;
  toolCallId: ToolCallId;
  decision: PermissionDecision;
  reason?: string;
  modifiedInput?: unknown;
}

export interface PermissionDeniedPayload {
  toolCallId: ToolCallId;
  toolName: string;
  reason: string;
  inputSummary?: unknown;
}

export type UserInputAutoResolutionState =
  | {
      state: "hiddenGrace" | "visibleCountdown";
      startedAt: number;
      visibleAt: number;
      deadlineAt: number;
    }
  | {
      state: "snoozed";
      startedAt: number;
      snoozedAt: number;
    };

export interface UserInputAutoResolutionUpdatedPayload {
  interactionId: string;
  toolCallId: ToolCallId;
  autoResolution: UserInputAutoResolutionState;
}

export interface WorkspaceHookReviewRequestedPayload {
  request: unknown;
}

export interface WorkspaceHookReviewSettledPayload {
  interactionId: string;
  state: "resolved" | "timed_out" | "configuration_error";
  reasonCode?: string;
}

export interface WorkspaceHookReviewSupersededPayload {
  interactionId: string;
  supersededByInteractionId: string;
}

// Soft gate: the admission layer reports the pending state after finishing evaluation.
// pendingCount = the count of declarations with configuredEnabled && admissionClass === "pending";
// pendingCount === 0 -> the projection layer sets snapshot.workspaceHookAdmission to null (the hint bar disappears).
export interface WorkspaceHookAdmissionUpdatedPayload {
  pendingCount: number;
  bundleDigest: string;
  workspaceIdentity?: string;
}

/** The MCP declaration-set digest is for hint dedup only; per-entry authorization still uses its own declarationDigest. */
export interface WorkspaceMcpAdmissionUpdatedPayload {
  pendingCount: number;
  bundleDigest: string;
  workspaceIdentity?: string;
}

export type PermissionDecision = "allow" | "deny" | "escalate" | "modify";

export type TargetChangedAction =
  | "set"
  | "status_updated"
  | "cleared"
  | "usage_accounted"
  | "run_started"
  | "run_finished"
  | "summary_updated";

export type TargetChangedSource = "command" | "tool" | "runtime";

export interface TargetChangedPayload {
  action: TargetChangedAction;
  source: TargetChangedSource;
  target: SessionGoal | null;
  previousTarget?: SessionGoal | null;
}

// -----------------------------------------------
// Supporting Types
// -----------------------------------------------

export interface Attachment {
  type: "file" | "image" | "pdf" | "url";
  path?: string;
  content?: string;
  mimeType?: string;
}

export interface ModelMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCallPayload[];
  toolCallId?: string;
}

export interface ToolCallPayload {
  id: ToolCallId;
  name: string;
  input: unknown;
}

export interface ToolResultPayload {
  success: boolean;
  content: string;
  display?: ToolResultDisplayPayload;
  perf?: import("../tools/performance.js").ToolExecutionTelemetry;
  error?: ErrorPayload;
  truncated?: boolean;
  originalBytes?: number;
  returnedBytes?: number;
  budgetStrategy?: string;
  artifactPath?: string;
}

export interface ToolSchedulePayload {
  parallelGroups: ToolCallId[][];
  executionOrder: ToolCallId[];
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheTokens?: number;
}

export interface ErrorPayload {
  code?: string;
  detail?: string;
  /** The raw message of the deepest non-wrapper frame in the error chain, for client telemetry root-causing. */
  underlyingErrorMessage?: string;
  /** The detail/errorDetails/details content of the same underlying frame. */
  underlyingErrorDetail?: string;
  type: string;
  message: string;
  attribution?: ErrorAttribution;
  retryable?: boolean;
  stack?: string;
  data?: unknown;
}

/** Carries only aggregatable failure facts, no request body, credentials, URL or monitoring policy. */
export interface ErrorAttribution {
  source?: "provider" | "runtime" | "tool" | "network";
  reason?: string;
  errorPhase?: ModelApiErrorPhase;
  exceptionKind?: ModelFailureExceptionKind;
  providerId?: string;
  modelId?: string;
  providerKind?: string;
  transport?: "http" | "sse" | "websocket";
  statusCode?: number;
  providerErrorCode?: string;
  retryable?: boolean;
  /** string = this Highspeed card was used, null = explicitly unused, undefined = an old Agent never published. */
  highspeedCardId?: string | null;
  /**
   * true = this round Highspeed creation-phase or request-phase failure hit the fallback declaration, but every fallback target failed to create, and the round ends with the real error.
   * The Renderer voids the matching card from it; it no longer infers by error code, and a request-phase 3402/network-failure code is a provider error code.
   */
  highspeedFallbackUnavailable?: boolean;
}

// CollaborationMode and RiskLevel are re-exported from ports

// -----------------------------------------------
// Event Factory
// -----------------------------------------------

export function createSessionEvent<T>(
  type: SessionEventType,
  sessionId: SessionId,
  payload: T,
  options?: {
    turnId?: TurnId;
    traceId?: TraceId;
    sequenceNumber?: number;
  },
): SessionEvent {
  return {
    id: crypto.randomUUID() as EventId,
    sessionId,
    turnId: options?.turnId,
    type,
    timestamp: new Date(),
    traceId: options?.traceId ?? (crypto.randomUUID() as TraceId),
    sequenceNumber: options?.sequenceNumber ?? 0,
    payload,
  };
}

export function createModelUsageSummaryFromEvents(
  events: readonly SessionEvent[],
): ModelUsageSummary | undefined {
  const usages: ModelUsage[] = [];

  for (const event of events) {
    if (event.type === SessionEventType.ModelNetworkStatus) {
      const payload = event.payload as ModelNetworkStatusEvent;
      // Successful requests are counted by ModelComplete; only the reported usage of failed requests is added here, avoiding double counting.
      if (payload.type === "model_request_failed" && payload.usage) usages.push(payload.usage);
    }
    if (event.type !== SessionEventType.ModelComplete) continue;
    const payload = event.payload as Partial<ModelCompletePayload>;
    if (payload.usage) {
      usages.push(payload.usage as ModelUsage);
    }
  }

  return createModelUsageSummary(usages);
}

export type SessionEventPayload =
  | SessionCreatedPayload
  | SessionResumedPayload
  | SessionForkedPayload
  | WorktreeCreatedPayload
  | SessionCompactedPayload
  | SessionTitleUpdatedPayload
  | SessionModeChangedPayload
  | TurnStartedPayload
  | TurnInputReceivedPayload
  | TurnSteerQueuedPayload
  | TurnSteerDeliveryChangedPayload
  | TurnSteerDispatchChangedPayload
  | TurnSteerEditLockChangedPayload
  | TurnSteerDrainedPayload
  | TurnSteerReorderedPayload
  | QueueAutoDrainChangedPayload
  | FollowupModeChangedPayload
  | TurnSteerRejectedPayload
  | TurnSteerDiscardedPayload
  | SessionInputPromotedPayload
  | TurnCompletePayload
  | TurnErrorPayload
  | UserMessagePayload
  | AssistantMessagePayload
  | SystemMessagePayload
  | ModelRequestPayload
  | ModelSelectedPayload
  | TurnExecutionModelFallbackPayload
  | ModelStreamingPayload
  | StreamingToolLedgerPayload
  | StreamRecoveryAnchorPayload
  | StreamRecoveryStartedPayload
  | StreamRecoveryAnchorSelectedPayload
  | StreamRecoveryTailDiscardedPayload
  | StreamRecoveryRetryStartedPayload
  | StreamRecoveryBlockedPayload
  | ModelNetworkStatusPayload
  | ModelAnomalyWarningPayload
  | NetworkRequestStatusPayload
  | ModelCompletePayload
  | TargetCompletionVerificationPayload
  | ModelErrorPayload
  | ToolCallScheduledPayload
  | ToolCallStartedPayload
  | ToolCallProgressPayload
  | ToolCallResultPayload
  | ToolCallErrorPayload
  | ToolBatchCompletePayload
  | BackgroundTaskStartedPayload
  | BackgroundTaskUpdatedPayload
  | BackgroundTaskCompletedPayload
  | DynamicWorkflowRunProgressPayload
  | PermissionRequestedPayload
  | PermissionResolvedPayload
  | PermissionDeniedPayload
  | PluginUiResourceUpdatedPayload
  | PluginUiResourceListChangedPayload
  | PluginUiAppToolCallRequestedPayload
  | UserInputAutoResolutionUpdatedPayload
  | WorkspaceHookReviewRequestedPayload
  | WorkspaceHookReviewSettledPayload
  | WorkspaceHookReviewSupersededPayload
  | WorkspaceHookAdmissionUpdatedPayload
  | WorkspaceMcpAdmissionUpdatedPayload
  | HookRunLifecyclePayload
  | CompactLifecyclePayload
  | MicrocompactBoundaryEventPayload
  | CheckpointCreatedPayload
  | RewindTriggeredPayload
  | CompactBoundaryPayload;
