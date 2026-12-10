/* oxlint-disable eslint(max-lines) -- re-home product: the load-bearing task projection types are migrated together, keeping a single-file contract surface. */
// A re-home migration product (paving the way for deleting the old protocol tree).
// This file carries the key load-bearing types of the old task projection that the surviving stack still consumes: SparkTaskMeta / SparkProvider /
// SparkStreamEvent / TraceId/InputId/QueryId / SparkPersistedMessage(Part) / SparkTaskSnapshot /
// SparkPlanStep / SparkPermissionRequest and their dependency closure (including the realtime transport base types).
// forge-task-types.ts / task-realtime.ts still keep the old protocol compatibility surface, and share the core types in this file.

import type { SparkBackgroundTaskControlItem } from "./background-task-controls.js";
import type { ToolCallDisplay } from "./forge-protocol-v4/toolDisplay.js";
import type {
  SparkContextUsageBreakdownItem,
  SparkInteractionRequestOrigin,
  SparkPermissionResponse,
  SparkSessionActiveTurnKind,
} from "./forge-protocol-legacy-types.js";
import type { ErrorAttribution } from "./forge-protocol-v4/snapshot.js";

/**
 * Shared type definitions for the Spark task/session projection
 *
 * Types used across the renderer, the host process and the Spark agent service.
 */

// ---- Observability ----

/** The full-link tracing ID, used for logs and the observability chain. */
export type TraceId = string;
/** The ownership ID of each user input, used for stop/queue/terminal-state closing. */
export type InputId = string;
/** The semantic attribution ID of each real user query, used for model request headers and user-question-level observability. */
export type QueryId = string;
// ---- Spark Provider ----

/** The supported Spark agent providers; currently only glm is kept. */
export type SparkProvider = "glm";
export type SparkGlmAgentModelStateUpdateReason =
  | "session_initialized"
  | "model_changed"
  | "thought_level_changed";
export interface SparkGlmAgentModelStateOption {
  value: string;
  name: string;
}
export interface SparkGlmAgentModelStateUpdatePayload {
  version: 1;
  sessionId: string;
  reason: SparkGlmAgentModelStateUpdateReason;
  model: {
    currentValue: string;
  };
  thoughtLevel: {
    enabled: boolean;
    currentValue?: string;
    options: SparkGlmAgentModelStateOption[];
  };
  contextWindow: {
    tokens: number;
  };
}
/** The source of external history migration. Currently only Claude Code is stored, and other sources will be added here later. */
export type SparkTaskMigrationSource = "claudeCode";
export type SparkTaskGoalStatus = "active" | "paused" | "budget_limited" | "complete";
export type SparkTaskTargetChangedAction =
  | "set"
  | "status_updated"
  | "cleared"
  | "usage_accounted"
  | "run_started"
  | "run_finished"
  | "summary_updated";
export type SparkTaskTargetChangedSource = "command" | "tool" | "runtime";
export interface SparkTaskGoal {
  sessionID: string;
  targetID: string;
  objective: string;
  summaryTitle: string | null;
  status: SparkTaskGoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  activeInputId?: string | null;
  activeRunStartedAtMs?: number | null;
  activeRunLastSeenAtMs?: number | null;
  time: {
    created: number;
    updated: number;
  };
}
export interface SparkTaskGoalStats {
  /** The cumulative running seconds of a goal; from the agent's session_target or the historical turn projection. */
  timeUsedSeconds: number;
  /** The cumulative tokens of a goal; goal accounting is preferred, and the agent falls back to historical turns when needed. */
  tokensUsed: number;
  /** The goal token budget the user explicitly set; when empty, the UI may show the context window. */
  tokenBudget: number | null;
  /** The tokens already used in the current session context window. */
  contextUsed: number;
  /** The capacity of the current session context window. */
  contextWindow: number;
  /** The number of historical tool calls related to the goal. */
  toolCallCount: number;
  /** The number of goal verifier lifecycle rounds already triggered; not equal to ordinary runtime turns or the number of user continuations. */
  iterationCount: number;
}
export interface SparkGoalVerification {
  nextAction?: string | null;
  passed: boolean;
  reason: string;
}
export type SparkGoalVerificationTimelineStatus =
  | "started"
  | "completed"
  | "failed_closed"
  | "cancelled";
export interface SparkGoalVerificationTimelineMeta {
  version: 1;
  kind: "synthetic";
  type: "goal_verification";
  display: "separator";
  targetId: string;
  verificationId: string;
  status: SparkGoalVerificationTimelineStatus;
  verification?: SparkGoalVerification;
  goalIteration?: number;
  /** The verifier divider should anchor to the assistant message that finished this round's output, rather than drift by time. */
  anchorAssistantMessageId?: string;
  /** Assists in restoring the boundary semantics of the same turn; old history may lack it. */
  anchorTurnId?: string;
  startedAt?: number;
  updatedAt: number;
}
export interface SparkTodoGroup {
  id: string;
  source: "goal_iteration" | "session";
  goalIteration?: number;
  targetId?: string;
  startedAt?: number;
  updatedAt?: number;
  todos: SparkPlanStep[];
}
export interface SparkTaskGoalChangedPatch {
  action: SparkTaskTargetChangedAction;
  source: SparkTaskTargetChangedSource;
  target: SparkTaskGoal | null;
  previousTarget?: SparkTaskGoal | null;
}
// ---- Spark task mode ----

export type SparkTaskMode =
  | "default"
  | "yolo"
  | "guarded"
  | "plan"
  | "edit"
  | "acceptEdits"
  | "auto"
  | "dontAsk"
  | "bypassPermissions"
  | "autoEdit"
  | "build";

export type SparkOffPeakRunType = "init" | "resume";

/** The source attribution of a single automatic input turn; the two background business identities must not coexist. */
export type SparkBackgroundTurnAttribution =
  | { automationId: string; offPeakTaskId?: never; offPeakRunType?: never }
  | {
      offPeakTaskId: string;
      offPeakRunType?: SparkOffPeakRunType;
      automationId?: never;
    }
  | { automationId?: undefined; offPeakTaskId?: undefined; offPeakRunType?: never };
/** The runtime state of a task under the current workspace */
export type SparkTaskRuntimeStatus =
  | "idle"
  | "creating"
  | "notReady"
  | "restoring"
  | "ready"
  | "streaming"
  | "completed"
  | "failed";
/** The persisted task state, recording the result of the last prompt */
export type SparkTaskPersistStatus = "running" | "completed" | "error";
export interface SparkTaskLastError {
  attribution?: ErrorAttribution;
  code?: string;
  message: string;
  traceId?: TraceId;
  taskId?: string;
}
/**
 * The attachment types supported by the current prompt.
 * Small image files go through the agent image block; local files / large images prefer localPath, so the agent reads them by its own threshold.
 */
export interface SparkPromptImageAttachment {
  kind: "image";
  filename: string;
  mimeType: string;
  sizeBytes?: number;
  /** The agent ImageContent already carries mimeType separately, so only the pure base64 body is kept here. */
  dataBase64?: string;
  /** The real local path on desktop; a large image is no longer stuffed into the protocol body, and the agent side handles it by path. */
  localPath?: string;
}
export interface SparkPromptFileAttachment {
  kind: "file";
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /** The attachment source; clipboard-text means it was generated by dumping a long text paste to disk, and the agent should handle it only as a temporary file reference. */
  sourceKind?: "clipboard-text" | "topic-history";
  messageCount?: number;
  /** A compatibility fallback for old versions / path-less environments; the new desktop GUI no longer sends base64 for ordinary files. */
  dataBase64?: string;
  /** A small-text fallback when there is no local path; when localPath exists the agent reads it itself. */
  textContent?: string;
  localPath?: string;
}
export interface SparkPromptAudioAttachment {
  kind: "audio";
  filename: string;
  mimeType: string;
  /** The agent AudioContent already carries mimeType separately, so only the pure base64 body is kept here. */
  dataBase64?: string;
  localPath?: string;
}
/** A video attachment: small Web videos go through dataBase64, and desktop prefers localPath for zero copy. */
export interface SparkPromptVideoAttachment {
  kind: "video";
  filename: string;
  mimeType: string;
  sizeBytes?: number;
  /** The pure base64 body; mimeType is carried separately by a field. */
  dataBase64?: string;
  /** The real local path on desktop; the agent side reads by path and validates the size. */
  localPath?: string;
}
export interface SparkPromptPdfAttachment {
  kind: "pdf";
  filename: string;
  mimeType: string;
  sizeBytes?: number;
  dataBase64?: string;
  localPath?: string;
}
export type SparkPromptAttachment =
  | SparkPromptImageAttachment
  | SparkPromptAudioAttachment
  | SparkPromptVideoAttachment
  | SparkPromptPdfAttachment
  | SparkPromptFileAttachment;
// ---- Task metadata ----

export type SparkTaskInteractionAutoResolution =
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

export interface SparkTaskPendingInteraction {
  interactionId: string;
  kind: "permission" | "userInput";
  /** The lightweight tool identity delivered by sessions-index; kept compatible when an old summary lacks it. */
  toolName?: string;
  autoResolution?: SparkTaskInteractionAutoResolution;
}

export interface SparkTaskMeta {
  /** The UI taskId is kept the same as the Spark agent sessionId, for list selection, log correlation and session restore. */
  taskId: string;
  /** The session/task-level observability traceId, not used to tell apart a single user input */
  traceId: TraceId;
  /** The task title (user input or taken from the first message) */
  title: string;
  /**
   * Whether the user has manually overridden the task title.
   *
   * While running, the agent still keeps pushing auto-generated titles; the UI needs to know the current title is manually named,
   * so that updating status/target/updatedAt does not briefly wash the manual title away.
   */
  titleOverridden?: boolean;
  /** The absolute path of the associated workspace */
  workspacePath: string;
  /**
   * The stable identity of a remote workspace (authority + canonicalPath).
   *
   * When persisted only by workspacePath, "the same path on different remote hosts" is written into the same directory,
   * making the task list, snapshots and logs read each other's data. workspaceIdentity is added here to take part in isolation.
   */
  workspaceIdentity?: string;
  /**
   * The managed worktree root directory the task runs in (tasks-index `worktree_root`, docs/git/worktree.md §6.6.1).
   * Present only on worktree tasks; in that case `cwd` is inside that worktree and is not workspacePath (§2.1).
   */
  worktreeRoot?: string;
  /**
   * The task cwd (tasks-index `root_path`). Present only when it differs from workspacePath (worktree tasks);
   * interfaces that work by cwd (Git, diff, file tree, terminal, editor) must use it (§3.7).
   */
  cwd?: string;
  /** Used by the Controller/renderer task list projection; takes no part in the workspace identity or the persisted key. */
  sourceServerId?: string;
  /** The user-readable name of the Source directory; when missing, the UI falls back to sourceServerId. */
  serverDisplayName?: string;
  /** The app-owned workspace category; defaults to project, and takes no part in workspaceKey. */
  workspacePurpose?: import("./workspacePurpose.js").WorkspacePurpose;
  createdAt: number;
  updatedAt: number;
  mode: SparkTaskMode;
  model?: string;
  /**
   * The task-level reasoning effort.
   *
   * When switching effort inside an active task, if it were written only to workspace settings.json,
   * other tasks in the same workspace would be changed by mistake; if only the session were changed, the next prompt could again be
   * overridden by the workspace default pushing back. The task-local thoughtLevel is persisted separately here, and replayed onto the session before sending.
   */
  thoughtLevel?: string;
  /**
   * The epoch at which this task last confirmed alignment with the workspace runtime baseline.
   *
   * In the past, relying only on workspacePreferredModel to decide "whether to override the current task model"
   * mistook "a model switch inside a task under the same supplier" for a global convergence, and other tasks were changed by mistake.
   * The runtimeEpoch is recorded here to tell "the task keeps its own model" from "the runtime baseline really changed and needs convergence".
   */
  runtimeEpoch?: number;
  /** The agent provider used when this task was created; when omitted it is treated as "glm" (old data compatibility) */
  provider?: SparkProvider;
  /** The migration source; empty for an ordinary new task, used to recognize a Claude Code native history import. */
  migrationSource?: SparkTaskMigrationSource;
  /**
   * The cron identity marker: which automation this session belongs to.
   *
   * The cron identity must be defined on the shared SparkTaskMeta, for the persistence layer, the V4 UI and the service contract
   * to use together, avoiding a field that is persisted but cannot be accessed through the type contract.
   */
  cronAutomationId?: string;
  /**
   * The off-peak task identity marker: which off-peak task this session/phantom row belongs to.
   * It is a sibling marker of cronAutomationId (off-peak does not reuse the cron marker); the row id = the sessionId
   * pre-allocated at creation, and the marker stays constant from creation to running, for the moon icon and system group ownership.
   */
  offPeakTaskId?: string;
  /** A fork product keeps the source taskId, for the UI's localized title fallback and later tracing. */
  forkedFromTaskId?: string;
  /** An unread task records the time it was last marked / became unread, to keep the blue dot state across restarts. */
  unreadAt?: number;
  /** The persisted task state, recording the result of the last prompt */
  status?: SparkTaskPersistStatus;
  /** The head-of-queue blocking interaction summary provided by sessions-index, for background tasks that are not open to render the sidebar state. */
  pendingInteraction?: SparkTaskPendingInteraction;
  /**
   * The displayable reason of the last failure.
   *
   * When phone remote control is disconnected, the realtime task_error may not be delivered; on recovery only meta.status=error is seen,
   * but the error body cannot be obtained, and the user would think the send did not trigger. The failure reason is persisted together with the task meta here.
   */
  lastError?: SparkTaskLastError;
  /** The task-level history repair state, to avoid re-running one-time migration logic when reading a snapshot. */
  repairState?: SparkTaskRepairState;
  /** The task-level file change summary, used only for list/title display, and real rollback still follows fileChanges */
  changeSummary?: SparkTaskChangeSummary;
  /** The forge-cli /goal session goal; null means it was explicitly cleared. */
  target?: SparkTaskGoal | null;
}
export interface SparkTaskRepairState {
  /** The repair version in which Claude native logs backfill the assistant body of a historical snapshot. */
  claudeNativeSnapshotAssistantContentVersion?: number;
  /** The repair version in which Codex native logs backfill the sub-agent tool blocks of a historical snapshot. */
  codexNativeSnapshotSubagentToolsVersion?: number;
}
export interface SparkTaskChangeSummary {
  /** The number of unique files involved in the whole task */
  fileCount: number;
  /** The added line count aggregated by final file results */
  added: number;
  /** The deleted line count aggregated by final file results */
  removed: number;
  /** The summary of files involved in the task */
  files: SparkTaskChangedFileSummary[];
}
export interface SparkTaskChangedFileSummary {
  path: string;
  added: number;
  removed: number;
  /** The total number of times this file was written within the same task */
  writeCount: number;
  /** In which round the last write happened, which a later rollback button can reuse directly */
  lastTurnIndex: number;
}
// ---- Spark config and command types ----

/** The UI projection of Spark configOptions (extracted from the session/new response) */
export interface SparkConfigOption {
  id: string;
  name: string;
  description?: string;
  /** mode | model | thought_level | custom */
  category?: string;
  type: "select" | "boolean";
  currentValue: string | boolean;
  /** The list of options when type === "select" */
  options?: SparkConfigSelectValue[];
}
export interface SparkConfigSelectValue {
  value: string;
  name: string;
  description?: string;
  /** The value source: the native model list or an item injected on the session side (for UI de-duplication and display control) */
  origin?: "native" | "injected";
  /** The id of the provider/group a model option belongs to, for provider -> model grouped selection */
  modelProviderId?: string;
  /** The display name of the provider/group a model option belongs to */
  modelProviderName?: string;
  /** Missing means the capability is unknown; an empty array means it is known that there are no selectable reasoning levels */
  modelThoughtLevels?: string[];
  /** The default reasoning level declared by the model catalog, which does not mean the user explicitly chose it */
  modelDefaultThoughtLevel?: string;
}
export interface SparkSlashCommand {
  name: string;
  description: string;
  inputHint?: string;
  /** The command source; the old protocol may leave it empty, and the client should treat it as builtin for compatibility. */
  source?: "builtin" | "custom";
}
export interface SparkTaskModeInfo {
  id: string;
  name: string;
  description?: string;
}
// ---- Spark streaming events (Host -> Renderer) ----

export type TaskStreamMirrorableEvent = (
  | SparkAgentMessageChunk
  | SparkAgentThoughtChunk
  | SparkToolCall
  | SparkToolCallUpdate
  | SparkPlan
  | SparkPermissionRequest
  | SparkTaskPermissionResponse
  | SparkElicitationRequest
  | SparkElicitationResponse
  | SparkTaskComplete
  | SparkTaskRunStarted
  | SparkTaskWarning
  | SparkTaskError
  | SparkConfigOptionUpdate
  | SparkAvailableCommandsUpdate
  | SparkModeUpdate
  | SparkSessionInfoUpdate
  | SparkGoalVerificationUpdate
  | SparkTaskTokenUsageDelta
  | SparkTaskNetworkDebugStatus
  | SparkUsageUpdate
  | SparkBackgroundTaskControlItemsUpdate
) & { inputId?: InputId };
export type SparkStreamEvent = (
  | TaskStreamMirrorableEvent
  | SparkGlmAgentModelStateUpdate
  | SparkGoalIterationStarted
  | SparkTurnSteerQueued
  | SparkTurnSteerStatus
  | TaskStreamMirrorBatch
  | SparkTaskSnapshotUpdated
) & { inputId?: InputId };
export type SparkTurnSteerSource = "plan_approval_feedback" | "workflow_refine_feedback";
export type SparkTurnSteerCommandKind = "sendText" | "sendGoalCommand" | "compact";
export interface SparkTurnSteerQueued {
  type: "turn_steer_queued";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  queryId?: QueryId;
  pendingInputId: string;
  messageId?: string;
  commandKind?: SparkTurnSteerCommandKind;
  source?: SparkTurnSteerSource;
  targetTurnId?: string;
  content: string;
  raw?: unknown;
}
export interface SparkTurnSteerStatus {
  type: "turn_steer_status";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  queryIds?: QueryId[];
  status: "drained" | "discarded" | "rejected";
  pendingInputIds?: string[];
  injectedMessageIds?: string[];
  targetTurnId?: string;
  reason?: string;
  raw?: unknown;
}
export interface SparkAgentMessageChunk {
  type: "agent_message_chunk";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  /** The parent toolCallId; null means the main agent body. */
  parentToolUseId?: string | null;
  /** The agent messageId; Spark synthetic timeline messages use it for upsert. */
  messageId?: string;
  content: string;
  forgeTimeline?: SparkTimelineMeta;
}
export interface SparkAgentThoughtChunk {
  type: "agent_thought_chunk";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  /** The parent toolCallId; null means the main agent thinking. */
  parentToolUseId?: string | null;
  content: string;
}
export type SparkTimelineStatus =
  | "started"
  | "retrying"
  | "skipped"
  | "completed"
  | "failed"
  | "interrupted";
export type SparkTimelineTrigger = "manual" | "auto" | "reactive" | "partial" | "session_memory";
export type SparkContextCompactionTimelinePhase =
  | "standalone_turn"
  | "pre_request"
  | "mid_turn"
  | "reactive";
export type SparkTimelineMeta =
  | SparkContextCompactionTimelineMeta
  | SparkGoalVerificationTimelineMeta
  | SparkSessionForkTimelineMeta;
export interface SparkContextCompactionTimelineMeta {
  version: 1;
  kind: "synthetic";
  type: "context_compaction";
  operationId: string;
  status: SparkTimelineStatus;
  trigger: SparkTimelineTrigger;
  display: "separator";
  /**
   * `/compact` first renders an optimistic banner locally, and the agent lifecycle event arrives later.
   * The inputId merges the two, so the same compaction does not first show "compacting" and then append an extra "compacted".
   */
  inputId?: InputId;
  /** After a failure, a retry needs to keep the `/compact ...` command the user originally typed. */
  command?: string;
  replace?: boolean;
  reason?: string;
  boundaryId?: string;
  summaryMessageId?: string;
  preCompactTokenCount?: number;
  postCompactTokenCount?: number;
  truePostCompactTokenCount?: number;
  attempt?: number;
  maxAttempts?: number;
  /** The compact phase tells real compaction boundaries such as mid_turn / pre_request apart, so the UI and e2e do not have to guess from the wording. */
  phase?: SparkContextCompactionTimelinePhase;
  startedAt?: number;
  endedAt?: number;
}
export interface SparkSessionForkTimelineMeta {
  version: 1;
  kind: "synthetic";
  type: "session_fork";
  display: "separator";
  parentSessionId: string;
  targetMessageId: string;
  /** A pure-conversation fork has no workspace checkpoint; the UI jumping back to the parent message depends only on targetMessageId. */
  targetCheckpointId?: string;
  restoredFileCount?: number;
}
export interface SparkToolCall {
  type: "tool_call";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  toolId: string;
  /** The parent toolCallId; null means a tool call started directly by the main agent. */
  parentToolUseId?: string | null;
  input: unknown;
  /** The fixed Spark tool name; the new field separates the tool identity from the historical kind classification. */
  toolName?: string;
  /** Compatible with the historical classification; the current Spark stream usually equals toolName. */
  kind: string;
  /** The agent ToolCall.title, a human-readable title describing the current tool action */
  title: string;
  /** The raw agent ToolCall payload; when debugging protocol fields, this is the reference */
  raw: unknown;
  pluginMetadata?: { pluginId: string; component: "mcp" };
  /** Skill resolved metadata; used only for telemetry attribution. */
  skillMetadata?: {
    name?: string;
    qualifiedName?: string;
    pluginId?: string;
    source?: "agents" | "forge" | "bundled" | "plugin" | "remote";
  };
}
export interface SparkToolCallUpdate {
  type: "tool_call_update";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  toolId: string;
  /** The parent toolCallId; null means a tool call started directly by the main agent. */
  parentToolUseId?: string | null;
  status: "pending" | "in_progress" | "completed" | "failed" | "denied" | "stopped";
  /**
   * The agent ToolCallUpdate.title, optional; if the agent did not update the title, it may be empty here.
   */
  title?: string;
  /** The fixed Spark tool name; a ToolCallResult may carry only toolId, and the service layer fills it in from the earlier call cache. */
  toolName?: string;
  /** Compatible with the historical classification; the current Spark stream usually equals toolName. */
  kind?: string;
  input?: unknown;
  content?: unknown;
  error?: string;
  /** The error code of the tool's terminal state (CLI ErrorPayload.code ?? type); used only for telemetry normalization, not displayed. */
  errorCode?: string;
  /** The raw agent ToolCallUpdate payload; when debugging protocol fields, this is the reference */
  raw: unknown;
  pluginMetadata?: { pluginId: string; component: "mcp" };
  /** Skill resolved metadata; used only for telemetry attribution. */
  skillMetadata?: {
    name?: string;
    qualifiedName?: string;
    pluginId?: string;
    source?: "agents" | "forge" | "bundled" | "plugin" | "remote";
  };
}
export interface SparkPlan {
  type: "plan";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  steps: SparkPlanStep[];
}
export interface SparkPlanStep {
  id: string;
  title: string;
  status: "pending" | "in_progress" | "completed";
}
export interface SparkPermissionRequest {
  type: "permission_request";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  requestId: string;
  description: string;
  kind: string;
  title?: string;
  options: SparkPermissionOption[];
  /** Whether V4 permission allows attaching user feedback on Deny. */
  freeText?: boolean;
  origin?: SparkInteractionRequestOrigin;
  /**
   * The confirmation preview self-reported by the tool, reusing the display projection of the tool call row (the same bounded shape).
   * Missing = a plain-text ask (the legacy v3 path explicitly strips this field).
   */
  display?: ToolCallDisplay;
  /** The raw agent RequestPermissionRequest.toolCall payload */
  raw: unknown;
}
export interface SparkTaskPermissionResponse {
  type: "permission_response";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  requestId: string;
  optionId: string;
  response: SparkPermissionResponse;
}
export interface SparkPermissionOption {
  optionId: string;
  kind: string;
  name: string;
  description?: string;
  response: SparkPermissionResponse;
}
/** The Spark Elicitation request event, for tools such as AskUserQuestion that need user interaction */
export interface SparkElicitationRequest {
  type: "elicitation_request";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  requestId: string;
  message: string;
  header?: string;
  options: SparkElicitationOption[];
  multiSelect?: boolean;
  /** The multi-question structure of AskUserQuestion; when present, the UI collects all answers at once in tabs. */
  questions?: SparkElicitationQuestion[];
  /** The current question number synced over the remote control link, to keep AskUserQuestion progress across devices. */
  currentQuestionIndex?: number;
  /** The draft answers synced over the remote control link, keyed answer_0 / answer_1. */
  answerDrafts?: Record<string, string[]>;
  origin?: SparkInteractionRequestOrigin;
  /** The raw ElicitationSchema payload */
  schema?: unknown;
}
/** A single Spark Elicitation question */
export interface SparkElicitationQuestion {
  question: string;
  header: string;
  options: SparkElicitationOption[];
  multiSelect?: boolean;
}
/** A Spark Elicitation option */
export interface SparkElicitationOption {
  value: string;
  label: string;
  description?: string;
}
/** The Spark Elicitation response event */
export interface SparkElicitationResponse {
  type: "elicitation_response";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  requestId: string;
  action: "accept" | "decline" | "cancel";
  content?: Record<string, unknown>;
}
export interface SparkTaskComplete {
  type: "task_complete";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  stopReason: string;
  usage?: SparkUsage;
}
export interface SparkTaskRunStarted {
  inputOrigin?: "desktop" | "mobile";
  type: "task_run_started";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  turnId?: string;
  startedAt: number;
}
export interface SparkGoalIterationStarted {
  type: "goal_iteration_started";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  turnId?: string;
  targetId?: string;
  startedAt: number;
}
export interface SparkTaskError {
  type: "task_error";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  error: string;
  code?: string;
  detail?: string;
  attribution?: ErrorAttribution;
}
export interface SparkTaskWarning {
  type: "task_warning";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  warning: string;
  code?: string;
  detail?: string;
}
export interface SparkUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** The number of tokens spent on reasoning/thinking; aligned with the agent `thoughtTokens`. */
  reasoningTokens?: number;
  /** The number of input tokens that hit the cache */
  cachedInputTokens?: number;
  /** The number of input tokens written to the cache */
  cachedWriteInputTokens?: number;
}
export interface SparkContextCacheUsage {
  /** The input token count of the latest main turn reported by the provider. */
  inputTokens: number;
  /** The cache-hit token count of the latest main turn reported by the provider. */
  cacheReadTokens: number;
  /** The cache-write token count of the latest main turn reported by the provider. */
  cacheWriteTokens: number;
  /** The cache hit rate of the latest main-turn provider usage; null when unknown. */
  latestHitRate?: number | null;
  /** The number of main-turn requests that take part in the cumulative average. */
  hitRateRequestCount?: number;
  /** The total input tokens of the main turns that take part in the cumulative average. */
  totalInputTokens?: number;
  /** The total cache read tokens of the main turns that take part in the cumulative average. */
  totalCacheReadTokens?: number;
  /** The total cache write tokens of the main turns that take part in the cumulative average. */
  totalCacheWriteTokens?: number;
  /** The cumulative average main-turn cache hit rate that the agent normalizes and returns to the app; null when unknown. */
  hitRate: number | null;
}
/** The task cumulative token increment the agent pushes after each model request completes. */
export interface SparkTaskTokenUsageDelta {
  type: "task_token_usage_delta";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  queryId?: QueryId;
  /** A stable dedup key, usually from the Spark Protocol eventId. */
  eventKey: string;
  eventId?: string;
  querySource?: string;
  usage: SparkUsage;
}
export type SparkTaskNetworkDebugStatusType =
  | "model_request_started"
  | "model_request_completed"
  | "model_request_failed"
  | "model_retry_scheduled"
  | "model_stream_stalled";
/** An agent model network status debug event; carries only metadata and redacted headers, not the response body/data. */
export interface SparkTaskNetworkDebugStatus {
  type: "task_network_debug_status";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  queryId?: QueryId;
  eventKey: string;
  eventId?: string;
  statusType: SparkTaskNetworkDebugStatusType;
  requestId?: string;
  providerId?: string;
  modelId?: string;
  providerKind?: string;
  transport?: string;
  baseURL?: string;
  querySource?: string;
  attempt?: number;
  maxAttempts?: number;
  nextAttempt?: number;
  retryable?: boolean;
  statusCode?: number;
  durationMs?: number;
  delayMs?: number;
  idleMs?: number;
  timeoutMs?: number;
  reason?: string;
  message?: string;
  timestamp?: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  requestHeaderCount: number;
  responseHeaderCount: number;
}
// ---- New streaming event types ----

/** The agent proactively pushes a config change (such as a rate limit downgrading the model, or a linked mode change) */
export interface SparkConfigOptionUpdate {
  type: "config_option_update";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  configOptions: SparkConfigOption[];
}
/** Specific to the forge-cli/GLM agent: after a model change, syncs the thinking level options and the context window. */
export interface SparkGlmAgentModelStateUpdate extends SparkGlmAgentModelStateUpdatePayload {
  type: "glm_agent_model_state_update";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
}
/** The agent pushes the list of available slash commands */
export interface SparkAvailableCommandsUpdate {
  type: "available_commands_update";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  commands: SparkSlashCommand[];
}
/** The agent pushes a mode change (such as automatically switching from architect to code) */
export interface SparkModeUpdate {
  type: "mode_update";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  currentModeId: string;
  availableModes: SparkTaskModeInfo[];
}
/** A temporary state when the agent API hits a retryable error; used only for the in-memory UI, not written to task persistence. 
 * attempt means the "which retry" currently in progress, starting from 1, not the total number of attempts.
 */
export interface SparkApiRetryStatus {
  kind: "api_retry";
  attempt: number;
  maxRetries: number;
  retryDelayMs: number;
  errorStatus: number | null;
  error: string;
}
/** The agent pushes meta information updates such as the session title */
export interface SparkSessionInfoUpdate {
  type: "session_info_update";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  title?: string | null;
  /**
   * An optional patch of the API retry state.
   *
   * `undefined` means this session_info_update did not touch this field;
   * `null` means explicitly clearing the retry state;
   * an object means entering/updating a retry.
   */
  apiRetry?: SparkApiRetryStatus | null;
  /**
   * A /goal state patch that forge-cli projects through the compatible session_info_update._meta.forge.target.
   * `undefined` means this time there is no target change; `target: null` means clear.
   */
  target?: SparkTaskGoalChangedPatch;
}
export interface SparkGoalVerificationUpdate {
  type: "goal_verification_update";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  verification: SparkGoalVerification;
}
/** The agent pushes real-time context window usage */
export interface SparkUsageUpdate {
  type: "usage_update";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  /** The total size of the context window (in tokens) */
  size: number;
  /** The number of tokens currently used */
  used: number;
  /** The cumulative cost */
  cost?: { amount: number; currency: string } | null;
  /** The cache hit information exposed by the current main-turn provider usage. */
  cache?: SparkContextCacheUsage;
  /** The context character count the agent estimates by source, for the UI to show proportions; not a token ledger. */
  breakdown?: SparkContextUsageBreakdownItem[];
}
/** The background task control item reported by the agent runtime; it only represents the current host in-memory state and is not written to the session file. */
export interface SparkBackgroundTaskControlItemsUpdate {
  type: "background_bash_jobs_update";
  taskId: string;
  traceId: TraceId;
  inputId?: InputId;
  jobs: SparkBackgroundTaskControlItem[];
}
/** Notifies the UI to re-pull the snapshot after residual data is flushed, ensuring late streaming data can be rendered */
export interface SparkTaskSnapshotUpdated {
  type: "task_snapshot_updated";
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceKey: string;
  taskId: string;
  traceId: TraceId;
  reason?: TaskRealtimeReason;
  eventId?: string;
  runId?: string;
  streamWatermark?: TaskStreamWatermark;
}
export type SparkTaskClientMode = "desktop-continuous" | "web-remote-replayable";
export type SparkTaskRuntimeCommandStatus = "accepted" | "running" | "failed";
export interface SparkTaskRuntimeCommandBase {
  commandId: string;
  taskId: string;
  traceId: TraceId;
  queryId?: QueryId;
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceKey: string;
  status: SparkTaskRuntimeCommandStatus;
  createdAt: number;
  updatedAt: number;
  clientId?: string;
  clientLabel?: string;
  error?: string;
}
export interface SparkTaskSendPromptCommand extends SparkTaskRuntimeCommandBase {
  type: "send_prompt";
  content: string;
  attachments?: SparkPromptAttachment[];
  /** A host command dispatched by a scheduled task must keep the automation context, to avoid re-exposing CronCreate after the queue drains. */
  automationId?: string;
}
export type SparkTaskRuntimeCommand = SparkTaskSendPromptCommand;
export interface TaskStreamMirrorBatch {
  type: "task_stream_mirror_batch";
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceKey: string;
  taskId: string;
  traceId: TraceId;
  runId: string;
  ownerClientId?: string;
  ownerDeviceLabel?: string;
  batchSeq: number;
  fromSeq: number;
  toSeq: number;
  ops: TaskStreamMirrorOp[];
  terminal: boolean;
}
// ---- Persistence format ----

export interface SparkSessionFile {
  meta: SparkTaskMeta;
  messages: SparkPersistedMessage[];
  /** File change records, stored by turn */
  fileChanges?: SparkPersistedFileChange[];
  /** Git checkpoint meta information, stored by turn, used only for undo orchestration */
  turnCheckpoints?: SparkPersistedTurnCheckpoint[];
}
export interface SparkSessionRuntimeSnapshot {
  pendingPermissions?: SparkPermissionRequest[];
  pendingElicitations?: SparkElicitationRequest[];
  /** The active turn type of the current session; lets the UI tell ordinary streaming from the compact maintenance state. */
  activeTurnKind?: SparkSessionActiveTurnKind;
  /** The agent API network retry is a runtime hint, restored only with the snapshot, and not written to the session JSON. */
  apiRetry?: SparkApiRetryStatus | null;
  /** The context window usage in the Spark Protocol projection, used to restore the bottom-right context meter of the old task UI. */
  contextUsage?: {
    used: number;
    size: number;
    cost?: { amount: number; currency: string } | null;
    cache?: SparkContextCacheUsage;
    breakdown?: SparkContextUsageBreakdownItem[];
  };
  streamWatermark?: TaskStreamWatermark;
  pendingCommands?: SparkTaskRuntimeCommand[];
  /**
   * The restored state mapped from the persistent todos in the agent session store.
   * The UI only consumes it to restore the todo panel, and does not write the field back to the old session JSON.
   */
  plan?: SparkPlanStep[] | null;
  /**
   * The runtime projection of the goal summary; computed on the fly from the agent DB / message tool parts, not written to task-index.
   */
  goalStats?: SparkTaskGoalStats | null;
  goalVerifications?: SparkGoalVerification[] | null;
  goalVerificationTimeline?: SparkGoalVerificationTimelineMeta[] | null;
  /**
   * The grouped todos projected from the session history TodoWrite; used to restore the display, not as the authoritative todo store.
   */
  todoGroups?: SparkTodoGroup[] | null;
  /** A compatibility field: carries the host/runtime running background task control, can be restored with the snapshot, but is not persisted to the session JSON. */
  backgroundBashJobs?: SparkBackgroundTaskControlItem[];
}
export interface SparkTaskSnapshotHistory {
  /** Whether the response-state history window trimmed earlier messages; returned only by getTaskSnapshot, not written to the session JSON. */
  truncatedBefore: boolean;
  /** The total number of visible messages before trimming, for the UI to judge whether earlier history can still be pulled. */
  totalMessages: number;
}
export type SparkTaskSnapshot = SparkSessionFile & {
  /** A non-persistent runtime state, assembled and returned only by getTaskSnapshot, and forbidden to be written to the session JSON. */
  runtime?: SparkSessionRuntimeSnapshot;
  /** Non-persistent history window metadata, describing only whether this snapshot response is a tail window. */
  history?: SparkTaskSnapshotHistory;
  /** The visible command list returned by agent/app communication; used to restore the `/` panel, not written to the session JSON. */
  slashCommands?: SparkSlashCommand[];
  /** The UI config projected from session settings; returned only with the snapshot, not written to the session JSON. */
  configOptions?: SparkConfigOption[];
};
export type SparkTurnFileState = "applied" | "reverted";
/** The persisted per-turn file changes */
export interface SparkPersistedFileChange {
  turnIndex: number;
  snapshots: SparkPersistedFileSnapshot[];
  /** Whether this turn's file changes are still applied to the workspace */
  fileState?: SparkTurnFileState;
}
/** The persisted per-turn file checkpoint meta information */
export interface SparkPersistedTurnCheckpoint {
  turnIndex: number;
  /** The file state checkpoint before the turn started */
  baseFileCheckpointId: string;
  /** The file state checkpoint after the turn ended; may be empty when unfinished */
  resultFileCheckpointId?: string;
}
/** A persisted file snapshot */
export interface SparkPersistedFileSnapshot {
  path: string;
  beforeContent: string | null;
  afterContent: string;
  writeCount: number;
  /** For the response-state snapshot only: means the file snapshot body was trimmed by the first-screen budget, and the full content can be pulled by ref. */
  contentRefs?: SparkTaskSnapshotFileContentRef[];
}
/** An element of the persisted message parts, recording the interleaved order of content / thought / tool-call. 
 *  When restoring history, it is used to rebuild the UI-side parts array, avoiding all text piling up on top and the tool calls sinking to the bottom.*/
export type SparkPersistedMessagePart =
  | { type: "content"; content: string }
  | { type: "thought"; content: string }
  | { type: "tool-call"; toolIndex: number };
export type SparkAssistantMessageFeedback = "like" | "dislike";
export type SparkAssistantCheckpointState = "partial";
export type SparkAssistantCheckpointReason = "tool_completed" | "part_boundary" | "periodic";
export interface SparkPersistedMessage {
  /** The raw protocol-side messageId; keeps the timeline divider with the same identity between real-time messages and snapshot restore. */
  id?: string;
  /** The set of original messageIds kept after the projection merges assistants, so the timeline anchor can still hit the merged child messages. */
  mergedMessageIds?: string[];
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  /** The legacy goal display iteration the assistant belongs to; used only for the UI history-area status line, and takes no part in verifier round judgement. */
  goalIteration?: number;
  /** The model the message was sent under; when old data lacks it, the reading side falls back to task.meta.model. */
  model?: string;
  /** A snapshot of the plain-text character count; token estimates all convert with a constant divisor, so they can be recomputed if the basis changes later. */
  characterCount?: number;
  /** The final duration of the assistant history area; written to disk only after the turn ends, so history restore need not infer it from timestamps and distort the duration. */
  durationMs?: number;
  /** Whether the assistant ended by a user stop or an abnormal interruption; used to suppress promotion in the latest reply area. */
  interrupted?: boolean;
  /** The user's local feedback on an assistant reply; used only for Spark display/statistics, and not injected into the Agent context. */
  feedback?: SparkAssistantMessageFeedback;
  attachments?: SparkPromptAttachment[];
  tools?: SparkPersistedToolCall[];
  thought?: string;
  /** The interleaved order of the message parts, used on history restore to keep the original arrangement of content and tool-call */
  parts?: SparkPersistedMessagePart[];
  /** A snapshot of the assistant while running; used to restore to the latest parts boundary after a crash/restart, and does not mean this turn finished naturally. */
  checkpointState?: SparkAssistantCheckpointState;
  checkpointReason?: SparkAssistantCheckpointReason;
  checkpointUpdatedAt?: number;
  /** The conversation turn the message belongs to, used to link the per-turn file change summary and rollback */
  turnIndex?: number;
  /** For the response-state snapshot only: means a large field was trimmed by the first-screen budget, and the full body can be pulled by ref. */
  bodyRefs?: SparkTaskSnapshotBodyRef[];
  /** For the response-state snapshot only: the slice info when tools were trimmed by count, usable to pull more tool calls. */
  toolSlice?: SparkTaskSnapshotToolSlice;
  /** The synthetic divider metadata (context_compaction / session_fork), restored with the snapshot for the UI to render the divider bar. */
  syntheticTimeline?: SparkTimelineMeta;
}
export type SparkTaskSnapshotBodyField = "content" | "thought";
export interface SparkTaskSnapshotBodyRef {
  field: SparkTaskSnapshotBodyField;
  refId: string;
  hash: string;
  fullBytes: number;
  previewBytes: number;
}
export type SparkTaskSnapshotToolField = "input" | "output" | "raw";
export type SparkTaskSnapshotFileContentField = "beforeContent" | "afterContent";
export interface SparkTaskSnapshotToolFieldRef {
  field: SparkTaskSnapshotToolField;
  refId: string;
  hash: string;
  fullBytes: number;
  previewBytes: number;
}
export interface SparkTaskSnapshotFileContentRef {
  field: SparkTaskSnapshotFileContentField;
  refId: string;
  hash: string;
  fullBytes: number;
  previewBytes: number;
}
export interface SparkTaskSnapshotToolSlice {
  persistedMessageIndex: number;
  totalTools: number;
  startToolIndex: number;
  endToolIndexExclusive: number;
}
export interface SparkPersistedToolCall {
  /** The fixed Spark tool name; old snapshots may have put the title here, so the reading side must stay compatible. */
  toolName?: string;
  title?: string;
  kind?: string;
  status?: "completed" | "failed" | "denied" | "stopped";
  input: unknown;
  output?: unknown;
  error?: string;
  raw?: unknown;
  /** For the response-state snapshot only: means a large tool field was trimmed by the first-screen budget, and the full content can be pulled by ref. */
  snapshotRefs?: SparkTaskSnapshotToolFieldRef[];
}
export type TaskRealtimeReason =
  | "task_created"
  | "user_message_saved"
  | "assistant_message_saved"
  | "task_status_changed"
  | "task_meta_changed"
  // Pure config changes such as a model switch used to be broadcast mixed into task_meta_changed, and the UI could not tell
  // "ownership-related meta changes (rename/unread)" from "config changes unrelated to list ownership",
  // so every model switch triggered a global membership re-pull plus a whole-table refresh. A separate reason lets the policy layer downgrade precisely.
  | "task_model_changed"
  // Title updates (writing the title on the first message / auto title generation after closing) are likewise unrelated to ownership and high frequency,
  // and mixing them into task_meta_changed would make every send/closing trigger a global membership re-pull.
  | "task_title_changed"
  | "task_pinned"
  | "task_unpinned"
  | "task_archived"
  | "task_unarchived"
  | "task_deleted"
  | "stream_mirror_gap"
  | "stream_mirror_owner_lost";
export interface TaskStreamMirrorUserMessageOp {
  kind: "user_message";
  messageId: string;
  content: string;
  attachments?: SparkPromptAttachment[];
  timestamp: number;
}
export interface TaskStreamMirrorStreamEventOp {
  kind: "stream_event";
  event: TaskStreamMirrorableEvent;
}
export type TaskStreamMirrorOp =
  | (TaskStreamMirrorUserMessageOp & { seq: number })
  | (TaskStreamMirrorStreamEventOp & { seq: number });
export interface TaskStreamWatermark {
  runId: string;
  opSeq: number;
}
