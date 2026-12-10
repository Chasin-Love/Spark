import type {
  V4SessionDeletionPreview,
  V4SessionDeletionPreviewBatchResult,
  V4SessionDeletionResult,
} from "@spark/shared/forge-protocol-v4";
/* eslint-disable max-lines -- the Spark task wrapper service interface centrally carries the app/runtime API; splitting it up would make the replacement phase harder to track. */
import type { Event } from "@spark/rpc";
import { ServiceChannels } from "@spark/shared";
import type { CommandAck, CommandPayloadMap } from "@spark/shared/forge-protocol-v4";
import { createServiceDescriptor } from "#src/descriptors.js";
import type {
  SparkImportSessionsResult,
  SparkImportableSessionCandidate,
  SparkSessionCompactResult,
  SparkSessionGoalAction,
  SparkSessionGoalResult,
  SparkCodexConnectivityCheckResult,
  SparkSwitchAgentResult,
  SparkSyncTaskSessionBindingResult,
  SparkTaskCreateResult,
  SparkTaskMeta,
  SparkStreamEvent,
  SparkTaskMode,
  SparkConfigOption,
  SparkError,
  SparkAssistantMessageFeedback,
  SparkPromptAttachment,
  SparkProvider,
  SparkWorkspaceEvent,
  TraceId,
  SparkSessionFile,
  SparkAgentMcpServer,
  SparkTaskSnapshot,
  SparkTaskSnapshotBody,
  SparkTaskSnapshotToolCallsSlice,
  SparkTaskSnapshotRefContent,
  SparkEnqueueTaskCommandResult,
  SparkCancelTaskCommandResult,
  SparkTaskClientMode,
  SparkTaskTokenUsageResult,
  SparkPermissionResponse,
  ModelSelection,
  SparkBackgroundTurnAttribution,
  SparkAutomationBotDeliveryTarget,
} from "@spark/shared";
import type {
  SessionMessageDeliveryResult,
  SessionMessageSendRequested,
} from "#src/session/sessionMailbox.js";
import type {
  SparkTaskListQuery,
  SparkTaskListResult,
  SparkTaskListSortBy,
  SparkTaskListWorkspaceScope,
  SparkWorkspaceEventSubscriptionParams,
} from "#src/session/sparkTaskListTypes.js";

export interface SparkTaskSnapshotWithEtagResult {
  snapshot: SparkTaskSnapshot | null;
  etag?: string;
  notModified?: boolean;
}

/** Fixed archive-delete set of the same workspace; each deduplicated target belongs to exactly one result. */
export interface SparkArchivedTaskDeletionResult {
  deletedTaskIds: string[];
  skippedTaskIds: string[];
  failedTaskIds: string[];
}

/** Spark: one entry of the "Recently deleted" screen (a trash export written by Delete). */
export interface SparkTrashedTask {
  fileName: string;
  exportedAt: string;
  taskId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  title: string;
  messageCount: number | null;
  /** deleted = can be restored; restored = already back in the list; purged = data permanently erased. */
  status: "deleted" | "restored" | "purged";
}

export interface SparkRestoreTrashedTaskResult {
  status: "restored" | "not-restorable";
  taskId: string;
  reason?: "missing-backup" | "purged" | "not-deleted" | "unavailable";
}

/** A message content fragment appearing in one model request (text / tool call / tool result / other raw structure). */
export type SparkModelTrajectoryContentPart =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool-call"; toolCallId?: string; toolName: string; input?: unknown }
  | { kind: "tool-result"; toolCallId?: string; toolName?: string; output?: unknown }
  | { kind: "image"; mediaType?: string }
  | { kind: "unknown"; raw: unknown };

/** A single conversation message (system / user / assistant / tool). */
export interface SparkModelTrajectoryMessage {
  role: string;
  parts: SparkModelTrajectoryContentPart[];
}

/** Normalized token usage from a model_io record. */
export interface SparkModelTrajectoryUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  reasoningTokens?: number;
}

export type SparkModelTrajectoryCallSourceKind =
  | "main"
  | "sidecar"
  | "subagent"
  | "compact"
  | "unknown";

export interface SparkModelTrajectoryCallSource {
  kind: SparkModelTrajectoryCallSourceKind;
  querySource?: string;
}

/**
 * One model call (one model_io record). A trace consists of multiple calls in time order.
 * request.messages is the full context sent to the model in that request (grows with turns),
 * response is the new content the model produced in this call.
 */
export interface SparkModelTrajectoryRecord {
  requestId: string;
  attempt: number;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  turnId?: string;
  traceId?: string;
  callSource?: SparkModelTrajectoryCallSource;
  model: {
    modelId?: string;
    providerId?: string;
    role?: string;
    source?: string;
  };
  request: {
    messages: SparkModelTrajectoryMessage[];
    toolNames: string[];
  };
  response?: {
    finishReason?: string;
    text?: string;
    reasoningText?: string;
    toolCalls: SparkModelTrajectoryContentPart[];
    usage?: SparkModelTrajectoryUsage;
    responseId?: string;
    modelId?: string;
  };
  error?: {
    name: string;
    message: string;
    stack?: string;
  };
}

/** Complete model-call trace of a task/session. */
export interface SparkModelTrajectory {
  taskId: string;
  /** Whether the runtime supports reading model-io traces (only Spark Agent persists model-io). */
  available: boolean;
  records: SparkModelTrajectoryRecord[];
  /** Absolute path of the matched source file, for troubleshooting. */
  sourceFiles: string[];
  /** Whether truncated due to the cap (only the most recent N are kept). */
  truncated: boolean;
}

export type {
  SparkTaskListKind,
  SparkTaskListQuery,
  SparkTaskListResult,
  SparkTaskListSortBy,
  SparkTaskListWorkspaceScope,
  SparkWorkspaceEventSubscriptionParams,
} from "#src/session/sparkTaskListTypes.js";

/** Terminal result of one task input turn, for background dispatch (scheduled tasks) to write back the run result. */
export interface SparkTaskTerminalOutcome {
  taskId: string;
  /** The corresponding input turn id (= sendPrompt's traceId/inputId), for precisely matching one dispatch. */
  inputId?: string;
  outcome: "succeeded" | "failed" | "stopped";
  /** Error information on failure. */
  error?: string;
}

/** One input turn has truly wrapped up, and the session can safely accept the next input. */
export interface SparkTaskReadyOutcome {
  taskId: string;
  reason: "prompt_completed" | "prompt_failed";
}

/**
 * ISparkTaskService: Spark task wrapper API service interface
 *
 * UI and the remote controller access task wrapper state through this layer; core session state is maintained by
 * the Spark Agent server, and new features should prefer ISparkSessionService.
 */
export interface ISparkTaskService {
  // ---- Lifecycle ----

  /** Check whether the agent runtime is available */
  initialize(params: { workspacePath: string }): Promise<{ available: boolean; version?: string }>;

  /** Release idle workspace sessions used only for warmup, avoiding idle spinning after the tab is switched away */
  releaseWorkspacePreparation(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    provider?: SparkProvider;
  }): Promise<void>;

  /** Network check before Codex draft-state warmup, used to warn early that chatgpt.com is unreachable */
  checkCodexConnectivity(): Promise<SparkCodexConnectivityCheckResult>;

  // ---- Task/Session management ----

  /** Create a Spark session and sync the task index. */
  createTask(params: {
    projectId?: string | null;
    additionalDirectories?: string[];
    workspacePath: string;
    workspaceIdentity?: string;
    provider?: SparkProvider;
    mode?: SparkTaskMode;
    /** Official model selection; no longer split into model/thoughtLevel after the product submit boundary was fixed. */
    modelSelection?: ModelSelection;
    /** @deprecated Only for legacy call boundaries that have not migrated yet. */
    model?: string;
    /** @deprecated Only for legacy call boundaries that have not migrated yet. */
    thoughtLevel?: string;
    forkedFromTaskId?: string;
    mcpServers?: SparkAgentMcpServer[];
    /** When a scheduled task is dispatched, mark its owning automation: write cron_automation_id in tasks-index and group under cron. */
    automationId?: string;
    /** When an off-peak task is dispatched, mark its owning off-peak task: write off_peak_task_id in tasks-index. */
    offPeakTaskId?: string;
    /**
     * A headless dispatch first creates an empty session, then immediately sends the first V4 input. Use deferred here,
     * so input admission persists the session master record uniformly before writing the session_input foreign-key ledger.
     */
    deferPersistenceUntilFirstPrompt?: boolean;
    /** Bot/host uses the v4-native createSession to build a draft, then configures and sends. */
    v4Create?: boolean;
    permissionScope?: "session";
  }): Promise<SparkTaskCreateResult>;

  readBotTopicSummaries?(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
  }): Promise<Array<{ checkpoint: string; text: string }>>;

  invalidateBotTopicInputs?(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
  }): Promise<void>;
  readBotTopicExecution?(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
  }): Promise<{ executionId: string; sourceCommandId?: string } | undefined>;
  stopBotTopicExecution?(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
    executionId: string;
  }): Promise<void>;

  /** Read the blocking reason of a group task switch from the CLI authoritative snapshot; returns null when idle. */
  getBotGroupTaskBlockReason?(params: {
    taskId: string;
    remoteSessionId?: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<"running" | "queued" | "interaction" | null>;
  cancelBotGroupInput?(params: {
    workspacePath?: string;
    workspaceIdentity?: string;
    taskId: string;
    remoteSessionId?: string;
    commandId: string;
    sourceCommandId: string;
    actorId: string;
    ownerId: string;
    botId: string;
    chatId: string;
  }): Promise<import("@spark/shared/forge-protocol-v4").CommandAck>;
  submitBotGroupInput?(params: {
    workspacePath?: string;
    workspaceIdentity?: string;
    taskId: string;
    remoteSessionId?: string;
    commandId: string;
    content: string;
    conversationQuotes?: import("@spark/shared").ConversationSelectionText[];
    attachments?: SparkPromptAttachment[];
    source: import("@spark/shared").BotGroupInputSource;
  }): Promise<import("@spark/shared/forge-protocol-v4").CommandAck>;

  /**
   * Send a prompt to the specified task.
   * The v4 text path returns a sendText ACK (including duplicate); the legacy attachment path and legacy remote do not return an ACK.
   */
  sendPrompt(
    params: {
      taskId: string;
      remoteSessionId?: string;
      traceId: TraceId;
      queryId?: string;
      messageId?: string;
      content: string;
      attachments?: SparkPromptAttachment[];
      clientId?: string;
      clientLabel?: string;
      clientMode?: SparkTaskClientMode;
      /** Extra tools hidden for the current turn; merged with the session/automation built-in tool isolation rules. */
      toolDenylist?: string[];
      /** Stable push-back address of a Bot-sourced turn; injected by BotsService, not controllable by the model. */
      botDeliveryTarget?: SparkAutomationBotDeliveryTarget;
      /** Standard model selection; off-peak tasks also create the Model via Registry / ModelFactory. */
      modelSelection?: CommandPayloadMap["sendText"]["modelSelection"];
      modelSelectionBasis?: CommandPayloadMap["sendText"]["modelSelectionBasis"];
      /** Single-run constraint and dynamic authorization; only accepted by idle start-now, does not enter the normal queue. */
      modelExecution?: CommandPayloadMap["sendText"]["modelExecution"];
    } & SparkBackgroundTurnAttribution,
  ): Promise<CommandAck | void>;

  deliverSessionMessage(
    request: SessionMessageSendRequested,
  ): Promise<SessionMessageDeliveryResult>;

  sendSessionMessageDeliveryResult(result: SessionMessageDeliveryResult): Promise<void>;

  /** Submit a task runtime command to the host; on return the owner host has accepted it. */
  enqueueTaskCommand(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskId: string;
    commandId: string;
    traceId: TraceId;
    queryId?: string;
    type: "send_prompt";
    content: string;
    attachments?: SparkPromptAttachment[];
    clientId?: string;
    clientLabel?: string;
    /** When a scheduled-task dispatch is deferred via the host command queue, the automation context must still be preserved. */
    automationId?: string;
    ownerRunId?: TraceId;
  }): Promise<SparkEnqueueTaskCommandResult>;

  promoteTaskCommand(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskId: string;
    commandId: string;
    ownerRunId: TraceId;
    clientMode: SparkTaskClientMode;
  }): Promise<SparkEnqueueTaskCommandResult>;

  cancelTaskCommand(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskId: string;
    commandId: string;
    ownerRunId?: TraceId;
    clientMode: SparkTaskClientMode;
  }): Promise<SparkCancelTaskCommandResult>;

  /** Stop the generation currently in progress */
  stopGeneration(params: {
    taskId: string;
    workspacePath?: string;
    workspaceIdentity?: string;
    runId?: TraceId;
    /** Execution identity observed in CLI activeWorks, preventing a late stop from killing a new turn by mistake. */
    expectedForegroundExecutionId?: string;
  }): Promise<void>;

  /** Execute the agent built-in /compact command; phone replayable still routes via the shared host. */
  compactSession(params: {
    taskId: string;
    workspacePath?: string;
    workspaceIdentity?: string;
    inputId?: string;
    instructions?: string;
    expectedRevision?: number;
  }): Promise<SparkSessionCompactResult>;

  /** Execute the agent built-in /goal command; do not send /goal as a plain body prompt. */
  goalSession(params: {
    taskId: string;
    workspacePath?: string;
    workspaceIdentity?: string;
    inputId?: string;
    action: SparkSessionGoalAction;
    objective?: string;
    expectedRevision?: number;
  }): Promise<SparkSessionGoalResult>;

  /** Respond to a permission request */
  respondPermission(params: {
    taskId: string;
    workspacePath?: string;
    workspaceIdentity?: string;
    runId?: TraceId;
    requestId: string;
    optionId: string;
    response: SparkPermissionResponse;
  }): Promise<boolean>;

  /** Respond to a user question request (Elicitation) */
  respondElicitation(params: {
    taskId: string;
    workspacePath?: string;
    workspaceIdentity?: string;
    runId?: TraceId;
    requestId: string;
    action: "accept" | "decline" | "cancel";
    content?: Record<string, unknown>;
    clientMode?: SparkTaskClientMode;
  }): Promise<boolean>;

  /** Restore an existing task (reuse the workspace-level agent process, create one if absent, then run session/load) */
  resumeTask(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    additionalDirectories?: string[];
    mode?: SparkTaskMode;
    model?: string;
    thoughtLevel?: string;
    /** When a scheduled task is dispatched, restore the existing targetTaskId, keeping the automation tool-surface isolation. */
    automationId?: string;
    /** When an off-peak continuation restores a pre-session, backfill the off-peak marker (new sessions are stamped in createTask). */
    offPeakTaskId?: string;
    mcpServers?: SparkAgentMcpServer[];
  }): Promise<SparkTaskMeta>;

  /** List all persisted tasks under a workspace */
  listTasks(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<SparkTaskMeta[]>;

  /** Read the global pinned task id list; the source of truth is tasks-index.sqlite */
  listPinnedTaskIds(): Promise<string[]>;

  /** List all pinned tasks under the current workspace by pinned state in tasks-index.sqlite */
  listPinnedTasks(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<SparkTaskMeta[]>;

  /** Read deleted task ids under a workspace; used by off-peak session binding and Bots tombstone to tell whether a session is deleted */
  listDeletedTaskIds(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<string[]>;

  /** Minimal credential of permanent deletion; used by a new attachment to clean up client content left over from the offline period. */
  listPermanentlyDeletedTaskIds?(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<string[]>;

  /**
   * Read task ids still running under a workspace (sessions-index phase non-terminal).
   * tasks-index only mirrors the CLI's last_outcome; the status on a row is never running,
   * so the running judgment must come from the syncer's real-time activity set.
   */
  listActiveTaskIds(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<string[]>;

  /**
   * Query tasks-index by explicit workspace scopes, for global search and Controller queries.
   * The project sidebar's row set comes from ProjectService; the legacy remote list cache and Group/bootstrap are retired.
   */
  listTaskList(params: SparkTaskListQuery): Promise<SparkTaskListResult>;

  /** List all archived tasks under a workspace */
  listArchivedTasks(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<SparkTaskMeta[]>;

  /** Read a single task's locally persisted snapshot, for first-paint display of history tasks */
  getTaskSnapshot(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    messageLimit?: number;
    byteBudget?: number;
    toolLimit?: number;
    clientMode?: SparkTaskClientMode;
    resumeModelPolicy?: "task-index" | "ui-resolved-only";
    model?: string;
    thoughtLevel?: string;
  }): Promise<SparkTaskSnapshot | null>;

  /** Read a task snapshot with an ETag, supporting if-none-match semantics to reduce repeated large-payload transfers. */
  getTaskSnapshotWithEtag(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    messageLimit?: number;
    ifNoneMatch?: string;
    byteBudget?: number;
    toolLimit?: number;
    clientMode?: SparkTaskClientMode;
    resumeModelPolicy?: "task-index" | "ui-resolved-only";
    model?: string;
    thoughtLevel?: string;
  }): Promise<SparkTaskSnapshotWithEtagResult>;

  /** Read the full body of a large message trimmed by the first-paint budget, by bodyRef. */
  getTaskSnapshotBody(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    refId: string;
  }): Promise<SparkTaskSnapshotBody | null>;

  /** Read the full fields of a tool or file change trimmed by the first-paint budget, by ref. */
  getTaskSnapshotRef(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    refId: string;
  }): Promise<SparkTaskSnapshotRefContent | null>;

  /** Pull a tools slice by message + index range, for incremental loading after the remote-control first paint is trimmed by count. */
  getTaskSnapshotToolCallsSlice(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    messageIndex: number;
    startToolIndex: number;
    limit: number;
  }): Promise<SparkTaskSnapshotToolCallsSlice | null>;

  /** Read a single task's lightweight meta (without messages/fileChanges), as display fallback for title/provider etc. */
  getTaskMeta(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<SparkTaskMeta | null>;

  /** Read the config options of the current active task's in-memory state, without workspace warmup fallback */
  getTaskConfigOptions(params: { taskId: string }): Promise<SparkConfigOption[]>;

  /** Read the original model selection bound to the Session; not reverse-derived from the candidate menu, no effective resolution or writing. */
  getTaskModelSelection(params: { taskId: string }): Promise<ModelSelection | null>;

  /** Persist the user's local feedback on an assistant reply; not injected into provider context. */
  setAssistantMessageFeedback(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    turnIndex: number;
    feedback: SparkAssistantMessageFeedback | null;
  }): Promise<SparkSessionFile>;

  /**
   * Backfill the task's existing provider sessions so they cover the canonical task's full conversation boundary.
   * This only backfills native logs; it does not switch the current active provider.
   */
  syncTaskSessionBinding(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskId: string;
    provider: SparkProvider;
    validate?: boolean;
  }): Promise<SparkSyncTaskSessionBindingResult>;

  /**
   * Switch the current active provider within the same task.
   * Currently supports `claude` / `codex` / `gemini` as switch targets.
   */
  switchAgent(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskId: string;
    provider: SparkProvider;
  }): Promise<SparkSwitchAgentResult>;

  /** Scan importable Claude native sessions; optionally filter by workspace. */
  scanImportableClaudeSessions(params: {
    workspacePath?: string;
    workspaceIdentity?: string;
    modifiedSince?: number;
    limit?: number;
  }): Promise<SparkImportableSessionCandidate[]>;

  /** Import the selected Claude native sessions and reverse-generate a minimal task snapshot; without workspacePath, import by the original workspace. */
  importClaudeSessions(params: {
    workspacePath?: string;
    workspaceIdentity?: string;
    sessionIds: string[];
  }): Promise<SparkImportSessionsResult>;

  /** Switch task mode */
  setMode(params: { taskId: string; mode: SparkTaskMode }): Promise<void>;

  /** Switch a configOption (model, thought level, etc.) and return the updated full configOptions list */
  setConfigOption(params: {
    taskId: string;
    traceId: TraceId;
    configId: string;
    value: string;
  }): Promise<SparkConfigOption[]>;

  /** Switch the model and return the server-authoritative configOptions */
  setModel(params: {
    taskId: string;
    traceId: TraceId;
    modelSelection: ModelSelection;
  }): Promise<SparkConfigOption[]>;

  /** Scheduled-task dispatch only: converge model, Think, and permission mode, and keep the V4 conversation projection in sync. */
  setAutomationSessionConfig(params: {
    taskId: string;
    traceId: TraceId;
    modelSelection: ModelSelection;
    thoughtLevel?: string;
    mode?: SparkTaskMode;
  }): Promise<SparkConfigOption[]>;

  /** Get the main config file path for a workspace + provider */
  getWorkspaceProviderConfigFile(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    provider?: SparkProvider;
  }): Promise<{
    provider: SparkProvider;
    path: string;
    exists: boolean;
  }>;

  /** Get the native session log file path for a task (e.g. Claude's session jsonl) */
  getTaskNativeSessionLogFile(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<{
    provider: SparkProvider | null;
    path: string | null;
    exists: boolean;
  }>;

  /**
   * Read the model-call trace of a task (model-io JSONL from ~/.spark/cli/{debug,rollout}).
   * taskId is the Spark Agent's sessionId; model-io records are matched by sessionId.
   */
  getModelTrajectory(params: {
    taskId: string;
    /** Maximum number of calls to return (most recent N, newest first); default 200. */
    limit?: number;
  }): Promise<SparkModelTrajectory>;

  /** Read the cumulative model token usage of a task/session from the agent usage database. */
  getTaskTokenUsage(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<SparkTaskTokenUsageResult>;

  /** Get the task persisted snapshot file path (uniformly {taskId}.json; soft-deleted is the .deleted.json exception) */
  getTaskSessionFilePath(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<{
    path: string;
    exists: boolean;
  }>;

  /**
   * Restart the Spark Agent shared process of the specified workspace.
   * Used when a config change requires re-reading the process environment.
   * Optionally pass resumeTaskId to continue the current chat session right after the restart.
   */
  restartWorkspaceProcess(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    provider?: SparkProvider;
    resumeTaskId?: string;
    bumpRuntimeEpoch?: boolean;
  }): Promise<void>;

  previewArchivedTaskDeletion(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<V4SessionDeletionPreview>;
  /** Batch preflight, results in tasks order; the not-archived judgment matches the single-item previewArchivedTaskDeletion. */
  previewArchivedTaskDeletions(params: {
    tasks: Array<{ taskId: string; workspacePath: string; workspaceIdentity?: string }>;
  }): Promise<V4SessionDeletionPreviewBatchResult>;
  permanentlyDeleteArchivedTask(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    revision: string;
    operationId: string;
  }): Promise<V4SessionDeletionResult>;

  /** Mark a persisted task as list-invisible; the CLI session content is kept */
  deleteTask(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<void>;

  /** Only delete tasks still archived at write time; returns false when restored, deleted, or nonexistent, without cleaning the CLI session. */
  deleteArchivedTask(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<boolean>;

  /** Execute archive-conditioned deletion item by item, and notify the list once at batch end; CLI sessions are not cleaned. */
  deleteArchivedTasks(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskIds: string[];
  }): Promise<SparkArchivedTaskDeletionResult>;

  /** Spark: list the Delete backups (newest first) with their live status. Optional: older hosts lack it. */
  listTrashedTasks?(): Promise<SparkTrashedTask[]>;
  /** Spark: bring a deleted task back from its trash entry. Never erases the backup file. */
  restoreTrashedTask?(params: { fileName: string }): Promise<SparkRestoreTrashedTaskResult>;
  /** Spark v132: "Empty trash". Erases every Delete backup copy; those tasks can no longer be restored. */
  emptyTrash?(): Promise<{ removed: number; failed: number }>;

  /** Rename a persisted task */
  renameTask(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    title: string;
  }): Promise<SparkTaskMeta>;

  /** Update a task's pinned state */
  setTaskPinned(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    pinned: boolean;
  }): Promise<SparkTaskMeta>;

  /** Update a task's unread state */
  setTaskUnread(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    unread: boolean;
    /** Only for read compare-and-clear; when absent, the existing unconditional write semantics hold. */
    expectedUnreadAt?: number;
  }): Promise<SparkTaskMeta>;

  /** Archive a task, hiding it from the default task list */
  archiveTask(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<SparkTaskMeta>;

  /** Unarchive a task, bringing it back to the default task list */
  unarchiveTask(params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<SparkTaskMeta>;

  /** Create a blank branch from a source task's session config, for re-editing one user input. */
  branchTaskFromPrompt(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    sourceTaskId: string;
  }): Promise<SparkTaskCreateResult>;

  // ---- Streaming events ----

  /** Subscribe to streaming updates of a task (ProxyChannel dynamic events) */
  onDynamicStreamEvent(taskId: string): Event<SparkStreamEvent>;

  /**
   * Subscribe to the terminal result of a task (succeeded / failed / stopped).
   * Always-on session subscription based on the task index, independent of whether the renderer is watching the task,
   * so background dispatches (e.g. scheduled tasks) also reliably get the terminal state. Used to write back automation_runs.outcome.
   */
  onDynamicTaskTerminalOutcome(taskId: string): Event<SparkTaskTerminalOutcome>;

  /**
   * Subscribe to the input-ready boundary of a task. sendPrompt only returns the remote ACK and cannot tell that the Agent is idle;
   * Host runtime reclamation must wait for this event, to avoid interrupting a still-running Agent when the workspace closes.
   */
  onDynamicTaskReady(taskId: string): Event<SparkTaskReadyOutcome>;

  /** Subscribe to streaming updates of a workspace + task, avoiding same-taskId cross-workspace stream mixing. */
  onDynamicTaskEvent(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskId: string;
    clientId?: string;
    deliveryKind?: "continuous" | "bot-channel-continuous" | "replayable" | "mixed";
  }): Event<SparkStreamEvent>;

  /**
   * Subscribe to workspace-level async notifications (e.g. slash commands and configOptions pushed by the Agent during warmup).
   * Covers the gap before task creation; the UI updates the draft-state toolbar and command list in real time on receipt.
   * Named with ProxyChannel's onDynamic prefix convention, so the RPC proxy automatically recognizes it as a dynamic event.
   */
  onDynamicWorkspaceEvent(
    workspace: string | SparkWorkspaceEventSubscriptionParams,
  ): Event<SparkWorkspaceEvent>;

  /** Global error event */
  onError: Event<SparkError>;
}

export const ISparkTaskService = createServiceDescriptor<ISparkTaskService>(
  ServiceChannels.SparkTask,
);
