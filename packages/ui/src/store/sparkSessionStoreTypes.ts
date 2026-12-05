import type { DraftPluginUiOpenRequest } from "@/plugin-ui/contract.js";
/* oxlint-disable eslint(max-lines) -- the Spark Agent store types and default state are exported centrally, to avoid duplicate definitions of shared structures between slices. */
/**
 * Spark Session Store type definitions, interfaces, constants and default-value factory
 *
 * Split out of sparkSessionStore.ts, shared by the store itself and submodules such as selectors / navigation.
 */
import {
  buildNativeSupplierKey,
  SPARK_AGENT_PROVIDER,
  type SparkApiRetryStatus,
  type ModelSelectionGhostReason,
  type ModelSelectionResolution,
  type SparkWorkspaceInitStatus,
  type SparkTaskRuntimeStatus,
  type SparkProvider,
  type SparkTaskMeta,
  type SparkContextCacheUsage,
  type SparkConfigOption,
  type SparkSlashCommand,
  type SparkPermissionRequest,
  type SparkElicitationRequest,
  type SparkBackgroundTaskControlItem,
  type SparkSessionActiveTurnKind,
  type SparkContextUsageBreakdownItem,
  type InputId,
  type SessionCreateSource,
  type ManagedWorktreeCreation,
} from "@spark/shared";
import type { SessionConfigState, SubmissionMode } from "@spark/shared/zcode-protocol-v4";
import type { SparkUiError } from "@/lib/zcodeUiError.js";
import type {
  AutomationsNavigationTab,
  TaskNavigationHistory,
  WorkspaceNavEntry,
} from "@/lib/taskNavigationHistory.js";
import type { MentionCategory, MentionItemData } from "@/mentions/mentionTypes.js";

// ────────────────────────────────────────────
// Interfaces
// ────────────────────────────────────────────

export interface WorkspaceInitState {
  status: SparkWorkspaceInitStatus;
  error: string | null;
  attempts: number;
}

export interface TaskRuntimeState {
  status: SparkTaskRuntimeStatus;
  error: string | null;
  /** The Spark Agent process provider to which this task's current run state is bound, used for the workspace-level process rebuild busy lock. */
  provider?: SparkProvider;
  /** The current model context window capacity; model state events update only this, and do not overwrite the real usage.used. */
  contextWindow: number | null;
  usage: TaskUsageState | null;
  apiRetry: SparkApiRetryStatus | null;
  /** Background task control items explicitly reported by the Agent; host runtime state, not persisted to disk. */
  backgroundTaskControls: SparkBackgroundTaskControlItem[];
  /** The type of the current session active turn; used to distinguish ordinary generation from the compact maintenance state. */
  activeTurnKind?: SparkSessionActiveTurnKind;
  activeInputId?: InputId;
  activeInputOwnerClientId?: string;
}

export interface DraftRuntimeState {
  status: SparkTaskRuntimeStatus;
  error: string | null;
}

export interface TaskUsageState {
  /** The number of tokens already used in the current context window */
  used: number;
  /** The total token capacity of the current context window */
  size: number;
  /** The cumulative cost reported by the Agent */
  cost?: { amount: number; currency: string } | null;
  /** The cache hit info of the current main turn returned by the Agent/app protocol. */
  cache?: SparkContextCacheUsage;
  /** The context character count the Agent estimates by source, used only for the ratio display in the context usage dialog. */
  breakdown?: SparkContextUsageBreakdownItem[];
}

export interface ElicitationAnswerDraft {
  selectedValues: string[];
  customAnswer: string;
}

export interface ElicitationFormDraft {
  questionIndex: number;
  drafts: Record<string, ElicitationAnswerDraft>;
}

/**
 * Store wrap-up: TaskUiState converges to "the human-intervention surface that remote broadcast still needs to replay" -
 * the permission/Q&A dialog pending queue, the renderer-local Q&A draft + error banner. The writers of old ChatView display state such as plan/goal/token debug
 * were deleted along with the old protocol chain, and the read side is taken over by the v4 conversation projection.
 */
export interface TaskUiState {
  permissionRequest: SparkPermissionRequest | null;
  pendingPermissionRequests: SparkPermissionRequest[];
  elicitationRequest: SparkElicitationRequest | null;
  pendingElicitationRequests: SparkElicitationRequest[];
  elicitationFormDraftsByRequestId: Record<string, ElicitationFormDraft>;
  error: SparkUiError | null;
}

export type ModelSwitchStage =
  | "idle"
  | "settingModel"
  | "fallbackConfigOption"
  | "applyingCustomProvider"
  | "restartingRuntime"
  | "syncingSession"
  | "persistingWorkspace";

export type ConfigOptionsStatus = "idle" | "loading" | "ready" | "error";

export interface ComposerMentionPrefill {
  id: string;
  category: MentionCategory;
  label: string;
  value: string;
  markdown: string;
  description?: string;
  data?: MentionItemData;
}

export interface ComposerTextInsertRequest {
  requestId: number;
  text: string;
  mention?: ComposerMentionPrefill;
  mode?: "replace" | "prepend-if-missing";
}

export interface TimelineBottomRequest {
  requestId: number;
  taskId: string;
}

export type ComposerInitialConfig = Pick<
  Partial<SessionConfigState>,
  "planEnabled" | "modelSelection"
> & { mode?: SubmissionMode };
export interface ComposerInitialization {
  taskId: string;
  config: ComposerInitialConfig;
}

export interface WorkspaceSparkUIState {
  /** Navigation parameters of the first share import; ends after receiving, switching task or creating new, not persisted. */
  composerInitialization?: ComposerInitialization;
  /** The currently active task in the workspace */
  activeTaskId: string | null;
  /**
   * The workspace initialization state of the Spark Agent.
   *
   * After the single Spark Agent migration, continuing to bucket by provider would keep multiple copies of old state that the real runtime no longer updates,
   * and the UI easily reads a historical provider's ready/failed on task / draft / remote identity switches. Here the state converges into a
   * single workspace source of truth, and the provider parameter is only an input kept for old-call compatibility.
   */
  workspaceInit: WorkspaceInitState;
  /** Short-lived run state of the draft state before a taskId is created; the state of an existing task is derived from taskRuntimeByTaskId. */
  draftRuntime: DraftRuntimeState;
  /** The project selection of an uncommitted draft; the committed ownership lives only in the Host. */
  draftProjectId?: string | null;
  /** The grouping intent of an uncommitted task; with no text it stays only in the current Renderer memory. */
  draftTaskGroupId?: string | null;
  /**
   * The draft has "run in a new worktree" turned on (docs/git/worktree.md §3.2); ref null means the current HEAD.
   * Reset to off on every startDraft, and the last choice is not remembered.
   */
  draftWorktree?: { ref: string | null } | null;
  /** The worktree creation record shown in the current workspace main area; the record itself lives only in the Host (§6.2). */
  draftWorktreeCreationId?: string | null;
  /**
   * The handoff after worktree creation succeeds and before the session's first snapshot arrives (§3.3): the Host has deleted the creation record, and here the last copy is kept
   * to keep showing the creation view above the session. Cleared by SessionPane when content appears on the session timeline or the subscription errors.
   */
  worktreeHandoff?: { sessionId: string; creation: ManagedWorktreeCreation } | null;
  /**
   * The draft runtime capability invalidation version; increments when capabilities such as plugins and Skills change.
   * The V4 pane exclusively owns the prewarmed session, and config screens only publish the invalidation version.
   */
  draftRuntimeInvalidationVersion: number;
  pluginUiOpenVersion: number;
  pluginUiOpenRequest:
    | (DraftPluginUiOpenRequest & { requestId: number; invalidationVersion: number })
    | null;
  composerTextInsertVersion: number;
  composerTextInsertRequest: ComposerTextInsertRequest | null;
  timelineBottomRequestVersion: number;
  timelineBottomRequest: TimelineBottomRequest | null;
  /** Draft-state errors need to persist across pages, so that after switching away and back the hint is not unmounted together with local state */
  draftError: SparkUiError | null;
  /** The concurrency-guard requestId during a model switch; only the latest request is allowed to persist */
  modelSwitchRequestId: string | null;
  /** Whether a model switch is in progress (used to block sending and the toolbar loading) */
  modelSwitchPending: boolean;
  /** The model switch phase (used to refine the loading text) */
  modelSwitchStage: ModelSwitchStage;
  /** The runtime state of each task, for the task list and status bar to read the real task state */
  taskRuntimeByTaskId: Record<string, TaskRuntimeState>;
  /** Each task's own temporary UI state, to avoid losing the plan panel and permission dialog after switching tasks */
  taskUiByTaskId: Record<string, TaskUiState>;
  taskConfigOptionsByTaskId: Record<string, SparkConfigOption[]>;
  taskConfigOptionsStatusByTaskId: Record<string, ConfigOptionsStatus>;
  /** A compatibility cache of task unread state; the real unread state follows task meta.unreadAt */
  taskUnreadByTaskId: Record<string, boolean>;
  /** Optimistic metadata of the task list, solving the problem of the left list showing a beat late before a new task is persisted */
  optimisticTaskListByTaskId: Record<string, SparkTaskMeta>;
  draftCreateSource: SessionCreateSource;
  /** The Spark Agent provider selected in the current workspace */
  selectedProvider: SparkProvider;
  /** The selected key of the current model provider (native/custom/ghost) */
  selectedSupplierKey: string;
  /** Whether the current provider is in ghost state */
  isGhostSupplier: boolean;
  /** The source of the current ghost state */
  supplierMismatchReason: ModelSelectionGhostReason | null;
  /** Spark Agent configOptions (model, mode, thinking level, etc.) */
  configOptions: SparkConfigOption[] | null;
  /** configOptions loading state */
  configOptionsStatus: ConfigOptionsStatus;
  /** Available slash commands */
  slashCommands: SparkSlashCommand[];
  /** The task list version number, incremented on every task creation/deletion, driving TaskList refresh */
  taskListVersion: number;
  /** Cache of the already-fetched task list, to avoid flicker when components remount */
  taskListCache: SparkTaskMeta[] | null;
  /** Incremented when a new draft is created, driving the input box to actively focus after switching to the draft state */
  draftFocusVersion: number;
}

export interface SparkSessionStoreState {
  /** Maintain chat-related UI state per workspace */
  workspaces: Record<string, WorkspaceSparkUIState>;
  getWorkspaceState: (workspacePath: string, workspaceIdentity?: string) => WorkspaceSparkUIState;

  setActiveTaskId: (
    workspacePath: string,
    id: string | null,
    workspaceIdentity?: string,
    composerConfig?: ComposerInitialConfig,
  ) => void;
  consumeComposerInitialization: (
    workspacePath: string,
    initialization: ComposerInitialization,
    workspaceIdentity?: string,
  ) => void;
  invalidateDraftRuntime: (workspacePath: string, workspaceIdentity?: string) => void;
  requestPluginUiOpen: (request: DraftPluginUiOpenRequest) => void;
  clearPluginUiOpenRequest: (
    workspacePath: string,
    requestId: number,
    workspaceIdentity?: string,
  ) => void;
  requestComposerTextInsert: (
    workspacePath: string,
    text: string,
    workspaceIdentity?: string,
    mention?: ComposerMentionPrefill,
    mode?: "replace" | "prepend-if-missing",
  ) => number;
  clearComposerTextInsertRequest: (
    workspacePath: string,
    requestId: number,
    workspaceIdentity?: string,
  ) => void;
  requestTimelineBottom: (
    workspacePath: string,
    taskId: string,
    workspaceIdentity?: string,
  ) => number;
  clearTimelineBottomRequest: (
    workspacePath: string,
    requestId: number,
    workspaceIdentity?: string,
  ) => void;
  clearDraftTaskGroup: (workspacePath: string, workspaceIdentity?: string) => void;
  setDraftWorktree: (
    workspacePath: string,
    worktree: { ref: string | null } | null,
    workspaceIdentity?: string,
  ) => void;
  /** Record the handoff after worktree creation succeeds (§3.3). */
  beginWorktreeHandoff: (
    workspacePath: string,
    handoff: { sessionId: string; creation: ManagedWorktreeCreation },
    workspaceIdentity?: string,
  ) => void;
  /** End the handoff when content has appeared on the session timeline (or the subscription errors); clear only a handoff that belongs to that session. */
  finishWorktreeHandoff: (
    workspacePath: string,
    sessionId: string,
    workspaceIdentity?: string,
  ) => void;
  /** Switch the main area to a worktree creation record (set after entering the draft state, with the draft switch turned off at the same time). */
  viewWorktreeCreation: (
    workspacePath: string,
    creationId: string | null,
    workspaceIdentity?: string,
  ) => void;
  startDraft: (
    workspacePath: string,
    provider?: SparkProvider,
    workspaceIdentity?: string,
    options?: {
      projectId?: string | null;
      taskGroupId?: string | null;
      createSource?: SessionCreateSource;
    },
  ) => void;
  bindRuntimeProvider: (
    workspacePath: string,
    provider: SparkProvider,
    workspaceIdentity?: string,
  ) => void;
  setModelSelectionResolution: (
    workspacePath: string,
    resolution: Pick<
      ModelSelectionResolution,
      "selectedSupplierKey" | "isGhostSupplier" | "supplierMismatchReason"
    >,
    workspaceIdentity?: string,
  ) => void;
  setWorkspaceInitState: (
    workspacePath: string,
    status: SparkWorkspaceInitStatus,
    error?: string | null,
    workspaceIdentity?: string,
  ) => void;
  setWorkspaceInitAttempts: (
    workspacePath: string,
    attempts: number,
    workspaceIdentity?: string,
  ) => void;
  setTaskState: (
    workspacePath: string,
    status: SparkTaskRuntimeStatus,
    error?: string | null,
    workspaceIdentity?: string,
  ) => void;
  setTaskRuntimeState: (
    workspacePath: string,
    taskId: string,
    status: SparkTaskRuntimeStatus,
    error?: string | null,
    workspaceIdentity?: string,
    provider?: SparkProvider,
  ) => void;
  setTaskUsage: (
    workspacePath: string,
    taskId: string,
    usage: TaskUsageState | null,
    workspaceIdentity?: string,
  ) => void;
  setTaskContextWindow: (
    workspacePath: string,
    taskId: string,
    contextWindow: number | null,
    workspaceIdentity?: string,
  ) => void;
  setTaskApiRetryStatus: (
    workspacePath: string,
    taskId: string,
    apiRetry: SparkApiRetryStatus | null,
    workspaceIdentity?: string,
  ) => void;
  setTaskPermissionRequest: (
    workspacePath: string,
    taskId: string,
    request: SparkPermissionRequest | null,
    workspaceIdentity?: string,
  ) => void;
  removeTaskPermissionRequest: (
    workspacePath: string,
    taskId: string,
    requestId: string,
    workspaceIdentity?: string,
  ) => void;
  setTaskElicitationRequest: (
    workspacePath: string,
    taskId: string,
    request: SparkElicitationRequest | null,
    workspaceIdentity?: string,
  ) => void;
  removeTaskElicitationRequest: (
    workspacePath: string,
    taskId: string,
    requestId: string,
    workspaceIdentity?: string,
  ) => void;
  setTaskElicitationFormDraft: (
    workspacePath: string,
    taskId: string,
    requestId: string,
    draft: ElicitationFormDraft,
    workspaceIdentity?: string,
  ) => void;
  removeTaskElicitationFormDraft: (
    workspacePath: string,
    taskId: string,
    requestId: string,
    workspaceIdentity?: string,
  ) => void;
  setTaskError: (
    workspacePath: string,
    taskId: string,
    error: SparkUiError | null,
    workspaceIdentity?: string,
  ) => void;
  setDraftError: (
    workspacePath: string,
    error: SparkUiError | null,
    workspaceIdentity?: string,
  ) => void;
  startModelSwitch: (
    workspacePath: string,
    requestId: string,
    stage?: ModelSwitchStage,
    workspaceIdentity?: string,
    options?: { pending?: boolean },
  ) => void;
  updateModelSwitchStage: (
    workspacePath: string,
    requestId: string,
    stage: ModelSwitchStage,
    workspaceIdentity?: string,
  ) => void;
  finishModelSwitch: (workspacePath: string, requestId: string, workspaceIdentity?: string) => void;
  setTaskConfigOptions: (
    workspacePath: string,
    taskId: string,
    options: SparkConfigOption[],
    workspaceIdentity?: string,
    status?: ConfigOptionsStatus,
  ) => void;
  initializeBackgroundTaskRuntime: (
    workspacePath: string,
    params: {
      task: SparkTaskMeta;
      provider: SparkProvider;
      activeInputId: InputId;
      workspaceIdentity?: string;
    },
  ) => void;
  upsertOptimisticTaskListItem: (
    workspacePath: string,
    task: SparkTaskMeta,
    workspaceIdentity?: string,
  ) => void;
  removeOptimisticTaskListItem: (
    workspacePath: string,
    taskId: string,
    workspaceIdentity?: string,
  ) => void;
  /** After deleting a task, reclaim the selection state and optimistic state in sync, to avoid the right side continuing to show the deleted task */
  removeTaskState: (workspacePath: string, taskId: string, workspaceIdentity?: string) => void;

  setConfigOptions: (
    workspacePath: string,
    options: SparkConfigOption[],
    workspaceIdentity?: string,
  ) => void;
  setConfigOptionsStatus: (
    workspacePath: string,
    status: "idle" | "loading" | "ready" | "error",
    workspaceIdentity?: string,
  ) => void;
  setSlashCommands: (
    workspacePath: string,
    commands: SparkSlashCommand[],
    workspaceIdentity?: string,
  ) => void;
  setCurrentModeId: (
    workspacePath: string,
    modeId: string | null,
    workspaceIdentity?: string,
  ) => void;
  /** Called when the task list changes (create/delete task), driving sparkTaskMetaMerge to refetch the list */
  bumpTaskListVersion: (workspacePath: string, workspaceIdentity?: string) => void;
  /** Update the already-fetched task list cache */
  setTaskListCache: (
    workspacePath: string,
    tasks: SparkTaskMeta[],
    workspaceIdentity?: string,
  ) => void;
  /** Update a task's unread hint, controlling the display of the blue dot on the left */
  setTaskUnreadIndicator: (
    workspacePath: string,
    taskId: string,
    hasUnread: boolean,
    workspaceIdentity?: string,
  ) => void;

  /** workspace navigation history (global, across workspaces, including tasks and Automations) */
  taskNavHistory: TaskNavigationHistory;
  /** Record Automations main view or detail navigation. */
  taskNavPushAutomations: (
    workspacePath: string,
    workspaceIdentity?: string,
    automationId?: string,
    automationTab?: AutomationsNavigationTab,
  ) => void;
  /** Record plugin market main view navigation. */
  taskNavPushPluginStore: (workspacePath: string, workspaceIdentity?: string) => void;
  /** Go back, returning the target entry; return null at the start */
  taskNavGoBack: () => WorkspaceNavEntry | null;
  /** Go forward, returning the target entry; return null at the end */
  taskNavGoForward: () => WorkspaceNavEntry | null;
  /** When a task is deleted, clean up the corresponding task entries in the navigation history */
  removeTaskFromNavHistory: (taskId: string) => void;
}

// ────────────────────────────────────────────
// Constants
// ────────────────────────────────────────────

export const DEFAULT_WORKSPACE_INIT_STATE: WorkspaceInitState = {
  status: "idle",
  error: null,
  attempts: 0,
};

export const FALLBACK_PROVIDER: SparkProvider = SPARK_AGENT_PROVIDER;

export const DEFAULT_TASK_UI_STATE: TaskUiState = {
  permissionRequest: null,
  pendingPermissionRequests: [],
  elicitationRequest: null,
  pendingElicitationRequests: [],
  elicitationFormDraftsByRequestId: {},
  error: null,
};

export const DEFAULT_TASK_RUNTIME_STATE: TaskRuntimeState = {
  status: "notReady",
  error: null,
  provider: undefined,
  contextWindow: null,
  usage: null,
  apiRetry: null,
  backgroundTaskControls: [],
  activeTurnKind: undefined,
  activeInputId: undefined,
  activeInputOwnerClientId: undefined,
};

// ────────────────────────────────────────────
// Factory functions
// ────────────────────────────────────────────

export function createDefaultWorkspaceState(
  selectedProvider: SparkProvider,
): WorkspaceSparkUIState {
  return {
    activeTaskId: null,
    workspaceInit: { ...DEFAULT_WORKSPACE_INIT_STATE },
    draftRuntime: { status: "idle", error: null },
    draftRuntimeInvalidationVersion: 0,
    pluginUiOpenVersion: 0,
    pluginUiOpenRequest: null,
    composerTextInsertVersion: 0,
    composerTextInsertRequest: null,
    timelineBottomRequestVersion: 0,
    timelineBottomRequest: null,
    draftError: null,
    modelSwitchRequestId: null,
    modelSwitchPending: false,
    modelSwitchStage: "idle",
    taskRuntimeByTaskId: {},
    taskUiByTaskId: {},
    taskConfigOptionsByTaskId: {},
    taskConfigOptionsStatusByTaskId: {},
    taskUnreadByTaskId: {},
    optimisticTaskListByTaskId: {},
    draftCreateSource: "session",
    selectedProvider,
    selectedSupplierKey: buildNativeSupplierKey(selectedProvider),
    isGhostSupplier: false,
    supplierMismatchReason: null,
    configOptions: null,
    configOptionsStatus: "idle",
    slashCommands: [],
    taskListVersion: 0,
    taskListCache: null,
    draftFocusVersion: 0,
  };
}

const DEFAULT_WORKSPACE_STATE = createDefaultWorkspaceState(FALLBACK_PROVIDER);

export function getDefaultWorkspaceState(): WorkspaceSparkUIState {
  // After the single Spark Agent migration, the default provider must converge to glm.
  // Return a stable reference here, to avoid consecutive selector reads of a workspace bucket never written producing different snapshots.
  return DEFAULT_WORKSPACE_STATE;
}
