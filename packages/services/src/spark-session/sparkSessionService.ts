/* eslint-disable max-lines -- sparkSessionService aggregates desktop-continuous session operations, draft lifecycle and task index sync boundaries; splitting requires a separate design. */
import type { ISparkAgentService } from "#src/spark-agent/sparkAgent.js";
import type { SparkTaskIndexSyncer } from "#src/spark-agent/sparkTaskIndexSyncer.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import {
  createSessionTraceId,
  type SparkSessionStateSnapshot,
  type SparkWorkspaceTaskListChanged,
} from "@spark/shared";
import type {
  ISparkSessionService,
  SparkSessionCreateParams,
  SparkSessionEventsParams,
  SparkSessionListParams,
  SparkSessionMessagesParams,
  SparkSessionReadParams,
  SparkSessionReadWorkspacePresentationParams,
  SparkSessionResumeParams,
  SparkSessionSetModeParams,
  SparkSessionListStagedAiCommentsParams,
  SparkSessionResolveStagedAiCommentParams,
  SparkSessionSetModelParams,
  SparkSessionSetThoughtLevelParams,
  SparkTaskTarget,
  SparkSessionWorkspaceTarget,
} from "#src/spark-session/sparkSession.js";
import { formatModelPickerValue } from "#src/spark-agent/zcodeConfigOptions.js";
import { createSparkSessionApiRetryRuntimeTracker } from "#src/spark-session/sparkSessionApiRetry.js";
import { appendWorkspaceToFilesystemMcpServers } from "#src/session/mcpWorkspaceScope.js";
import { repairEmptyImportedClaudeSessionSnapshot } from "#src/spark-session/importedClaudeSessionRepair.js";
import { createSparkDeferredDraftRegistry } from "#src/spark-session/sparkSessionDraftRegistry.js";
import type { CuaProductMcpServerResolver } from "#src/cua-permission-broker/index.js";

const logger = createServiceLogger("spark-session-service");

interface CreateSparkSessionServiceOptions {
  agentService: ISparkAgentService;
  /**
   * Background task index sqlite syncer. Once injected, every time a session is created/resumed/sent a prompt or
   * subscribed to events, the syncer is notified to maintain the shadow subscription, ensuring that on the desktop-continuous path
   * sqlite can still converge with runtime state; also, after every operation that changes session state completes,
   * it actively syncs the latest snapshot to sqlite and broadcasts workspace_task_list_changed,
   * so the sidebar list immediately sees the first_input title and the updatedAt ordering refresh.
   */
  taskIndexSyncer?: SparkTaskIndexSyncer;
  cuaProductMcpServerResolver?: CuaProductMcpServerResolver;
}

export function createSparkSessionService({
  agentService,
  taskIndexSyncer,
  cuaProductMcpServerResolver,
}: CreateSparkSessionServiceOptions): ISparkSessionService {
  const { withApiRetryRuntime } = createSparkSessionApiRetryRuntimeTracker();
  const deferredDraftSessions = createSparkDeferredDraftRegistry();

  function notifySyncer(target: SparkTaskTarget): void {
    if (!taskIndexSyncer) {
      return;
    }
    taskIndexSyncer.ensureSessionSubscription({
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      sessionId: target.sessionId,
    });
  }

  function getSessionSnapshotDiagnostics(snapshot: SparkSessionStateSnapshot) {
    // Log diagnostics must not assume that test mocks or future partial snapshots always carry the full messages/pendingRequestIds.
    // The reason is that the business result of readSession is already validated by the agent layer, and the service layer here only records observation fields; if reading for the log threw, it would in turn interrupt
    // desktop-continuous snapshot recovery. Here only empty-array counting is applied to diagnostic values, and the snapshot body returned to the UI is not modified.
    const messages = Array.isArray(snapshot.messages) ? snapshot.messages : [];
    const pendingRequestIds = Array.isArray(snapshot.runtime.pendingRequestIds)
      ? snapshot.runtime.pendingRequestIds
      : [];
    return {
      activeTurnId: snapshot.runtime.activeTurnId ?? null,
      eventSeq: snapshot.runtime.eventSeq,
      messageCount: messages.length,
      pendingRequestCount: pendingRequestIds.length,
      sessionStatus: snapshot.session.status,
      stateRevision: snapshot.runtime.stateRevision,
    };
  }

  function readSnapshotAvailableThoughtLevels(
    snapshot: SparkSessionStateSnapshot,
  ): Set<string> | null {
    const thoughtLevel = snapshot.settings.thoughtLevel;
    if (!thoughtLevel.enabled) {
      return new Set();
    }
    const available = Array.isArray(thoughtLevel.available)
      ? (thoughtLevel.available as readonly unknown[])
      : [];
    if (available.length === 0) {
      return null;
    }
    const values = available
      .map((option) => {
        if (typeof option === "string") {
          return option.trim();
        }
        if (typeof option === "object" && option !== null && "value" in option) {
          const value = (option as { value?: unknown }).value;
          return typeof value === "string" ? value.trim() : "";
        }
        return "";
      })
      .filter((value) => value.length > 0);
    return values.length > 0 ? new Set(values) : null;
  }

  function canReplayThoughtLevelFromResumeSnapshot(params: {
    snapshot: SparkSessionStateSnapshot;
    thoughtLevel: string;
  }): boolean {
    const availableThoughtLevels = readSnapshotAvailableThoughtLevels(params.snapshot);
    return availableThoughtLevels === null || availableThoughtLevels.has(params.thoughtLevel);
  }

  // sparkSessionService is the main desktop-continuous path; after a state change it must
  // broadcast the snapshot, otherwise sqlite stays forever at the "New session" written at createSession time, and the sidebar never receives
  // workspace_task_list_changed. The old write paths (send/steer/fork/compact/rewind pass-through)
  // have been deleted, leaving only lifecycle and config ops such as createSession/resumeSession/setModel calling this method.
  async function broadcastSnapshot(
    snapshot: SparkSessionStateSnapshot,
    tag: string,
    options: {
      modelOverride?: string;
      thoughtLevelOverride?: string;
      moveGroupedTaskToTop?: boolean;
      /** Design correction: required; the emit point must declare the change category. */
      broadcastReason: SparkWorkspaceTaskListChanged["reason"];
    },
  ): Promise<void> {
    if (!taskIndexSyncer) {
      return;
    }
    try {
      // Troubleshooting log (the left list refreshes with input box operations): confirms which lifecycle op (setModel/createSession/resumeSession) triggered the snapshot broadcast.
      logger.debug(
        undefined,
        `[list-refresh-trace] broadcastSnapshot tag=${tag} taskId=${snapshot.session.sessionId}`,
      );
      await taskIndexSyncer.syncSnapshotAndBroadcast(snapshot, options);
    } catch (error) {
      logger.warn(
        undefined,
        `[zcode-session-service] ${tag} syncSnapshotAndBroadcast failed taskId=${snapshot.session.sessionId}`,
        error,
      );
    }
  }

  async function repairEmptyImportedClaudeSession(
    snapshot: SparkSessionStateSnapshot,
    params: SparkSessionResumeParams | SparkSessionReadParams,
  ): Promise<SparkSessionStateSnapshot> {
    return withApiRetryRuntime(
      await repairEmptyImportedClaudeSessionSnapshot({
        agentService,
        snapshot,
        target: params,
      }),
    );
  }

  async function withResolvedMcpServers<
    T extends SparkSessionCreateParams | SparkSessionResumeParams,
  >(params: T): Promise<T> {
    const mcpServers = appendWorkspaceToFilesystemMcpServers(
      params.mcpServers,
      params.workspacePath,
    );
    const resolvedMcpServers = cuaProductMcpServerResolver
      ? await cuaProductMcpServerResolver.resolveMcpServers(mcpServers, {
          workspacePath: params.workspacePath,
        })
      : mcpServers;
    if (resolvedMcpServers === params.mcpServers) {
      return params;
    }
    // The desktop-continuous session path bypasses the legacy task adapter, and previously did not run
    // the workspace injection of the filesystem MCP, so the same MCP lacked current-project authorization on the first send of a direct session.
    // Only the temporary parameters sent to the runtime are changed here, and user config is not written back, to avoid polluting cross-workspace MCP settings;
    // the product CUA broker socket/token is likewise injected only into runtime parameters.
    return { ...params, mcpServers: resolvedMcpServers };
  }

  return {
    async initializeWorkspace(params: SparkSessionWorkspaceTarget) {
      const result = await agentService.initialize(params);
      // The v4 ingestion of the task index (sessions-index/workspace-config) is
      // a workspace-level resident subscription. The v4 command path (createSession/sendText go through v4/command)
      // no longer passes through this service's session operation entries, so the subscription must be established at the workspace warm-up point,
      // otherwise the terminal state/title/config catalog of pure v4 sessions never reaches sqlite and the workspace broadcast.
      if (result.available && taskIndexSyncer) {
        taskIndexSyncer.ensureWorkspaceSubscription({
          workspacePath: params.workspacePath,
          workspaceIdentity: params.workspaceIdentity,
        });
      }
      return result;
    },

    getWorkspaceRuntimeIdentity(params: SparkSessionWorkspaceTarget) {
      return agentService.getWorkspaceRuntimeIdentity(params);
    },

    readWorkspacePresentation(params: SparkSessionReadWorkspacePresentationParams) {
      return agentService.readWorkspacePresentation(params);
    },

    async createSession(params: SparkSessionCreateParams) {
      const startedAt = Date.now();
      const sessionTraceId = params.sessionTraceId ?? createSessionTraceId();
      const agentParams = await withResolvedMcpServers({ ...params, sessionTraceId });
      logger.info(sessionTraceId, "[zcode-session-service] createSession allocated a session trace", {
        persistence: agentParams.persistence,
        workspaceIdentity: agentParams.workspaceIdentity,
        workspacePath: agentParams.workspacePath,
      });
      const snapshot = await agentService.createSession(agentParams);
      logger.info(sessionTraceId, "[zcode-session-service] createSession agent returned", {
        durationMs: Date.now() - startedAt,
        mcpServerCount: agentParams.mcpServers?.length ?? 0,
        persistence: agentParams.persistence,
        snapshotTraceId: snapshot.session.traceId ?? null,
        sessionId: snapshot.session.sessionId,
        workspaceIdentity: agentParams.workspaceIdentity,
        workspacePath: agentParams.workspacePath,
      });
      if (agentParams.persistence === "deferred") {
        // A draft session before sending exists only to let the toolbar and the agent runtime share the same state.
        // Such an empty session must not enter the app's task index sqlite, otherwise the sidebar/search would show sessions with no user input.
        // The draft is also recorded, so later state changes such as setModel must likewise be kept out of the task index.
        deferredDraftSessions.remember(agentParams, snapshot);
        return snapshot;
      }
      // The desktop-continuous path does not pass through the Spark task adapter, and the sqlite task index relies entirely on
      // the syncer's shadow subscription to refresh. Ensure immediately after createSession succeeds, so the subscription is in place
      // before the first subsequent runtime event arrives.
      notifySyncer({
        workspacePath: snapshot.session.workspace.workspacePath,
        workspaceIdentity: snapshot.session.workspace.workspaceIdentity,
        sessionId: snapshot.session.sessionId,
      });
      // Immediately sync the initial snapshot to sqlite + broadcast too, so the UI list sees the new session row right away.
      // The desktop-continuous first send does not go through the legacy createTask, so the grouped top order must be written synchronously here.
      const snapshotWithRuntime = withApiRetryRuntime(snapshot);
      const broadcastStartedAt = Date.now();
      await broadcastSnapshot(snapshotWithRuntime, "createSession", {
        moveGroupedTaskToTop: true,
        // The first-send broadcast keeps the old task_meta_changed semantics (low frequency, once per task);
        // making it semantic as task_created (insert-active) requires changing it together with the optimistic-insert dedup.
        broadcastReason: "task_meta_changed",
      });
      logger.info(sessionTraceId, "[zcode-session-service] createSession task index sync finished", {
        broadcastDurationMs: Date.now() - broadcastStartedAt,
        durationMs: Date.now() - startedAt,
        sessionId: snapshot.session.sessionId,
        workspaceIdentity: params.workspaceIdentity,
        workspacePath: params.workspacePath,
      });
      return snapshotWithRuntime;
    },

    async resumeSession(params: SparkSessionResumeParams) {
      const startedAt = Date.now();
      const { broadcastSnapshot: shouldBroadcastSnapshot = true, ...resumeParams } = params;
      const agentParams = await withResolvedMcpServers(resumeParams);
      let snapshot = await repairEmptyImportedClaudeSession(
        withApiRetryRuntime(await agentService.resumeSession(agentParams)),
        agentParams,
      );
      const requestedThoughtLevelOverride = agentParams.thoughtLevel?.trim();
      let thoughtLevelOverride = requestedThoughtLevelOverride;
      if (
        requestedThoughtLevelOverride &&
        snapshot.settings.thoughtLevel.current !== requestedThoughtLevelOverride
      ) {
        if (
          !canReplayThoughtLevelFromResumeSnapshot({
            snapshot,
            thoughtLevel: requestedThoughtLevelOverride,
          })
        ) {
          // When resuming a historical task, the model has already been switched back to the task-local model, but the old task config
          // may still carry the previous model's thoughtLevel, for example GLM-5-Turbo being passed max.
          // snapshot.settings.thoughtLevel.available is the source of truth for the current model's capabilities, and when not supported it must not be replayed to the agent.
          thoughtLevelOverride = undefined;
          logger.warn(
            undefined,
            "[zcode-session-service] resumeSession skipped an unsupported task thinking level",
            {
              availableThoughtLevels: Array.from(
                readSnapshotAvailableThoughtLevels(snapshot) ?? [],
              ),
              requestedThoughtLevel: requestedThoughtLevelOverride,
              sessionId: agentParams.sessionId,
              snapshotThoughtLevel: snapshot.settings.thoughtLevel.current ?? null,
              workspaceIdentity: agentParams.workspaceIdentity ?? null,
              workspacePath: agentParams.workspacePath,
            },
          );
        }
      }
      if (thoughtLevelOverride && snapshot.settings.thoughtLevel.current !== thoughtLevelOverride) {
        logger.info(undefined, "[zcode-session-service] resumeSession replayed the task thinking level", {
          requestedThoughtLevel: thoughtLevelOverride,
          sessionId: agentParams.sessionId,
          snapshotThoughtLevel: snapshot.settings.thoughtLevel.current ?? null,
          workspaceIdentity: agentParams.workspaceIdentity ?? null,
          workspacePath: agentParams.workspacePath,
        });
        // When opening a historical task, the snapshot returned by resume may still carry the latest thinking effort of the same workspace's draft state.
        // Here the task-local thoughtLevel is explicitly replayed on the same session, and then the corrected snapshot is broadcast;
        // otherwise the syncer/UI would write the draft's high back to an active task that was originally max.
        snapshot = await repairEmptyImportedClaudeSession(
          withApiRetryRuntime(
            await agentService.setThoughtLevel({
              workspacePath: agentParams.workspacePath,
              workspaceIdentity: agentParams.workspaceIdentity,
              sessionId: agentParams.sessionId,
              thoughtLevel: thoughtLevelOverride,
            }),
          ),
          agentParams,
        );
      }
      const agentDurationMs = Date.now() - startedAt;
      notifySyncer(agentParams);
      const broadcastStartedAt = Date.now();
      const modelOverride = agentParams.model
        ? formatModelPickerValue(agentParams.model)
        : undefined;
      const syncOptions =
        modelOverride || thoughtLevelOverride
          ? {
              ...(modelOverride ? { modelOverride } : {}),
              ...(thoughtLevelOverride ? { thoughtLevelOverride } : {}),
            }
          : undefined;
      if (shouldBroadcastSnapshot) {
        // Opening/resuming a task is snapshot convergence and does not change pin/archive/unread ownership;
        // the default task_meta_changed would make "every click to open a task" trigger a global membership refetch.
        await broadcastSnapshot(snapshot, "resumeSession", {
          ...syncOptions,
          broadcastReason: "task_status_changed",
        });
      } else if (modelOverride && taskIndexSyncer) {
        await taskIndexSyncer.syncTaskModel(
          {
            workspacePath: agentParams.workspacePath,
            workspaceIdentity: agentParams.workspaceIdentity,
            sessionId: agentParams.sessionId,
          },
          modelOverride,
        );
      }
      logger.info(undefined, "[zcode-session-service] resumeSession history restore finished", {
        agentDurationMs,
        broadcastDurationMs: shouldBroadcastSnapshot ? Date.now() - broadcastStartedAt : 0,
        broadcastSnapshot: shouldBroadcastSnapshot,
        durationMs: Date.now() - startedAt,
        mcpServerCount: agentParams.mcpServers?.length ?? 0,
        sessionId: agentParams.sessionId,
        snapshot: getSessionSnapshotDiagnostics(snapshot),
        workspaceIdentity: agentParams.workspaceIdentity ?? null,
        workspacePath: agentParams.workspacePath,
      });
      return snapshot;
    },

    listSessions(params: SparkSessionListParams) {
      return agentService.listSessions(params);
    },

    async readSession(params: SparkSessionReadParams) {
      const startedAt = Date.now();
      const snapshot = await repairEmptyImportedClaudeSession(
        withApiRetryRuntime(await agentService.readSession(params)),
        params,
      );
      logger.info(undefined, "[zcode-session-service] readSession history snapshot read finished", {
        deliveryKind: params.deliveryKind,
        durationMs: Date.now() - startedAt,
        messageLimit: params.messageLimit ?? null,
        sessionId: params.sessionId,
        snapshot: getSessionSnapshotDiagnostics(snapshot),
        workspaceIdentity: params.workspaceIdentity ?? null,
        workspacePath: params.workspacePath,
      });
      return snapshot;
    },

    readSessionMessages(params: SparkSessionMessagesParams) {
      return agentService.readSessionMessages(params);
    },

    readSessionEvents(params: SparkSessionEventsParams) {
      return agentService.readSessionEvents(params);
    },

    promoteDeferredDraftSession(params: SparkTaskTarget) {
      const wasDeferredDraft = deferredDraftSessions.has(params);
      deferredDraftSessions.forget(params);
      if (!wasDeferredDraft) {
        return Promise.resolve();
      }
      // The phone's replayable first send consumes the deferred draft through the task facade, so the draft flag needs to be cleared here
      // and the task index sync notified, so the desktop, when later controlling the same task, does not skip the sync under the deferred rule.
      notifySyncer(params);
      logger.info(undefined, "[zcode-session-service] A deferred draft session was promoted to a task", {
        sessionId: params.sessionId,
        workspaceIdentity: params.workspaceIdentity ?? null,
        workspacePath: params.workspacePath,
      });
      return Promise.resolve();
    },

    closeSession(params: SparkTaskTarget) {
      deferredDraftSessions.forget(params);
      return agentService.closeSession(params).then(() => undefined);
    },

    async closeDeferredDraftSession(params: SparkTaskTarget) {
      try {
        const closed = await agentService.closeSession({
          ...params,
          expectedPersistence: "deferred",
        });
        if (closed) {
          deferredDraftSessions.forget(params);
        }
        return closed;
      } catch (error) {
        // An old Agent rejects expectedPersistence. The safe degradation is to keep the old session and create a new draft,
        // and it must not fall back to an unconditional close, otherwise it may close an active task just promoted by another client.
        logger.warn(
          undefined,
          "[zcode-session-service] Conditionally closing the deferred draft failed, keeping the old session",
          {
            error: error instanceof Error ? error.message : String(error),
            sessionId: params.sessionId,
            workspaceIdentity: params.workspaceIdentity ?? null,
            workspacePath: params.workspacePath,
          },
        );
        return false;
      }
    },

    async setModel(params: SparkSessionSetModelParams) {
      const isDeferredDraft = deferredDraftSessions.has(params);
      if (!isDeferredDraft) {
        notifySyncer(params);
      }
      const snapshot = withApiRetryRuntime(await agentService.setModel(params));
      if (isDeferredDraft) {
        // A deferred draft exists only in runtime memory, and setModel returns an empty snapshot with no messages.
        // If it subscribed/wrote the task index here, after a process restart the list would be left with a dirty "Session not found" session that cannot be resumed.
        return snapshot;
      }
      await broadcastSnapshot(snapshot, "setModel", {
        modelOverride: formatModelPickerValue(params.model),
        // Switching the model is a pure config change, and the broadcast must use task_model_changed;
        // it previously fell to the default task_meta_changed, and the UI would misjudge it as an ownership-related change,
        // triggering a global membership refetch + a full refresh of all lists on the left.
        broadcastReason: "task_model_changed",
      });
      return snapshot;
    },

    async setThoughtLevel(params: SparkSessionSetThoughtLevelParams) {
      return withApiRetryRuntime(await agentService.setThoughtLevel(params));
    },

    async setMode(params: SparkSessionSetModeParams) {
      return withApiRetryRuntime(await agentService.setMode(params));
    },

    // v128: AI comment review card; resolve carries Chasin's explicit approve or dismiss.
    async listStagedAiComments(params: SparkSessionListStagedAiCommentsParams) {
      return withApiRetryRuntime(await agentService.listStagedAiComments(params));
    },

    async resolveStagedAiComment(params: SparkSessionResolveStagedAiCommentParams) {
      return withApiRetryRuntime(await agentService.resolveStagedAiComment(params));
    },

    respondProviderRuntimeHeaders(params) {
      return agentService.respondProviderRuntimeHeaders(params);
    },

    // M5 delete wave 2: onDynamicSessionEvent (the old session/subscribe subscription surface on the renderer side) has been deleted.
    // The v4 UI's session events go through the agentService conversation frame channel, and this service no longer establishes any subscription to
    // agentService.onDynamicSessionEvent.
  };
}
