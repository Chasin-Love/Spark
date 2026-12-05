import { isAuxiliarySessionKind } from "@spark/shared";
/* eslint-disable max-lines -- the task index's v4 frame ingestion, snapshot upsert and workspace broadcast must share the same closure state. */
import { repairSubagentTaskIndex } from "#src/task-facts/repairSubagentTaskIndex.js";
import {
  generateTraceId,
  getSparkUserVisibleMessages,
  isSparkGoalContinuationReminderText,
  isSparkModelOnlySyntheticUserMessage,
  resolveWorkspaceKey,
  SPARK_AGENT_PROVIDER_NOT_READY_CODE,
  type SparkTaskGoal,
  type SparkTaskMode,
  type SparkTaskMeta,
  type SparkMessagePart,
  type SparkSessionMode,
  type SparkSessionStateSnapshot,
  type SparkWorkspaceEvent,
  type SparkWorkspaceTaskListChanged,
} from "@spark/shared";
import {
  PROTOCOL_V4_LIMITS,
  sessionsIndexTopic,
  sessionsIndexTopicFrameSchema,
  workspaceConfigTopic,
  workspaceConfigTopicFrameSchema,
  TopicWireFrameAssembler,
  type SessionPhase,
  type SessionSummary,
  type SessionsIndexTopicFrame,
  type SessionsIndexTopicWireCandidate,
  type V4SessionsIndexSubscribeResult,
  type V4WorkspaceConfigSubscribeResult,
  type WorkspaceConfigTopicFrame,
  type WorkspaceConfigTopicWireCandidate,
} from "@spark/shared/zcode-protocol-v4";
import { Emitter, type Event, type IDisposable } from "@spark/rpc";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { TaskIndexRepo } from "#src/session/taskIndexRepo.js";
import type { SparkWorkspaceEventSubscriptionParams } from "#src/session/sparkTaskListTypes.js";
import type {
  ISparkAgentService,
  SparkAgentSessionTarget,
  SparkAgentWorkspaceTarget,
} from "./sparkAgent.js";
import { SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE } from "./sparkAgent.js";
import { formatTaskMetaModelSelectionFromSnapshot } from "./zcodeConfigOptions.js";

import { createTaskFacts, type TaskFactMutation } from "#src/task-facts/index.js";
import {
  assertV4CommandAckOk,
  createHostCommandEnvelope,
} from "#src/spark-agent/zcodeV4HostCommand.js";

const logger = createServiceLogger("spark-task-index-syncer");

/** The v4 subscription connectionId scope: a different generation from the renderer sidebar's shared topic (resubscribe replaces). */
const TASK_INDEX_SUBSCRIBER_SCOPE = "task-index";
const MAX_PENDING_TOPIC_FRAMES = 1_024;
const MAX_PENDING_TOPIC_BYTES = 32 * 1024 * 1024;
const INITIAL_BASELINE_SEED_BATCH_SIZE = 64;
const PROVIDER_NOT_READY_RETRY_MS = 5_000;
const TOPIC_SUBSCRIBE_WARN_INTERVAL_MS = 60_000;

type TopicSubscribeReason =
  | "initial"
  | "runtime-restart"
  | "snapshot-recovery-gap"
  | "recovery-frame-timeout"
  | "resync-ack-mismatch"
  | "resync-failed"
  | "force-recovery-gap"
  | "pre-ack-overflow"
  | "provider-not-ready-wait"
  | "retry";
type TopicRetryKind = "provider-not-ready" | "transient";
type TaskIndexTopicKind = "sessions-index" | "workspace-config";

type WorkspaceEventInput = string | SparkWorkspaceEventSubscriptionParams;

interface WorkspaceBroadcastTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId?: string;
}

export interface SparkTaskIndexTerminalEvent {
  target: SparkAgentSessionTarget;
  /** v4 phase terminal-state mapping: completedSuccess/completedInterrupted -> turn.completed; error -> turn.failed. */
  kind: "turn.completed" | "turn.failed";
}

export interface SparkTaskIndexReadyEvent {
  target: SparkAgentSessionTarget;
  /** v4 phase terminal-state mapping: the ready boundary where the agent can accept the next input after closing out. */
  reason: "prompt_completed" | "prompt_failed";
}

export interface SparkTaskIndexSyncer {
  mutateSessionFacts(
    target: SparkAgentSessionTarget,
    intent: TaskFactMutation,
  ): Promise<SparkTaskMeta | null>;

  /**
   * Idempotently establish the v4 background ingestion subscriptions (sessions-index + workspace-config) for the given workspace,
   * landing the CLI's authoritatively projected session terminal state/title/config catalog into the task index sqlite and the workspace broadcast.
   * Multiple calls for the same workspace establish it only once.
   */
  ensureWorkspaceSubscription(target: SparkAgentWorkspaceTarget): void;
  /** Session-dimension activation signals converge uniformly into the workspace-level v4 subscription; the initial snapshot only silently fills missing rows. */
  ensureSessionSubscription(target: SparkAgentSessionTarget): void;
  /**
   * Sync a session snapshot into sqlite and broadcast workspace_task_list_changed.
   * On the desktop-continuous path, sparkSessionService calls this method after createSession/resumeSession/setModel
   * (the old send/steer/fork/compact/rewind write paths are deleted, and the write path now goes uniformly through
   * v4 commands + sessions-index/workspace events), so sqlite gets the latest title/updatedAt and triggers a UI list refresh.
   */
  syncSnapshotAndBroadcast(
    snapshot: SparkSessionStateSnapshot,
    options: {
      modelOverride?: string;
      thoughtLevelOverride?: string;
      unreadSignal?: SparkWorkspaceTaskListChanged["unreadSignal"];
      /**
       * Design fix: required. Changes like a model switch (task_model_changed) / snapshot convergence (task_status_changed)
       * must not land on task_meta_changed -- the latter is treated by the UI as an ownership-related change
       * that triggers a global membership re-pull and a whole list refresh.
       */
      broadcastReason: SparkWorkspaceTaskListChanged["reason"] | null;
    },
  ): Promise<SparkTaskMeta>;
  /**
   * Update only the model record in the task index, without broadcasting the history snapshot.
   * Resume before sending turns off the snapshot broadcast, avoiding an old terminal state overwriting the local streaming UI,
   * but sqlite's model still needs updating from the deleted historical model to the available model actually used this time.
   */
  syncTaskModel(target: SparkAgentSessionTarget, model: string): Promise<SparkTaskMeta | null>;
  /**
   * Actively trigger one workspace_task_list_changed broadcast.
   * For the adapter: a broadcast is still needed after task metadata changes such as archive / rename / pin / delete.
   * Design fix: reason is required. The former default (task_meta_changed) made every emission point that took no stance
   * silently fall into the UI's heaviest refresh semantics (global membership re-pull), the root cause of "input box actions/task close-out
   * causing the left list to refresh entirely"; emission points must explicitly declare the change category.
   */
  emitWorkspaceTaskListChanged(
    target: WorkspaceBroadcastTarget,
    meta: SparkTaskMeta | undefined,
    reason: SparkWorkspaceTaskListChanged["reason"],
    options?: Pick<SparkWorkspaceTaskListChanged, "unreadSignal">,
  ): void;
  /**
   * Get the shared workspace emitter, for the adapter to fire non-task_list_changed events
   * (such as workspace_config_options_update). That way the adapter and syncer share the same emitter,
   * and subscribers need to subscribe only once to receive all events.
   */
  getWorkspaceEmitter(workspace: WorkspaceEventInput): Emitter<SparkWorkspaceEvent>;
  /** Subscribe to the workspace-dimension event stream. adapter.onDynamicWorkspaceEvent forwards directly to here. */
  onDynamicWorkspaceEvent(workspace: WorkspaceEventInput): Event<SparkWorkspaceEvent>;
  /**
   * Subscribe to session phase terminal-state transitions observed by the v4 sessions-index.
   * This is not a UI stream, and is used only for services-internal state close-out such as the host runtime command queue.
   */
  onSessionTerminalEvent: Event<SparkTaskIndexTerminalEvent>;
  /**
   * Subscribe to the prompt-ready state after a session closes out (phase enters completedSuccess/completedInterrupted/error).
   * The phone host command queue may use this event only as the boundary to continue sending the next one.
   */
  onSessionReadyEvent: Event<SparkTaskIndexReadyEvent>;
  /** Observes only already-existing subscriptions, and creates neither a runtime nor a second phase state for auto-archive. */
  activeTaskRefs(): Array<{ workspacePath: string; workspaceIdentity?: string; taskId: string }>;
  /** Release all v4 subscriptions and the workspace emitter; does not close the injected taskIndexRepo. */
  disposeAll(): void;
}

interface CreateSparkTaskIndexSyncerOptions {
  agentService: ISparkAgentService;
  taskIndexRepo: TaskIndexRepo;
  reportActiveSessionCount?: (count: number) => void;
}

/** The phase terminal-state set (used to judge transitions in sessions-index's conflated latest state). */
function isTerminalPhase(phase: SessionPhase): boolean {
  return phase === "completedSuccess" || phase === "completedInterrupted" || phase === "error";
}

function resolveTerminalUnreadSignal(
  summary: Pick<SessionSummary, "phase" | "goalStatus">,
): SparkWorkspaceTaskListChanged["unreadSignal"] {
  if (summary.phase === "error") {
    return "background_terminal";
  }
  // completedInterrupted means the user actively stopped, interrupted the old execution with a new message, or started a new conversation.
  // It is still a terminal/ready boundary and the task status still closes out as completed; it only does not create an unread reminder here,
  // avoiding a red dot after a user-initiated action that would require switching away and back to clear.
  if (summary.phase === "completedInterrupted") return undefined;
  if (
    summary.phase === "completedSuccess" &&
    (summary.goalStatus === undefined || summary.goalStatus === "verified")
  ) {
    return "background_terminal";
  }
  return undefined;
}

interface WorkspaceIngestState {
  target: SparkAgentWorkspaceTarget;
  /** The currently attached Agent runtime generation; null = dormant. */
  runtimeGeneration: number | null;
  /** The sessions-index subscription generation (frame filter gate; null = subscription being established). */
  indexSubscriptionId: string | null;
  /** The workspace-config subscription generation. */
  configSubscriptionId: string | null;
  /** The two topics change generation separately; recovery of a single topic must not invalidate the sibling's late ACK. */
  indexSubscriptionGeneration: number;
  configSubscriptionGeneration: number;
  indexPending: PendingTopicFrames<SessionsIndexTopicWireCandidate> | null;
  configPending: PendingTopicFrames<WorkspaceConfigTopicWireCandidate> | null;
  /** The confirmed watermark is accounted independently per topic; a single seq/epoch cannot be shared. */
  indexLogEpoch: string | null;
  indexSeq: number;
  configLogEpoch: string | null;
  configSeq: number;
  /** An ACK proves only admission; only after the first logical frame is atomically applied may epoch/seq be used as the resume base. */
  indexHasAppliedBase: boolean;
  configHasAppliedBase: boolean;
  indexRecovery: TopicRecoveryState | null;
  configRecovery: TopicRecoveryState | null;
  indexRecoveryGeneration: number;
  configRecoveryGeneration: number;
  /** Topic-local backoff after a transient runtime restart/recovery RPC failure; the sibling stays alive. */
  indexRetryTimer: ReturnType<typeof setTimeout> | null;
  configRetryTimer: ReturnType<typeof setTimeout> | null;
  indexRetryAttempt: number;
  configRetryAttempt: number;
  /** Rate limiting for production warns on a persistent fault; cleared after a successful subscribe, so the next new fault is visible immediately. */
  indexLastWarnAt: number | null;
  configLastWarnAt: number | null;
  /** The session summary baseline (the diff basis for terminal transitions/title changes). */
  summaries: Map<string, SessionSummary>;
  /** The current runtime has already applied an activity snapshot; kept across a same-generation resubscribe and revoked on a generation change. */
  hasActivityBaseline: boolean;
  /** The first frame (snapshot) silently fills missing rows, but does not replay historical terminal events or list broadcasts. */
  seeded: boolean;
  /** The workspace-level frame emitter stays stable across runtime generations, and only one set of listeners may be installed. */
  frameListenersInstalled: boolean;
  disposables: IDisposable[];
  indexAssembler: TopicWireFrameAssembler<SessionsIndexTopicFrame>;
  configAssembler: TopicWireFrameAssembler<WorkspaceConfigTopicFrame>;
  assemblyTimer: ReturnType<typeof setTimeout> | null;
}

type TopicDeliveryKind = "initial" | "online" | "recovery";

interface TopicRecoveryState {
  generation: number;
  subscriptionId: string;
  forceSnapshot: boolean;
  ackReceived: boolean;
  frameApplied: boolean;
  upgradeToSnapshot: boolean;
  postRecoveryGapPending: boolean;
  frameDeadline: ReturnType<typeof setTimeout> | null;
}

interface PendingTopicFrames<TFrame> {
  generation: number;
  frames: TFrame[];
  stagedBytes: number;
  recoveryNeeded: boolean;
}

export function createSparkTaskIndexSyncer(
  options: CreateSparkTaskIndexSyncerOptions,
): SparkTaskIndexSyncer {
  const { agentService, taskIndexRepo } = options;
  // The task index's event ingestion migrates wholesale from the old protocol shadow subscription (session/subscribe +
  // session/event + state.updated) to v4 frames -- the sessions-index topic provides
  // the workspace-level conflated latest state of status(phase)/title/lastActivity,
  // and the workspace-config topic provides config catalog hot updates; the body search index converges by
  // going back to the source for the full snapshot at a phase terminal transition (the v4 command path no longer has an op-driven snapshot sync backstop).
  const workspaceIngests = new Map<string, WorkspaceIngestState>();
  let reportedActiveSessionCount = 0;
  function reportActiveSessions(): void {
    if (!options.reportActiveSessionCount) return;
    let count = 0;
    for (const state of workspaceIngests.values()) {
      // The old runtime's summaries are still left for task-index reconciliation; only a baseline applied by the current generation can prove activity.
      if (!state.hasActivityBaseline) continue;
      for (const summary of state.summaries.values()) {
        if (
          summary.phase === "prewarming" ||
          summary.phase === "running" ||
          summary.hasBackgroundWork ||
          summary.hasCompactWork === true
        )
          count += 1;
      }
    }
    if (count === reportedActiveSessionCount) return;
    reportedActiveSessionCount = count;
    options.reportActiveSessionCount(count);
  }
  // workspaceEmitters used to be private inside the adapter, and after the syncer wrote sqlite there was no broadcast channel,
  // so the UI never received workspace_task_list_changed. The emitter is lifted up into the syncer and the adapter changed to forward,
  // letting the adapter path and the desktop-continuous path share the same subscription, so events no longer split.
  const workspaceEmitters = new Map<string, Emitter<SparkWorkspaceEvent>>();
  const terminalEventEmitter = new Emitter<SparkTaskIndexTerminalEvent>();
  const readyEventEmitter = new Emitter<SparkTaskIndexReadyEvent>();
  let disposed = false;

  const indexTopicFor = (state: WorkspaceIngestState) =>
    sessionsIndexTopic(resolveWorkspaceKey(state.target));
  const configTopicFor = (state: WorkspaceIngestState) =>
    workspaceConfigTopic(resolveWorkspaceKey(state.target));
  const isProviderNotReadyError = (error: unknown): boolean =>
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === SPARK_AGENT_PROVIDER_NOT_READY_CODE;
  const isRuntimeUnavailableError = (error: unknown): boolean =>
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE;
  const logTopicSubscribeFailure = (
    state: WorkspaceIngestState,
    topic: TaskIndexTopicKind,
    reason: TopicSubscribeReason,
    error: unknown,
    retryKind: TopicRetryKind,
  ): void => {
    const message = `task index ${topic} subscription failed reason=${reason} workspace=${state.target.workspacePath}`;
    if (retryKind === "provider-not-ready") {
      // A new user not having configured a model yet is a normal waiting state; if each workspace's two topics kept warning,
      // it would create a log storm before the user does anything. debug is not persisted in production builds.
      logger.debug(undefined, message, error);
      return;
    }

    const lastWarnAt = topic === "sessions-index" ? state.indexLastWarnAt : state.configLastWarnAt;
    const now = Date.now();
    if (lastWarnAt === null || now - lastWarnAt >= TOPIC_SUBSCRIBE_WARN_INTERVAL_MS) {
      if (topic === "sessions-index") state.indexLastWarnAt = now;
      else state.configLastWarnAt = now;
      logger.warn(undefined, message, error);
      return;
    }
    // High-frequency retry details are only for local troubleshooting and must not be written to production logs at the same volume as the message stream.
    logger.debug(undefined, message, error);
  };
  const createPendingFrames = <TFrame>(generation: number): PendingTopicFrames<TFrame> => ({
    generation,
    frames: [],
    stagedBytes: 0,
    recoveryNeeded: false,
  });
  const discardPendingFrames = <TFrame>(pending: PendingTopicFrames<TFrame> | null): void => {
    if (!pending) return;
    pending.frames.length = 0;
    pending.stagedBytes = 0;
  };
  const frameBytes = (
    frame: SessionsIndexTopicWireCandidate | WorkspaceConfigTopicWireCandidate,
  ): number => new TextEncoder().encode(JSON.stringify(frame)).byteLength;
  const stagePendingFrame = <
    TFrame extends SessionsIndexTopicWireCandidate | WorkspaceConfigTopicWireCandidate,
  >(
    state: WorkspaceIngestState,
    kind: "sessions-index" | "workspace-config",
    pending: PendingTopicFrames<TFrame>,
    frame: TFrame,
  ): void => {
    if (pending.recoveryNeeded) return;
    const bytes = frameBytes(frame);
    if (
      bytes > MAX_PENDING_TOPIC_BYTES ||
      pending.frames.length + 1 > MAX_PENDING_TOPIC_FRAMES ||
      pending.stagedBytes + bytes > MAX_PENDING_TOPIC_BYTES
    ) {
      // An ACK-only initial notification arrives before the Promise continuation. When the staging buffer before the subscription is established
      // overflows, it must neither pile up unbounded nor just drop frames; at that point no provable base has been obtained,
      // so it is marked as needing recovery, and after the ACK arrives a new-generation snapshot subscription is started for that topic only.
      discardPendingFrames(pending);
      pending.recoveryNeeded = true;
      logger.warn(
        undefined,
        `task index ${kind} ACK staging overflow; recovery-needed workspace=${resolveWorkspaceKey(state.target)}`,
      );
      return;
    }
    pending.frames.push(frame);
    pending.stagedBytes += bytes;
  };
  const clearIndexPendingState = (state: WorkspaceIngestState): void => {
    discardPendingFrames(state.indexPending);
    state.indexPending = null;
    state.indexAssembler.clear();
  };
  const clearConfigPendingState = (state: WorkspaceIngestState): void => {
    discardPendingFrames(state.configPending);
    state.configPending = null;
    state.configAssembler.clear();
  };
  const clearPendingState = (state: WorkspaceIngestState): void => {
    clearIndexPendingState(state);
    clearConfigPendingState(state);
    if (state.assemblyTimer) clearTimeout(state.assemblyTimer);
    state.assemblyTimer = null;
  };
  const unsubscribeIndex = async (
    state: WorkspaceIngestState,
    subscriptionId: string,
  ): Promise<void> => {
    try {
      await agentService.unsubscribeSessionsIndexV4({
        ...state.target,
        subscriptionId,
        runtimePolicy: "existing-only",
      });
    } catch (error) {
      logger.warn(
        undefined,
        `Failed to clean up the task index sessions-index subscription workspace=${state.target.workspacePath}`,
        error,
      );
    }
  };
  const unsubscribeConfig = async (
    state: WorkspaceIngestState,
    subscriptionId: string,
  ): Promise<void> => {
    try {
      await agentService.unsubscribeWorkspaceConfigV4({
        ...state.target,
        subscriptionId,
        runtimePolicy: "existing-only",
      });
    } catch (error) {
      logger.warn(
        undefined,
        `Failed to clean up the task index workspace-config subscription workspace=${state.target.workspacePath}`,
        error,
      );
    }
  };
  const clearActiveSubscriptions = (state: WorkspaceIngestState): void => {
    const indexSubscriptionId = state.indexSubscriptionId;
    const configSubscriptionId = state.configSubscriptionId;
    state.indexSubscriptionId = null;
    state.configSubscriptionId = null;
    if (indexSubscriptionId) void unsubscribeIndex(state, indexSubscriptionId);
    if (configSubscriptionId) void unsubscribeConfig(state, configSubscriptionId);
  };

  function getWorkspaceEmitter(workspace: WorkspaceEventInput): Emitter<SparkWorkspaceEvent> {
    const key =
      typeof workspace === "string"
        ? workspace
        : resolveWorkspaceKey({
            workspacePath: workspace.workspacePath,
            workspaceIdentity: workspace.workspaceIdentity,
          });
    let emitter = workspaceEmitters.get(key);
    if (!emitter) {
      emitter = new Emitter<SparkWorkspaceEvent>();
      workspaceEmitters.set(key, emitter);
    }
    return emitter;
  }

  function emitWorkspaceTaskListChanged(
    target: WorkspaceBroadcastTarget,
    taskMeta: SparkTaskMeta | undefined,
    reason: SparkWorkspaceTaskListChanged["reason"],
    options?: Pick<SparkWorkspaceTaskListChanged, "unreadSignal">,
  ): void {
    // Troubleshooting log (the left list refreshing along with input box actions): confirm which actions are sending task list broadcasts and what the reason is.
    logger.debug(
      undefined,
      `[list-refresh-trace] emitWorkspaceTaskListChanged reason=${reason} taskId=${target.taskId ?? "-"} workspace=${target.workspacePath} hasMeta=${Boolean(taskMeta)}`,
    );
    getWorkspaceEmitter({
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
    }).fire({
      type: "workspace_task_list_changed",
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      taskId: target.taskId,
      reason,
      ...(taskMeta ? { taskMeta } : {}),
      ...(options?.unreadSignal ? { unreadSignal: options.unreadSignal } : {}),
    });
  }

  async function resyncTaskIndexRowFromAgent(
    target: SparkAgentSessionTarget,
    reason: string,
    options?: {
      unreadSignal?: SparkWorkspaceTaskListChanged["unreadSignal"];
    },
  ): Promise<void> {
    try {
      // task-index is a passive observer and may only read the existing runtime. Calling resumeSession
      // would re-materialize/resume the same session after the user's next prompt has been accepted by Core,
      // forming a second lifecycle writer; readSession(existing-only) keeps the index capability of the full snapshot
      // while neither starting nor modifying the runtime.
      // Performance root cause: every turn completion/title change/visibility change goes through here, a full history single row can reach ~15MB,
      // and host stdio frame parsing and JSON.parse get saturated; the index reads only title/body/visibility/status,
      // so request contentProfile "index" (stripping large payloads of tool/reasoning/data URL, structure unchanged).
      // messageLimit cannot be used: searchableText and the title fallback depend on the start of the history.
      const snapshot = await agentService.readSession({
        ...target,
        runtimePolicy: "existing-only",
        contentProfile: "index",
      });
      // Going back to the source to converge is state/body sync and does not involve pin/archive/unread ownership (task_status_changed).
      await syncSnapshotAndBroadcast(snapshot, {
        ...(options?.unreadSignal ? { unreadSignal: options.unreadSignal } : {}),
        broadcastReason: "task_status_changed",
      });
    } catch (error) {
      logger.warn(
        undefined,
        `Failed to sync the task index row from the source reason=${reason} taskId=${target.sessionId}`,
        error,
      );
    }
  }

  function sessionTargetFrom(
    workspace: SparkAgentWorkspaceTarget,
    sessionId: string,
  ): SparkAgentSessionTarget {
    return {
      workspacePath: workspace.workspacePath,
      workspaceIdentity: workspace.workspaceIdentity,
      sessionId,
    };
  }

  function broadcastTargetFrom(target: SparkAgentSessionTarget): WorkspaceBroadcastTarget {
    return {
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      taskId: target.sessionId,
    };
  }

  function emitTerminalAndReady(target: SparkAgentSessionTarget, summary: SessionSummary): void {
    const phase = summary.phase;
    const failed = phase === "error";
    // The order keeps the old protocol semantics: first the turn terminal state (closing out the current input), then prompt ready (releasing the next one).
    terminalEventEmitter.fire({
      target,
      kind: failed ? "turn.failed" : "turn.completed",
    });
    readyEventEmitter.fire({
      target,
      reason: failed ? "prompt_failed" : "prompt_completed",
    });
  }

  const taskFacts = createTaskFacts({
    store: taskIndexRepo,
    source: {
      reconcile: async (target, sessionIds) => {
        if (!agentService.reconcileSessionsIndexV4)
          throw new Error("sessions-index.reconcile-unavailable");
        return agentService.reconcileSessionsIndexV4({ ...target, sessionIds });
      },
      execute: async (target, intent) => {
        const envelope =
          intent.type === "delete"
            ? createHostCommandEnvelope({
                type: "deleteSession",
                sessionId: target.taskId,
                payload: {},
              })
            : createHostCommandEnvelope({
                type: "renameSession",
                sessionId: target.taskId,
                payload: { title: intent.title },
              });
        const ack = await agentService.sendConversationCommandV4({
          workspacePath: target.workspacePath,
          workspaceIdentity: target.workspaceIdentity,
          envelope,
        });
        assertV4CommandAckOk(envelope.type, ack, target.taskId);
      },
    },
    changed: ({ target, meta, reason }) => emitWorkspaceTaskListChanged(target, meta, reason),
  });

  async function reconcileSnapshotOmissions(
    state: WorkspaceIngestState,
    snapshotSeq: number,
  ): Promise<void> {
    if (!agentService.reconcileSessionsIndexV4) return;
    try {
      await taskFacts.reconcile(
        state.target,
        new Set(state.summaries.keys()),
        () => isLiveState(state) && state.indexSeq === snapshotSeq,
      );
    } catch (error) {
      if (isLiveState(state))
        logger.warn(undefined, "The CLI session reconciliation did not finish, keeping the existing rows and the pending handoff intent", error);
    }
  }

  const refreshSessionFacts = (target: SparkAgentSessionTarget) =>
    taskFacts.refresh({ ...target, taskId: target.sessionId });
  const mutateSessionFacts = (target: SparkAgentSessionTarget, intent: TaskFactMutation) =>
    taskFacts.mutate({ ...target, taskId: target.sessionId }, intent);
  const mirrorSummary = taskFacts.ingest;

  /** phase terminal transition -> sqlite status convergence + broadcast + back-to-source body index. */
  function applyTerminalTransition(
    target: SparkAgentSessionTarget,
    summary: SessionSummary,
    options?: { captureRepoSnapshot?: boolean },
  ): void {
    emitTerminalAndReady(target, summary);
    const failed = summary.phase === "error";
    const unreadSignal = resolveTerminalUnreadSignal(summary);
    logger.debug(undefined, "Task final-state unread ruling", {
      goalStatus: summary.goalStatus ?? null,
      phase: summary.phase,
      taskId: target.sessionId,
      unreadSignal: unreadSignal ?? null,
    });
    // The activity time and terminal state come from the CLI; the Host's frame receive time must not move a historical task back to the top.
    void mirrorSummary(target, summary)
      .then((meta) => {
        if (meta) {
          // It used to update only sqlite without broadcasting, so the UI listening for workspace_task_list_changed got no notification,
          // leaving the spinner from disappearing and the updatedAt ordering from refreshing. One broadcast is added so the list converges.
          // Terminal convergence is a status change and must use task_status_changed;
          // it used to fall to the default task_meta_changed, and every turn completion would globally bump the membership
          // version number, with all list instances re-pulling ownership, showing up as "the left list flashing when a task ends".
          emitWorkspaceTaskListChanged(
            broadcastTargetFrom(target),
            meta,
            "task_status_changed",
            unreadSignal ? { unreadSignal } : undefined,
          );
        }
        // Read the full snapshot at the terminal state: the v4 command path (createSession/sendText go via v4/command)
        // does not go through sparkSessionService's op-driven snapshot sync, so missing rows/body search/lastError
        // all converge here; readSession(existing-only) only reads the existing runtime and does not recover the session again.
        void resyncTaskIndexRowFromAgent(target, failed ? "phase.error" : "phase.completed", {
          // Reason for the fix: when the patch has already been broadcast, the following snapshot back-to-source must not create a completion reminder again;
          // when the row is missing, the same signal is handed to the back-to-source result, so the reminder is neither lost nor duplicated.
          ...(meta || !unreadSignal ? {} : { unreadSignal }),
        });
      })
      .catch((error) => {
        logger.warn(
          undefined,
          `Failed to sync the v4 phase final state to the task index taskId=${target.sessionId}`,
          error,
        );
      });
  }

  /** Title change -> sqlite title patch; if the row is missing go back to source for the full snapshot (aligned with the old first_input semantics). */
  function applyTitleChange(target: SparkAgentSessionTarget, summary: SessionSummary): void {
    void mirrorSummary(target, summary)
      .then((meta) => {
        if (meta) {
          // A title change (first message/auto title generation) is unrelated to ownership and is sent for every task,
          // using a dedicated reason, so each first send/close-out title persist does not trigger a global membership re-pull.
          emitWorkspaceTaskListChanged(broadcastTargetFrom(target), meta, "task_title_changed");
        } else {
          // A draft session does not pre-write a placeholder row; when the first title (old first_input) arrives before any
          // snapshot upsert, go back to the source for the full snapshot, avoiding dependence on an empty-session placeholder row.
          // Bugfix: v4 createSession does not go through sparkSessionService.createSession; when the first title arrives and
          // the task index has no row yet, this is the new session's first persist, and the full task row must be written from the source.
          void resyncTaskIndexRowFromAgent(target, "meta.titleUpdated", {});
        }
      })
      .catch((error) => {
        logger.warn(
          undefined,
          `Failed to sync the v4 title change to the task index taskId=${target.sessionId}`,
          error,
        );
      });
  }

  /** Diff a single persisted summary against the baseline; terminal transitions and title changes each converge on their own. */
  function processSummary(
    state: WorkspaceIngestState,
    previous: SessionSummary | undefined,
    next: SessionSummary,
    _deliveryKind: TopicDeliveryKind,
  ): void {
    state.summaries.set(next.sessionId, next);
    // Root cause: the CLI already filters uncommitted drafts by persistence; an accepted input's phase
    // is still draft during initialization. If the Host filtered again by execution phase, a new task would be delayed until after Hook/TurnStarted.
    const target = sessionTargetFrom(state.target, next.sessionId);
    const becameVisibleTask = previous === undefined;
    // Terminal transition = a non-terminal state really observed in the baseline -> terminal. Sessions without a baseline (cold-recovery hydration,
    // historical sessions newly appearing after a gap downgrade) do not replay terminal states; an active session always enters the baseline
    // as running/prewarming first (the gateway fans out every event), so a real close-out is not missed.
    const becameTerminal =
      previous !== undefined && !isTerminalPhase(previous.phase) && isTerminalPhase(next.phase);
    if (becameTerminal) {
      applyTerminalTransition(target, next, {
        // Root cause: deliveryKind describes only the transport and cannot prove the completion side effects have run. state.summaries
        // already provides the workspace lifecycle idempotency boundary; a running -> terminal recovery must be re-delivered.
        captureRepoSnapshot: true,
      });
      return;
    }
    if (becameVisibleTask) {
      // The summary is enough to create a real row; waiting for the full body from the source would again depend on TurnStarted, and a wrongly sent status
      // cannot express a row-set addition. Commit the same facts mirror first, then broadcast the existing task_created.
      void mirrorSummary(target, next)
        .then((meta) => {
          if (meta) emitWorkspaceTaskListChanged(broadcastTargetFrom(target), meta, "task_created");
        })
        .catch((error) => logger.warn(undefined, "Failed to sync the new session facts", error));
      return;
    }
    const title = next.title.trim();
    if (title && (previous === undefined || previous.title !== next.title)) {
      applyTitleChange(target, next);
    } else {
      void mirrorSummary(target, next).catch((error) =>
        logger.warn(undefined, "Failed to sync the CLI session facts", error),
      );
    }
  }

  async function seedMissingRowsFromInitialSnapshot(
    state: WorkspaceIngestState,
    summaries: Iterable<SessionSummary>,
  ): Promise<void> {
    const candidates = [...summaries];
    if (candidates.length === 0) return;
    // Bugfix: the pure V4 UI does not go through sparkSessionService.initializeWorkspace, and the old implementation treated the first frame
    // as a silent baseline of "existing sqlite stock", so a new remote database stayed at 0 rows forever. Every baseline refresh takes the CLI
    // facts, without broadcasting, without replaying historical terminal states, and without overwriting existing product-shell state; later on open/
    // close-out the full snapshot fills in authoritative fields such as model and body search.
    // Disaster protection: there may be many historical sessions, and the same number of Promises must not be created at once to crowd the host event loop.
    // Write in fixed small batches; a failure produces only one aggregated production log, avoiding another log storm of per-session errors.
    let failedCount = 0;
    let firstError: unknown;
    for (let offset = 0; offset < candidates.length; offset += INITIAL_BASELINE_SEED_BATCH_SIZE) {
      const batch = candidates.slice(offset, offset + INITIAL_BASELINE_SEED_BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map((summary) => mirrorSummary(state.target, summary)),
      );
      for (const result of results) {
        if (result.status === "rejected") {
          failedCount += 1;
          firstError ??= result.reason;
        }
      }
    }
    if (failedCount > 0) {
      logger.warn(
        undefined,
        `The first sessions-index baseline failed to fill the task index workspace=${resolveWorkspaceKey(state.target)} failed=${failedCount} total=${candidates.length}`,
        firstError,
      );
    }
  }

  function deliveryKindOf(event: unknown): TopicDeliveryKind {
    const deliveryKind = (event as { deliveryKind?: unknown }).deliveryKind;
    return deliveryKind === "initial" || deliveryKind === "recovery" ? deliveryKind : "online";
  }

  function faultDeliveryKindOf(event: unknown): TopicDeliveryKind | undefined {
    const deliveryKind = (event as { fault?: { deliveryKind?: unknown } }).fault?.deliveryKind;
    return deliveryKind === "initial" || deliveryKind === "online" || deliveryKind === "recovery"
      ? deliveryKind
      : undefined;
  }

  function isLiveState(state: WorkspaceIngestState): boolean {
    return !disposed && workspaceIngests.get(resolveWorkspaceKey(state.target)) === state;
  }

  function clearRecoveryDeadline(recovery: TopicRecoveryState | null): void {
    if (!recovery?.frameDeadline) return;
    clearTimeout(recovery.frameDeadline);
    recovery.frameDeadline = null;
  }

  function discardIndexRecovery(state: WorkspaceIngestState): void {
    clearRecoveryDeadline(state.indexRecovery);
    state.indexRecovery = null;
  }

  function discardConfigRecovery(state: WorkspaceIngestState): void {
    clearRecoveryDeadline(state.configRecovery);
    state.configRecovery = null;
  }

  function settleIndexRecovery(state: WorkspaceIngestState, recovery: TopicRecoveryState): void {
    if (state.indexRecovery !== recovery || !recovery.ackReceived) return;
    if (recovery.upgradeToSnapshot) {
      discardIndexRecovery(state);
      if (recovery.forceSnapshot) void subscribeIndexTopic(state, "snapshot-recovery-gap", true);
      else requestIndexRecovery(state, true);
      return;
    }
    if (recovery.frameApplied) {
      const followup = recovery.postRecoveryGapPending;
      discardIndexRecovery(state);
      if (followup) requestIndexRecovery(state, false);
      return;
    }
    if (recovery.frameDeadline) return;
    recovery.frameDeadline = setTimeout(() => {
      recovery.frameDeadline = null;
      if (!isLiveState(state) || state.indexRecovery !== recovery || recovery.frameApplied) return;
      discardIndexRecovery(state);
      if (!recovery.forceSnapshot) requestIndexRecovery(state, true);
      else void subscribeIndexTopic(state, "recovery-frame-timeout", true);
    }, PROTOCOL_V4_LIMITS.logicalFrameAssemblyTimeoutMs);
    recovery.frameDeadline.unref?.();
  }

  function settleConfigRecovery(state: WorkspaceIngestState, recovery: TopicRecoveryState): void {
    if (state.configRecovery !== recovery || !recovery.ackReceived) return;
    if (recovery.upgradeToSnapshot) {
      discardConfigRecovery(state);
      if (recovery.forceSnapshot) void subscribeConfigTopic(state, "snapshot-recovery-gap", true);
      else requestConfigRecovery(state, true);
      return;
    }
    if (recovery.frameApplied) {
      const followup = recovery.postRecoveryGapPending;
      discardConfigRecovery(state);
      if (followup) requestConfigRecovery(state, false);
      return;
    }
    if (recovery.frameDeadline) return;
    recovery.frameDeadline = setTimeout(() => {
      recovery.frameDeadline = null;
      if (!isLiveState(state) || state.configRecovery !== recovery || recovery.frameApplied) return;
      discardConfigRecovery(state);
      if (!recovery.forceSnapshot) requestConfigRecovery(state, true);
      else void subscribeConfigTopic(state, "recovery-frame-timeout", true);
    }, PROTOCOL_V4_LIMITS.logicalFrameAssemblyTimeoutMs);
    recovery.frameDeadline.unref?.();
  }

  function completeIndexRecoveryFrame(
    state: WorkspaceIngestState,
    deliveryKind: TopicDeliveryKind,
  ): void {
    if (deliveryKind !== "recovery" || !state.indexRecovery) return;
    state.indexRecovery.frameApplied = true;
    settleIndexRecovery(state, state.indexRecovery);
  }

  function completeConfigRecoveryFrame(
    state: WorkspaceIngestState,
    deliveryKind: TopicDeliveryKind,
  ): void {
    if (deliveryKind !== "recovery" || !state.configRecovery) return;
    state.configRecovery.frameApplied = true;
    settleConfigRecovery(state, state.configRecovery);
  }

  function requestIndexRecovery(state: WorkspaceIngestState, forceSnapshot = false): void {
    const subscriptionId = state.indexSubscriptionId;
    if (!subscriptionId || !isLiveState(state)) return;
    const active = state.indexRecovery;
    if (active) {
      if (forceSnapshot && !active.forceSnapshot) {
        active.upgradeToSnapshot = true;
        settleIndexRecovery(state, active);
      }
      return;
    }
    const effectiveForceSnapshot =
      forceSnapshot || !state.indexHasAppliedBase || state.indexLogEpoch === null;
    const recovery: TopicRecoveryState = {
      generation: ++state.indexRecoveryGeneration,
      subscriptionId,
      forceSnapshot: effectiveForceSnapshot,
      ackReceived: false,
      frameApplied: false,
      upgradeToSnapshot: false,
      postRecoveryGapPending: false,
      frameDeadline: null,
    };
    state.indexRecovery = recovery;
    const base = effectiveForceSnapshot
      ? null
      : { logEpoch: state.indexLogEpoch!, seq: state.indexSeq };
    void agentService
      .resyncSessionsIndexV4({
        ...state.target,
        subscriptionId,
        base,
        runtimePolicy: "existing-only",
        ...(effectiveForceSnapshot ? { forceSnapshot: true } : {}),
      })
      .then((result) => {
        if (!isLiveState(state) || state.indexRecovery !== recovery) return;
        if (
          state.indexSubscriptionId !== subscriptionId ||
          result.ack.subscriptionId !== subscriptionId
        ) {
          discardIndexRecovery(state);
          void subscribeIndexTopic(state, "resync-ack-mismatch", true);
          return;
        }
        recovery.ackReceived = true;
        recovery.forceSnapshot ||= result.ack.mode === "snapshot";
        settleIndexRecovery(state, recovery);
      })
      .catch((error) => {
        if (!isLiveState(state) || state.indexRecovery !== recovery) return;
        discardIndexRecovery(state);
        logger.warn(
          undefined,
          `The task index sessions-index resync failed, switching to a fresh subscription workspace=${state.target.workspacePath}`,
          error,
        );
        void subscribeIndexTopic(state, "resync-failed", true);
      });
  }

  function requestConfigRecovery(state: WorkspaceIngestState, forceSnapshot = false): void {
    const subscriptionId = state.configSubscriptionId;
    if (!subscriptionId || !isLiveState(state)) return;
    const active = state.configRecovery;
    if (active) {
      if (forceSnapshot && !active.forceSnapshot) {
        active.upgradeToSnapshot = true;
        settleConfigRecovery(state, active);
      }
      return;
    }
    const effectiveForceSnapshot =
      forceSnapshot || !state.configHasAppliedBase || state.configLogEpoch === null;
    const recovery: TopicRecoveryState = {
      generation: ++state.configRecoveryGeneration,
      subscriptionId,
      forceSnapshot: effectiveForceSnapshot,
      ackReceived: false,
      frameApplied: false,
      upgradeToSnapshot: false,
      postRecoveryGapPending: false,
      frameDeadline: null,
    };
    state.configRecovery = recovery;
    const base = effectiveForceSnapshot
      ? null
      : { logEpoch: state.configLogEpoch!, seq: state.configSeq };
    void agentService
      .resyncWorkspaceConfigV4({
        ...state.target,
        subscriptionId,
        base,
        runtimePolicy: "existing-only",
        ...(effectiveForceSnapshot ? { forceSnapshot: true } : {}),
      })
      .then((result) => {
        if (!isLiveState(state) || state.configRecovery !== recovery) return;
        if (
          state.configSubscriptionId !== subscriptionId ||
          result.ack.subscriptionId !== subscriptionId
        ) {
          discardConfigRecovery(state);
          void subscribeConfigTopic(state, "resync-ack-mismatch", true);
          return;
        }
        recovery.ackReceived = true;
        recovery.forceSnapshot ||= result.ack.mode === "snapshot";
        settleConfigRecovery(state, recovery);
      })
      .catch((error) => {
        if (!isLiveState(state) || state.configRecovery !== recovery) return;
        discardConfigRecovery(state);
        logger.warn(
          undefined,
          `The task index workspace-config resync failed, switching to a fresh subscription workspace=${state.target.workspacePath}`,
          error,
        );
        void subscribeConfigTopic(state, "resync-failed", true);
      });
  }

  function handleIndexGap(state: WorkspaceIngestState, deliveryKind: TopicDeliveryKind): void {
    if (deliveryKind === "recovery") {
      const recovery = state.indexRecovery;
      if (!recovery) return;
      if (recovery.forceSnapshot) {
        // A forced snapshot that still has a gap means the current same-sub stream can no longer be proven,
        // so do not keep guessing at splicing; switch to a new-generation snapshot subscription for that topic.
        discardIndexRecovery(state);
        void subscribeIndexTopic(state, "force-recovery-gap", true);
      } else {
        requestIndexRecovery(state, true);
      }
      return;
    }
    requestIndexRecovery(state);
  }

  function handleConfigGap(state: WorkspaceIngestState, deliveryKind: TopicDeliveryKind): void {
    if (deliveryKind === "recovery") {
      const recovery = state.configRecovery;
      if (!recovery) return;
      if (recovery.forceSnapshot) {
        discardConfigRecovery(state);
        void subscribeConfigTopic(state, "force-recovery-gap", true);
      } else {
        requestConfigRecovery(state, true);
      }
      return;
    }
    requestConfigRecovery(state);
  }

  function applySessionsIndexFrame(
    state: WorkspaceIngestState,
    frame: SessionsIndexTopicFrame,
    deliveryKind: TopicDeliveryKind,
  ): void {
    if (disposed) return;
    if (deliveryKind === "online" && state.indexRecovery && frame.payload.kind === "deltas") {
      if (state.indexRecovery.frameApplied && frame.toSeq > state.indexSeq) {
        state.indexRecovery.postRecoveryGapPending = true;
      }
      return;
    }
    if (frame.payload.kind === "snapshot") {
      if (deliveryKind === "online" && state.indexHasAppliedBase && frame.toSeq <= state.indexSeq) {
        return;
      }
      state.indexLogEpoch = frame.payload.snapshot.logEpoch;
      state.indexSeq = frame.toSeq;
      state.indexHasAppliedBase = true;
      const nextSummaries = new Map<string, SessionSummary>();
      for (const summary of frame.payload.snapshot.sessions) {
        nextSummaries.set(summary.sessionId, summary);
      }
      if (!state.seeded) {
        // First frame = silent baseline: no replay of historical terminal states and no list broadcast; only atomically fill missing rows,
        // so a remote/fresh-install empty sqlite does not end up with no stock forever on the pure V4 path.
        state.summaries = nextSummaries;
        state.seeded = true;
        state.hasActivityBaseline = true;
        reportActiveSessions();
        void seedMissingRowsFromInitialSnapshot(state, nextSummaries.values()).then(() =>
          reconcileSnapshotOmissions(state, frame.toSeq),
        );
        const generation = state.indexSubscriptionGeneration;
        void repairSubagentTaskIndex({
          target: state.target,
          visibleSessionIds: new Set(nextSummaries.keys()),
          agentService,
          taskIndexRepo,
          isCurrent: () => isLiveState(state) && state.indexSubscriptionGeneration === generation,
          onRemoved: () =>
            emitWorkspaceTaskListChanged(state.target, undefined, "task_meta_changed"),
        }).catch((error) => {
          logger.warn(
            undefined,
            `The sub-agent history list index repair failed workspace=${resolveWorkspaceKey(state.target)}`,
            error,
          );
        });
        completeIndexRecoveryFrame(state, deliveryKind);
        return;
      }
      // Gap-downgrade snapshot: process after diffing against the baseline, equivalent to re-delivering lost deltas (conflated semantics).
      const previousSummaries = state.summaries;
      state.summaries = new Map();
      for (const summary of nextSummaries.values()) {
        processSummary(state, previousSummaries.get(summary.sessionId), summary, deliveryKind);
      }
      state.hasActivityBaseline = true;
      reportActiveSessions();
      void reconcileSnapshotOmissions(state, frame.toSeq);
      completeIndexRecoveryFrame(state, deliveryKind);
      return;
    }
    if (!state.indexHasAppliedBase) {
      // A fresh task-index subscribe never carries a base; after the initial batch is lost entirely no delta can
      // establish a cold baseline. Only an owned snapshot can prove the full state.
      handleIndexGap(state, deliveryKind === "recovery" ? "recovery" : "online");
      return;
    }
    if (frame.toSeq <= state.indexSeq) {
      // Any fully validated recovery that has been covered by a later authoritative snapshot/online can confirm
      // delivery success; ordinary duplicate frames are still silently dropped.
      if (deliveryKind === "recovery" && state.indexHasAppliedBase) {
        completeIndexRecoveryFrame(state, deliveryKind);
      }
      return;
    }
    if (frame.fromSeq !== state.indexSeq) {
      handleIndexGap(state, deliveryKind);
      return;
    }
    for (const delta of frame.payload.deltas) {
      if (delta.op === "session.upserted") {
        processSummary(
          state,
          state.summaries.get(delta.session.sessionId),
          delta.session,
          deliveryKind,
        );
        continue;
      }
      // Write a deletion fact only for an explicit CLI delete event; absence from a snapshot cannot be used to delete a task.
      state.summaries.delete(delta.sessionId);
      const target = sessionTargetFrom(state.target, delta.sessionId);
      void taskFacts
        .removed({
          workspacePath: target.workspacePath,
          workspaceIdentity: target.workspaceIdentity,
          taskId: delta.sessionId,
        })
        .catch((error) => logger.warn(undefined, "Failed to sync the CLI deletion facts", error));
    }
    state.indexSeq = frame.toSeq;
    state.indexHasAppliedBase = true;
    reportActiveSessions();
    completeIndexRecoveryFrame(state, deliveryKind);
  }

  function applyWorkspaceConfigFrame(
    state: WorkspaceIngestState,
    frame: WorkspaceConfigTopicFrame,
    deliveryKind: TopicDeliveryKind,
  ): void {
    if (disposed) return;
    if (deliveryKind === "online" && state.configRecovery && frame.payload.kind === "deltas") {
      if (state.configRecovery.frameApplied && frame.toSeq > state.configSeq) {
        state.configRecovery.postRecoveryGapPending = true;
      }
      return;
    }
    if (frame.payload.kind === "snapshot") {
      if (
        deliveryKind === "online" &&
        state.configHasAppliedBase &&
        frame.toSeq <= state.configSeq
      ) {
        return;
      }
      state.configLogEpoch = frame.payload.snapshot.logEpoch;
      state.configSeq = frame.toSeq;
      state.configHasAppliedBase = true;
    } else {
      if (!state.configHasAppliedBase) {
        handleConfigGap(state, deliveryKind === "recovery" ? "recovery" : "online");
        return;
      }
      if (frame.toSeq <= state.configSeq) {
        if (deliveryKind === "recovery" && state.configHasAppliedBase) {
          completeConfigRecoveryFrame(state, deliveryKind);
        }
        return;
      }
      if (frame.fromSeq !== state.configSeq) {
        handleConfigGap(state, deliveryKind);
        return;
      }
      state.configSeq = frame.toSeq;
      state.configHasAppliedBase = true;
    }
    const config =
      frame.payload.kind === "snapshot"
        ? frame.payload.snapshot.config
        : frame.payload.deltas.at(-1)?.config;
    if (!config || config.configOptions.length === 0) {
      // An empty catalog (a subscription seed with no live session) is not sent down: if downstream useSparkConfig receives an empty
      // configOptions it clears the chat toolbar's model catalog.
      completeConfigRecoveryFrame(state, deliveryKind);
      return;
    }
    // The v4 payload is aligned with the SparkConfigOption structure (backed by the shared golden tests), passed straight through with zero mapping,
    // so the downstream workspace_config_options_update consumers (useSparkConfig, etc.) need no change.
    getWorkspaceEmitter({
      workspacePath: state.target.workspacePath,
      workspaceIdentity: state.target.workspaceIdentity,
    }).fire({
      type: "workspace_config_options_update",
      workspacePath: state.target.workspacePath,
      workspaceIdentity: state.target.workspaceIdentity,
      configOptions: config.configOptions,
    });
    completeConfigRecoveryFrame(state, deliveryKind);
  }

  function markAssemblyFault(
    state: WorkspaceIngestState,
    kind: "sessions-index" | "workspace-config",
    reasonCode: string,
    deliveryKind: TopicDeliveryKind | undefined,
  ): void {
    logger.warn(
      undefined,
      `task index ${kind} physical assembly failed reason=${reasonCode} workspace=${resolveWorkspaceKey(state.target)}`,
    );
    if (kind === "sessions-index") {
      if (deliveryKind === "online" && state.indexRecovery) {
        state.indexRecovery.postRecoveryGapPending ||= state.indexRecovery.frameApplied;
        return;
      }
      // An owned fault from a malformed deliveryKind must not be downgraded to online and leave an existing flight stuck;
      // if already recovering, escalate it as a recovery fault, otherwise start an ordinary same-sub resync.
      handleIndexGap(state, deliveryKind ?? (state.indexRecovery ? "recovery" : "online"));
    } else {
      if (deliveryKind === "online" && state.configRecovery) {
        state.configRecovery.postRecoveryGapPending ||= state.configRecovery.frameApplied;
        return;
      }
      handleConfigGap(state, deliveryKind ?? (state.configRecovery ? "recovery" : "online"));
    }
  }

  function scheduleAssemblyExpiry(state: WorkspaceIngestState): void {
    if (state.assemblyTimer) clearTimeout(state.assemblyTimer);
    const expiries = [state.indexAssembler.nextExpiryAt, state.configAssembler.nextExpiryAt].filter(
      (value): value is number => value !== null,
    );
    if (expiries.length === 0) {
      state.assemblyTimer = null;
      return;
    }
    const nextExpiryAt = Math.min(...expiries);
    const timer = setTimeout(
      () => {
        state.assemblyTimer = null;
        const now = Date.now();
        for (const event of state.indexAssembler.expire(now)) {
          if (event.kind === "fault") {
            markAssemblyFault(
              state,
              "sessions-index",
              event.fault.reasonCode,
              faultDeliveryKindOf(event),
            );
          }
        }
        for (const event of state.configAssembler.expire(now)) {
          if (event.kind === "fault") {
            markAssemblyFault(
              state,
              "workspace-config",
              event.fault.reasonCode,
              faultDeliveryKindOf(event),
            );
          }
        }
        scheduleAssemblyExpiry(state);
      },
      Math.max(0, nextExpiryAt - Date.now()),
    );
    timer.unref?.();
    state.assemblyTimer = timer;
  }

  function handleSessionsIndexWire(
    state: WorkspaceIngestState,
    wire: SessionsIndexTopicWireCandidate,
  ): void {
    if (disposed || wire.topic !== indexTopicFor(state)) return;
    // Ownership must precede assembly; a foreign sub must not occupy decoded staging.
    if (state.indexSubscriptionId === null) {
      if (state.indexPending) {
        stagePendingFrame(state, "sessions-index", state.indexPending, wire);
      }
      return;
    }
    if (wire.subscriptionId !== state.indexSubscriptionId) return;
    const events = state.indexAssembler.accept(wire);
    const fault = events.find((event) => event.kind === "fault");
    if (fault?.kind === "fault") {
      state.indexAssembler.abort(wire.topic, wire.subscriptionId);
      markAssemblyFault(
        state,
        "sessions-index",
        fault.fault.reasonCode,
        faultDeliveryKindOf(fault),
      );
    } else {
      for (const event of events) {
        if (event.kind === "complete") {
          applySessionsIndexFrame(state, event.frame, deliveryKindOf(event));
        }
      }
    }
    scheduleAssemblyExpiry(state);
  }

  function handleWorkspaceConfigWire(
    state: WorkspaceIngestState,
    wire: WorkspaceConfigTopicWireCandidate,
  ): void {
    if (disposed || wire.topic !== configTopicFor(state)) return;
    if (state.configSubscriptionId === null) {
      if (state.configPending) {
        stagePendingFrame(state, "workspace-config", state.configPending, wire);
      }
      return;
    }
    if (wire.subscriptionId !== state.configSubscriptionId) return;
    const events = state.configAssembler.accept(wire);
    const fault = events.find((event) => event.kind === "fault");
    if (fault?.kind === "fault") {
      state.configAssembler.abort(wire.topic, wire.subscriptionId);
      markAssemblyFault(
        state,
        "workspace-config",
        fault.fault.reasonCode,
        faultDeliveryKindOf(fault),
      );
    } else {
      for (const event of events) {
        if (event.kind === "complete") {
          applyWorkspaceConfigFrame(state, event.frame, deliveryKindOf(event));
        }
      }
    }
    scheduleAssemblyExpiry(state);
  }

  async function activateIndexSubscribe(
    state: WorkspaceIngestState,
    generation: number,
    pending: PendingTopicFrames<SessionsIndexTopicWireCandidate>,
    result: V4SessionsIndexSubscribeResult,
  ): Promise<void> {
    const stale =
      disposed ||
      generation !== state.indexSubscriptionGeneration ||
      pending.generation !== generation ||
      workspaceIngests.get(resolveWorkspaceKey(state.target)) !== state;
    if (stale) {
      discardPendingFrames(pending);
      // A runtime generation change may reuse a subscriptionId; a late old ACK must not
      // unsubscribe in reverse a same-id route already taken over by the new generation.
      if (state.indexSubscriptionId !== result.ack.subscriptionId) {
        await unsubscribeIndex(state, result.ack.subscriptionId);
      }
      return;
    }
    if (state.indexPending === pending) state.indexPending = null;
    if (pending.recoveryNeeded) {
      discardPendingFrames(pending);
      await unsubscribeIndex(state, result.ack.subscriptionId);
      if (generation === state.indexSubscriptionGeneration && isLiveState(state)) {
        void subscribeIndexTopic(state, "pre-ack-overflow", false);
      }
      return;
    }
    state.indexSubscriptionId = result.ack.subscriptionId;
    state.indexLogEpoch = result.ack.logEpoch;
    state.indexSeq = 0;
    // The epoch/seq0 of a subscribe ACK is only admission metadata; the initial physical
    // frame may not yet be fully assembled or may fail validation. A base exists only after a logical snapshot/delta is atomically applied.
    state.indexHasAppliedBase = false;
    discardIndexRecovery(state);
    state.indexRetryAttempt = 0;
    state.indexLastWarnAt = null;
    const frames = pending.recoveryNeeded ? [] : [...pending.frames];
    discardPendingFrames(pending);
    for (const frame of frames) {
      if (frame.subscriptionId === result.ack.subscriptionId) {
        handleSessionsIndexWire(state, frame);
      }
    }
  }

  async function activateConfigSubscribe(
    state: WorkspaceIngestState,
    generation: number,
    pending: PendingTopicFrames<WorkspaceConfigTopicWireCandidate>,
    result: V4WorkspaceConfigSubscribeResult,
  ): Promise<void> {
    const stale =
      disposed ||
      generation !== state.configSubscriptionGeneration ||
      pending.generation !== generation ||
      workspaceIngests.get(resolveWorkspaceKey(state.target)) !== state;
    if (stale) {
      discardPendingFrames(pending);
      if (state.configSubscriptionId !== result.ack.subscriptionId) {
        await unsubscribeConfig(state, result.ack.subscriptionId);
      }
      return;
    }
    if (state.configPending === pending) state.configPending = null;
    if (pending.recoveryNeeded) {
      discardPendingFrames(pending);
      await unsubscribeConfig(state, result.ack.subscriptionId);
      if (generation === state.configSubscriptionGeneration && isLiveState(state)) {
        void subscribeConfigTopic(state, "pre-ack-overflow", false);
      }
      return;
    }
    state.configSubscriptionId = result.ack.subscriptionId;
    state.configLogEpoch = result.ack.logEpoch;
    state.configSeq = 0;
    state.configHasAppliedBase = false;
    discardConfigRecovery(state);
    state.configRetryAttempt = 0;
    state.configLastWarnAt = null;
    const frames = pending.recoveryNeeded ? [] : [...pending.frames];
    discardPendingFrames(pending);
    for (const frame of frames) {
      if (frame.subscriptionId === result.ack.subscriptionId) {
        handleWorkspaceConfigWire(state, frame);
      }
    }
  }

  function scheduleIndexRetry(state: WorkspaceIngestState, retryKind: TopicRetryKind): void {
    if (!isLiveState(state) || state.indexRetryTimer) return;
    const delay =
      retryKind === "provider-not-ready"
        ? PROVIDER_NOT_READY_RETRY_MS
        : Math.min(1_000, 25 * 2 ** Math.min(state.indexRetryAttempt, 5));
    state.indexRetryAttempt += 1;
    const timer = setTimeout(() => {
      state.indexRetryTimer = null;
      if (isLiveState(state)) {
        void subscribeIndexTopic(
          state,
          retryKind === "provider-not-ready" ? "provider-not-ready-wait" : "retry",
          false,
        );
      }
    }, delay);
    timer.unref?.();
    state.indexRetryTimer = timer;
  }

  function scheduleConfigRetry(state: WorkspaceIngestState, retryKind: TopicRetryKind): void {
    if (!isLiveState(state) || state.configRetryTimer) return;
    const delay =
      retryKind === "provider-not-ready"
        ? PROVIDER_NOT_READY_RETRY_MS
        : Math.min(1_000, 25 * 2 ** Math.min(state.configRetryAttempt, 5));
    state.configRetryAttempt += 1;
    const timer = setTimeout(() => {
      state.configRetryTimer = null;
      if (isLiveState(state)) {
        void subscribeConfigTopic(
          state,
          retryKind === "provider-not-ready" ? "provider-not-ready-wait" : "retry",
          false,
        );
      }
    }, delay);
    timer.unref?.();
    state.configRetryTimer = timer;
  }

  async function subscribeIndexTopic(
    state: WorkspaceIngestState,
    reason: TopicSubscribeReason,
    unsubscribeActive: boolean,
  ): Promise<void> {
    if (!isLiveState(state)) return;
    if (state.indexRetryTimer) clearTimeout(state.indexRetryTimer);
    state.indexRetryTimer = null;
    const generation = ++state.indexSubscriptionGeneration;
    const previousSubscriptionId = state.indexSubscriptionId;
    state.indexSubscriptionId = null;
    discardIndexRecovery(state);
    clearIndexPendingState(state);
    if (unsubscribeActive && previousSubscriptionId) {
      await unsubscribeIndex(state, previousSubscriptionId);
      if (!isLiveState(state) || generation !== state.indexSubscriptionGeneration) return;
    }
    const indexPending = createPendingFrames<SessionsIndexTopicWireCandidate>(generation);
    state.indexPending = indexPending;
    try {
      const result = await agentService.subscribeSessionsIndexV4({
        ...state.target,
        visibility: "background",
        subscriberScope: TASK_INDEX_SUBSCRIBER_SCOPE,
        runtimePolicy: "existing-only",
      });
      await activateIndexSubscribe(state, generation, indexPending, result);
    } catch (error) {
      if (isLiveState(state) && state.indexSubscriptionGeneration === generation) {
        clearIndexPendingState(state);
        if (isRuntimeUnavailableError(error)) {
          if (state.runtimeGeneration !== null) {
            suspendWorkspaceAfterRuntimeUnavailable(
              resolveWorkspaceKey(state.target),
              state.runtimeGeneration,
            );
          }
          return;
        }
        const retryKind = isProviderNotReadyError(error) ? "provider-not-ready" : "transient";
        logTopicSubscribeFailure(state, "sessions-index", reason, error, retryKind);
        scheduleIndexRetry(state, retryKind);
      }
    }
  }

  async function subscribeConfigTopic(
    state: WorkspaceIngestState,
    reason: TopicSubscribeReason,
    unsubscribeActive: boolean,
  ): Promise<void> {
    if (!isLiveState(state)) return;
    if (state.configRetryTimer) clearTimeout(state.configRetryTimer);
    state.configRetryTimer = null;
    const generation = ++state.configSubscriptionGeneration;
    const previousSubscriptionId = state.configSubscriptionId;
    state.configSubscriptionId = null;
    discardConfigRecovery(state);
    clearConfigPendingState(state);
    if (unsubscribeActive && previousSubscriptionId) {
      await unsubscribeConfig(state, previousSubscriptionId);
      if (!isLiveState(state) || generation !== state.configSubscriptionGeneration) return;
    }
    const configPending = createPendingFrames<WorkspaceConfigTopicWireCandidate>(generation);
    state.configPending = configPending;
    try {
      const result = await agentService.subscribeWorkspaceConfigV4({
        ...state.target,
        visibility: "background",
        subscriberScope: TASK_INDEX_SUBSCRIBER_SCOPE,
        runtimePolicy: "existing-only",
      });
      await activateConfigSubscribe(state, generation, configPending, result);
    } catch (error) {
      if (isLiveState(state) && state.configSubscriptionGeneration === generation) {
        clearConfigPendingState(state);
        if (isRuntimeUnavailableError(error)) {
          if (state.runtimeGeneration !== null) {
            suspendWorkspaceAfterRuntimeUnavailable(
              resolveWorkspaceKey(state.target),
              state.runtimeGeneration,
            );
          }
          return;
        }
        const retryKind = isProviderNotReadyError(error) ? "provider-not-ready" : "transient";
        logTopicSubscribeFailure(state, "workspace-config", reason, error, retryKind);
        scheduleConfigRetry(state, retryKind);
      }
    }
  }

  function ensureWorkspaceFrameListeners(state: WorkspaceIngestState): void {
    if (!isLiveState(state) || state.frameListenersInstalled) return;
    const workspace = state.target;
    // A dormant state skips the first establish and goes straight to
    // resubscribe once the runtime is available; if the default listener already exists, the initial
    // frame right behind the response in the same read has no consumer. The listener must be installed synchronously before any subscribe and reused across runtime generations.
    state.disposables.push(
      agentService.onDynamicSessionsIndexFrame(workspace)((frame) =>
        handleSessionsIndexWire(state, frame),
      ),
      agentService.onDynamicWorkspaceConfigFrame(workspace)((frame) =>
        handleWorkspaceConfigWire(state, frame),
      ),
    );
    state.frameListenersInstalled = true;
  }

  async function establishWorkspaceSubscriptions(state: WorkspaceIngestState): Promise<void> {
    // Attach the frame listener before starting the subscription: within the same stdio read the response promise resolves first, then synchronously fires
    // the initial notification while the await continuation has not yet run; so the handler must stage frames,
    // and "the byte response came first" must not be mistaken for "the subscriptionId is already in effect in JS state".
    ensureWorkspaceFrameListeners(state);
    await Promise.all([
      subscribeIndexTopic(state, "initial", false),
      subscribeConfigTopic(state, "initial", false),
    ]);
  }

  /**
   * (CLI reconnect resubscribe): after the agent process changes generation, all subscriptions in CLI memory are lost and no
   * gap frame will arrive (the subscription silently dies), and the placeholder early return in ensureWorkspaceSubscription will not resubscribe either.
   * Here subscribe is re-sent by workspaceKey: the frame listener hangs on the workspace-level persistent emitter
   * (agentService wireClient reconnects automatically on a generation change), so only the subscriptionId gate needs refreshing;
   * the new snapshot frame converges on the already seeded baseline via the existing "gap-downgrade snapshot" diff path.
   */
  function resubscribeWorkspaceAfterRuntimeRestart(workspaceKey: string): void {
    if (disposed) return;
    const state = workspaceIngests.get(workspaceKey);
    if (!state) return;
    ensureWorkspaceFrameListeners(state);
    // Previously the two topics shared a Promise.all generation, and a transient failure on one side would
    // revoke the other side's already successful new subscription. Now each does its own fresh subscribe + backoff retry.
    void subscribeIndexTopic(state, "runtime-restart", false);
    void subscribeConfigTopic(state, "runtime-restart", false);
  }

  const availableRuntimeGenerationByWorkspaceKey = new Map<string, number>();
  const hasRuntimeLifecycle = Boolean(agentService.onAgentRuntimeLifecycle);

  function suspendWorkspaceAfterRuntimeUnavailable(workspaceKey: string, generation: number): void {
    const state = workspaceIngests.get(workspaceKey);
    if (!state || state.runtimeGeneration !== generation) return;
    state.runtimeGeneration = null;
    state.hasActivityBaseline = false;
    reportActiveSessions();
    state.indexSubscriptionGeneration += 1;
    state.configSubscriptionGeneration += 1;
    state.indexRecoveryGeneration += 1;
    state.configRecoveryGeneration += 1;
    if (state.indexRetryTimer) clearTimeout(state.indexRetryTimer);
    if (state.configRetryTimer) clearTimeout(state.configRetryTimer);
    state.indexRetryTimer = null;
    state.configRetryTimer = null;
    discardIndexRecovery(state);
    discardConfigRecovery(state);
    clearPendingState(state);
    // Calling unsubscribe/retry after the runtime has exited would re-enter getClient.
    // unavailable clears only local ownership; the subscriptions inside the CLI were destroyed with the process, so no cleanup RPC is sent.
    state.indexSubscriptionId = null;
    state.configSubscriptionId = null;
  }

  const runtimeLifecycleDisposable = agentService.onAgentRuntimeLifecycle?.((event) => {
    if (disposed) return;
    if (event.state === "unavailable") {
      if (
        availableRuntimeGenerationByWorkspaceKey.get(event.workspaceKey) ===
        event.runtimeIdentity.generation
      ) {
        availableRuntimeGenerationByWorkspaceKey.delete(event.workspaceKey);
      }
      suspendWorkspaceAfterRuntimeUnavailable(event.workspaceKey, event.runtimeIdentity.generation);
      return;
    }

    availableRuntimeGenerationByWorkspaceKey.set(
      event.workspaceKey,
      event.runtimeIdentity.generation,
    );
    const existing = workspaceIngests.get(event.workspaceKey);
    if (!existing) {
      ensureWorkspaceSubscription({
        workspacePath: event.workspacePath,
        workspaceIdentity: event.workspaceIdentity,
      });
      return;
    }
    if (existing.runtimeGeneration === event.runtimeIdentity.generation) return;
    existing.runtimeGeneration = event.runtimeIdentity.generation;
    existing.hasActivityBaseline = false;
    reportActiveSessions();
    resubscribeWorkspaceAfterRuntimeRestart(event.workspaceKey);
  });

  // Old test fixtures/hosts without a lifecycle keep restart compatibility; production goes only through available/unavailable.
  const runtimeRestartedDisposable = hasRuntimeLifecycle
    ? undefined
    : agentService.onAgentRuntimeRestarted?.((event) => {
        const state = workspaceIngests.get(event.workspaceKey);
        if (state) state.hasActivityBaseline = false;
        reportActiveSessions();
        resubscribeWorkspaceAfterRuntimeRestart(event.workspaceKey);
      });

  function ensureWorkspaceSubscription(target: SparkAgentWorkspaceTarget): void {
    if (disposed) {
      return;
    }
    if (!target.workspacePath) {
      return;
    }
    const key = resolveWorkspaceKey(target);
    if (workspaceIngests.has(key)) {
      return;
    }
    const state: WorkspaceIngestState = {
      target: {
        workspacePath: target.workspacePath,
        workspaceIdentity: target.workspaceIdentity,
      },
      runtimeGeneration: availableRuntimeGenerationByWorkspaceKey.get(key) ?? null,
      indexSubscriptionId: null,
      configSubscriptionId: null,
      indexSubscriptionGeneration: 0,
      configSubscriptionGeneration: 0,
      indexPending: null,
      configPending: null,
      indexLogEpoch: null,
      indexSeq: 0,
      configLogEpoch: null,
      configSeq: 0,
      indexHasAppliedBase: false,
      configHasAppliedBase: false,
      indexRecovery: null,
      configRecovery: null,
      indexRecoveryGeneration: 0,
      configRecoveryGeneration: 0,
      indexRetryTimer: null,
      configRetryTimer: null,
      indexRetryAttempt: 0,
      configRetryAttempt: 0,
      indexLastWarnAt: null,
      configLastWarnAt: null,
      summaries: new Map(),
      hasActivityBaseline: false,
      seeded: false,
      frameListenersInstalled: false,
      disposables: [],
      indexAssembler: new TopicWireFrameAssembler(sessionsIndexTopicFrameSchema),
      configAssembler: new TopicWireFrameAssembler(workspaceConfigTopicFrameSchema),
      assemblyTimer: null,
    };
    // Write the placeholder into the Map first, so concurrent calls during subscription setup do not subscribe twice.
    workspaceIngests.set(key, state);
    // When a lifecycle is available, a workspace missing a runtime keeps only a dormant placeholder; a passive observer
    // must not start the CLI. Old hosts without a lifecycle keep the compatible explicit-ensure behavior.
    if (!hasRuntimeLifecycle || state.runtimeGeneration !== null) {
      void establishWorkspaceSubscriptions(state);
    }
  }

  async function syncSnapshotAndBroadcast(
    snapshot: SparkSessionStateSnapshot,
    options: {
      modelOverride?: string;
      thoughtLevelOverride?: string;
      unreadSignal?: SparkWorkspaceTaskListChanged["unreadSignal"];
      broadcastReason: SparkWorkspaceTaskListChanged["reason"] | null;
    },
  ): Promise<SparkTaskMeta> {
    if (isAuxiliarySessionKind(snapshot.session.sessionKind))
      return {
        ...snapshot.session.workspace,
        taskId: snapshot.session.sessionId,
        traceId: snapshot.session.traceId ?? generateTraceId(snapshot.session.sessionId),
        title: snapshot.session.title,
        createdAt: snapshot.session.createdAt,
        updatedAt: snapshot.session.updatedAt,
        ...buildPresentationFromSnapshot(snapshot, options),
      };
    const target = { ...snapshot.session.workspace, taskId: snapshot.session.sessionId };
    if (hasUserVisibleContent(snapshot)) {
      await refreshSessionFacts({
        ...snapshot.session.workspace,
        sessionId: snapshot.session.sessionId,
      });
    }
    const presentation = buildPresentationFromSnapshot(snapshot, options);
    // Bugfix: also index the visible chat body in snapshot.messages,
    // so TaskSearchDialog body search can hit it; old sqlite rows get backfilled naturally the next time they come through here.
    const searchableText = buildSearchableTextFromSnapshot(snapshot);
    const persisted = await taskIndexRepo.updateTaskPresentation({
      ...target,
      presentation,
      searchableText,
    });
    // A lazily persisted draft has no CLI row; return only this call's display values and create no index facts.
    if (!persisted)
      return {
        ...target,
        traceId: snapshot.session.traceId ?? generateTraceId(target.taskId),
        title: snapshot.session.title,
        createdAt: snapshot.session.createdAt,
        updatedAt: snapshot.session.updatedAt,
        ...presentation,
      };
    // An empty draft is not a persistent session, so it must not create a list row or a task-change broadcast early.
    if (!hasUserVisibleContent(snapshot) || options.broadcastReason === null) return persisted;
    emitWorkspaceTaskListChanged(
      {
        workspacePath: persisted.workspacePath,
        workspaceIdentity: persisted.workspaceIdentity,
        taskId: persisted.taskId,
      },
      persisted,
      options.broadcastReason,
      options.unreadSignal ? { unreadSignal: options.unreadSignal } : undefined,
    );
    return persisted;
  }

  async function syncTaskModel(
    target: SparkAgentSessionTarget,
    model: string,
  ): Promise<SparkTaskMeta | null> {
    const normalizedModel = model.trim();
    if (!normalizedModel) {
      return null;
    }
    try {
      return await taskIndexRepo.updateTaskPresentation({
        workspacePath: target.workspacePath,
        workspaceIdentity: target.workspaceIdentity,
        taskId: target.sessionId,
        presentation: { model: normalizedModel },
      });
    } catch (error) {
      logger.warn(undefined, `Failed to sync the task model to the task index taskId=${target.sessionId}`, error);
      return null;
    }
  }

  return {
    activeTaskRefs() {
      return [...workspaceIngests.values()].flatMap((state) =>
        [...state.summaries.values()]
          .filter((summary) => !isTerminalPhase(summary.phase))
          .map((summary) => ({ ...state.target, taskId: summary.sessionId })),
      );
    },
    ensureWorkspaceSubscription,

    ensureSessionSubscription(target: SparkAgentSessionTarget): void {
      if (!target.sessionId || !target.workspacePath) {
        return;
      }
      ensureWorkspaceSubscription({
        workspacePath: target.workspacePath,
        workspaceIdentity: target.workspaceIdentity,
      });
    },

    mutateSessionFacts,
    syncSnapshotAndBroadcast,

    syncTaskModel,

    emitWorkspaceTaskListChanged,

    getWorkspaceEmitter,

    onDynamicWorkspaceEvent(workspace: WorkspaceEventInput) {
      // Mounting the task list calls this entry for all restored workspaces. Listening to events does not mean
      // the user is using that workspace, so activating sessions-index or starting the Agent is forbidden here.
      return getWorkspaceEmitter(workspace).event;
    },

    onSessionTerminalEvent: terminalEventEmitter.event,

    onSessionReadyEvent: readyEventEmitter.event,

    disposeAll(): void {
      disposed = true;
      for (const state of workspaceIngests.values()) {
        state.indexSubscriptionGeneration += 1;
        state.configSubscriptionGeneration += 1;
        state.indexRecoveryGeneration += 1;
        state.configRecoveryGeneration += 1;
        if (state.indexRetryTimer) clearTimeout(state.indexRetryTimer);
        if (state.configRetryTimer) clearTimeout(state.configRetryTimer);
        state.indexRetryTimer = null;
        state.configRetryTimer = null;
        discardIndexRecovery(state);
        discardConfigRecovery(state);
        clearPendingState(state);
        clearActiveSubscriptions(state);
        for (const disposable of state.disposables) {
          try {
            disposable.dispose();
          } catch {
            // Ignore dispose exceptions, so every subscription still gets a release attempt.
          }
        }
      }
      workspaceIngests.clear();
      reportActiveSessions();
      for (const emitter of workspaceEmitters.values()) {
        emitter.dispose();
      }
      workspaceEmitters.clear();
      terminalEventEmitter.dispose();
      readyEventEmitter.dispose();
      runtimeLifecycleDisposable?.dispose();
      runtimeRestartedDisposable?.dispose();
      availableRuntimeGenerationByWorkspaceKey.clear();
    },
  };
}

function buildPresentationFromSnapshot(
  snapshot: SparkSessionStateSnapshot,
  options?: {
    modelOverride?: string;
    thoughtLevelOverride?: string;
  },
): Pick<SparkTaskMeta, "mode" | "model" | "thoughtLevel" | "lastError" | "target"> {
  const modelOverride = options?.modelOverride?.trim();
  const thoughtLevelOverride = options?.thoughtLevelOverride?.trim();
  const meta: Pick<SparkTaskMeta, "mode" | "model" | "thoughtLevel" | "lastError" | "target"> = {
    mode: fromSparkMode(snapshot.session.mode),
    // When the user explicitly switches model or the historical model is unavailable, the session operation already carries the new available model.
    // In such cases the sqlite task model must be overwritten in sync, otherwise the next resume would still start from the deleted historical model;
    // an ordinary historical snapshot still prefers the most recent message's model, to avoid a wrongly polluted settings.current polluting the index in reverse.
    model: modelOverride || formatTaskMetaModelSelectionFromSnapshot(snapshot),
    // When a historical task is resumed, snapshot.settings.thoughtLevel may still be the latest value of the same workspace's draft state.
    // When the resume entry already carries a task-local thoughtLevel, sqlite must write the entry value, so the next open is not polluted again.
    thoughtLevel: thoughtLevelOverride || snapshot.settings.thoughtLevel.current,
    lastError: snapshot.projection.lastError
      ? {
          code: snapshot.projection.lastError.code ?? snapshot.projection.lastError.type,
          ...(snapshot.projection.lastError.detail
            ? { detail: snapshot.projection.lastError.detail }
            : {}),
          // The sessions-index terminal resync and the task service snapshot must share the same
          // lastError attribution, otherwise the error attribution of the cold and hot read paths drifts apart.
          ...(snapshot.projection.lastError.attribution
            ? { attribution: snapshot.projection.lastError.attribution }
            : {}),
          message: snapshot.projection.lastError.message,
        }
      : undefined,
  };
  if (Object.prototype.hasOwnProperty.call(snapshot.projection, "target")) {
    // An absent target field means this snapshot provided no goal info and must not overwrite the old index;
    // only null means the DB explicitly has no goal, and the goal in the task-index must be cleared.
    meta.target = snapshot.projection.target
      ? fromSparkGoal(snapshot.projection.target)
      : snapshot.projection.target;
  }
  return meta;
}

// Bugfix: right after createSession returns, the snapshot has neither a real title nor a user message,
// and broadcasting such a "blank session" makes the sidebar flash a "New session" placeholder first.
// Here we judge "whether there is already user-visible content"; if not, write only sqlite without broadcasting, and broadcast when the real title arrives.
function hasUserVisibleContent(snapshot: SparkSessionStateSnapshot): boolean {
  const title = snapshot.session.title?.trim() ?? "";
  if (title && !isSparkGoalContinuationReminderText(title)) {
    return true;
  }
  if (snapshot.projection.target?.objective.trim()) {
    return true;
  }
  return snapshot.messages.some((message) => {
    if (message.info.role !== "user") return false;
    if (isSparkModelOnlySyntheticUserMessage(message)) return false;
    return message.parts.some((part) => part.type === "text" && part.text.trim().length > 0);
  });
}

const TASK_SEARCH_TEXT_MAX_CHARS = 200_000;

// Global session search indexes only the chat body visible by default, excluding the thinking process, tool calls and compaction collapsed regions.
// The assistant now stores one text part per text block (apps/spark-cli/docs/design/v2/model/assistant-block-order.md).
// First concatenate them directly in order to restore the content of the single text part from before the change, then process by the original rules;
// taking only the last part would miss the body text before tool calls.
function buildSearchableTextFromSnapshot(snapshot: SparkSessionStateSnapshot): string {
  const parts: string[] = [];
  let total = 0;
  // /goal auto-continue persists an internal system-reminder as a runtime user turn;
  // that content is model-only input, not a user-visible query, and must not be written into the sidebar search body.
  for (const message of getSparkUserVisibleMessages(snapshot.messages, {
    target: snapshot.projection.target,
  })) {
    const textParts = message.parts.filter(
      (part): part is Extract<SparkMessagePart, { type: "text" }> => part.type === "text",
    );
    if (textParts.length === 0) {
      continue;
    }
    const texts =
      message.info.role === "assistant"
        ? [textParts.map((part) => part.text).join("")]
        : textParts.map((part) => part.text);
    for (const text of texts) {
      const content = text.trim();
      if (!content) {
        continue;
      }
      parts.push(content);
      total += content.length;
      if (total >= TASK_SEARCH_TEXT_MAX_CHARS) {
        break;
      }
    }
    if (total >= TASK_SEARCH_TEXT_MAX_CHARS) {
      break;
    }
  }
  // Key business logic: cap by truncation, so a long task does not inflate tasks-index.sqlite enough to affect startup and list queries.
  return parts.join("\n").slice(0, TASK_SEARCH_TEXT_MAX_CHARS);
}

function fromSparkMode(mode: SparkSessionMode): SparkTaskMode {
  return mode === "build" ? "build" : mode;
}

function fromSparkGoal(
  goal: NonNullable<SparkSessionStateSnapshot["projection"]["target"]>,
): SparkTaskGoal {
  return {
    sessionID: goal.sessionId,
    targetID: goal.targetId,
    objective: goal.objective,
    summaryTitle: goal.summaryTitle,
    status: goal.status,
    tokenBudget: goal.tokenBudget,
    tokensUsed: goal.tokensUsed,
    timeUsedSeconds: goal.timeUsedSeconds,
    time: {
      created: goal.createdAt,
      updated: goal.updatedAt,
    },
  };
}
