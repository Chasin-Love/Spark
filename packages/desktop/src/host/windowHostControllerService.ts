/* eslint-disable max-lines -- Controller source aggregation, routing, subscription, and lifecycle belong to the same Host boundary. */
import { Emitter, Event } from "@spark/rpc";
import type { SparkTaskMeta } from "@spark/shared";
import type {
  ControllerSubscribeParams,
  V4SessionDeletionPreviewBatchItem,
  WindowHostControllerTaskRow,
  WindowHostTaskAddress,
} from "@spark/shared/zcode-protocol-v4";
import {
  CONTROLLER_TASKS_INDEX_TOPIC,
  matchesTaskListMembershipKind,
  windowHostTaskAddressSchema,
} from "@spark/shared/zcode-protocol-v4";
import type {
  IWindowControllerService,
  ProjectDisplayOrderKey,
  ISparkAgentService,
  ISparkTaskService,
  WindowHostControllerFrame,
  WindowHostControllerTaskListItem,
  WindowHostControllerTaskListResult,
  WindowHostTaskUnreadSignal,
  WindowHostTasksRemovedSignal,
  SparkTaskListQuery,
  SparkTaskListWorkspaceScope,
} from "@spark/services";
import { isArchivedTaskDeletionBatchUnsupported } from "@spark/services";
import {
  createWindowHostControllerProjection,
  type WindowHostControllerMutation,
  type WindowHostControllerMutationResult,
  type WindowHostControllerSessionOverlay,
  type WindowHostControllerSourceScope,
} from "./windowHostControllerProjection.js";
import {
  createWindowHostSessionsIndexObserver,
  type WindowHostSessionsIndexObserver,
} from "./windowHostSessionsIndexObserver.js";

export interface ResolvedWindowHostControllerSource {
  scope: WindowHostControllerSourceScope;
  taskService?: ISparkTaskService;
  agentService?: ISparkAgentService;
  sourceAvailability: "online" | "offline";
}

function sourceKey(scope: WindowHostControllerSourceScope): string {
  return `${scope.kind}\0${scope.kind === "remote" ? (scope.sourceServerId ?? scope.remoteSessionId) : "local"}\0${scope.workspaceIdentity?.trim() || scope.workspacePath}`;
}

function taskKey(task: Pick<SparkTaskMeta, "taskId" | "workspacePath" | "workspaceIdentity">) {
  return `${task.workspaceIdentity?.trim() || task.workspacePath}\0${task.taskId}`;
}

function normalizeTaskMeta(
  meta: SparkTaskMeta,
  scope: WindowHostControllerSourceScope,
): SparkTaskMeta {
  return {
    ...meta,
    workspacePath: scope.workspacePath,
    ...(scope.workspaceIdentity
      ? { workspaceIdentity: scope.workspaceIdentity }
      : { workspaceIdentity: undefined }),
  };
}

function compareItems(
  left: WindowHostControllerTaskListItem,
  right: WindowHostControllerTaskListItem,
  sortBy: SparkTaskListQuery["sortBy"],
): number {
  const leftAt = sortBy === "created" ? left.createdAt : left.updatedAt;
  const rightAt = sortBy === "created" ? right.createdAt : right.updatedAt;
  return rightAt - leftAt || left.taskId.localeCompare(right.taskId);
}

function mutationParams(address: WindowHostTaskAddress) {
  return {
    taskId: address.taskId,
    workspacePath: address.workspacePath,
    ...(address.workspaceIdentity ? { workspaceIdentity: address.workspaceIdentity } : {}),
  };
}

function sessionOverlay(
  summary: import("@spark/shared/zcode-protocol-v4").SessionSummary,
): WindowHostControllerSessionOverlay {
  const liveStatus: WindowHostControllerSessionOverlay["liveStatus"] =
    summary.pendingInteraction ||
    (summary.pendingInteractionSummary &&
      summary.pendingInteractionSummary.permissionCount +
        summary.pendingInteractionSummary.userInputCount >
        0)
      ? "waiting"
      : summary.phase === "prewarming" || summary.phase === "running"
        ? "running"
        : summary.phase === "error"
          ? "error"
          : summary.phase === "completedSuccess" || summary.phase === "completedInterrupted"
            ? "completed"
            : "idle";
  return {
    taskId: summary.sessionId,
    liveStatus,
    title: summary.title,
    ...(summary.titleSource ? { titleSource: summary.titleSource } : {}),
    updatedAt: summary.lastActivityAt,
    ...(summary.pendingInteraction
      ? {
          pendingInteraction: {
            interactionId: summary.pendingInteraction.interactionId,
            kind: summary.pendingInteraction.kind,
            ...(summary.pendingInteraction.toolName
              ? { toolName: summary.pendingInteraction.toolName }
              : {}),
            ...(summary.pendingInteraction.autoResolution
              ? { autoResolution: summary.pendingInteraction.autoResolution }
              : {}),
          },
        }
      : {}),
    activity: {
      phase: summary.phase,
      lastActivityAt: summary.lastActivityAt,
      hasBackgroundWork: summary.hasBackgroundWork,
      ...(summary.pendingInteractionSummary
        ? { pendingInteractions: summary.pendingInteractionSummary }
        : {}),
      ...(summary.workflowActivity ? { workflowActivity: summary.workflowActivity } : {}),
    },
  };
}

function liveStatusFromMeta(meta: SparkTaskMeta): WindowHostControllerTaskRow["liveStatus"] {
  if (meta.status === "completed") return "completed";
  if (meta.status === "error") return "error";
  return "idle";
}

/**
 * WindowHostControllerRuntime is the aggregation authority inside the Local Host. It persists nothing; every online query rebuilds the projection from
 * the corresponding source's tasks-index, and on disconnect it only freezes the last successful in-memory snapshot.
 */
export function createWindowHostControllerRuntime(options: {
  onRunStarted?: (run: import("@spark/shared/web-remote-relay").MobilePushRun) => void;
  onNotification?: (event: import("@spark/shared/web-remote-relay").MobilePushEvent) => void;
  createId: () => string;
  readHostTaskList: ISparkTaskService["listTaskList"];
  resolveSource: (scope: SparkTaskListWorkspaceScope) => ResolvedWindowHostControllerSource | null;
  onSourceError?: (
    scope: WindowHostControllerSourceScope,
    operation: "refresh" | "search",
    error: unknown,
  ) => void;
  onTasksArchivedOrDeleted?: (scope: WindowHostControllerSourceScope, taskIds: string[]) => void;
}) {
  const projection = createWindowHostControllerProjection({ createId: options.createId });
  const unreadSignals = new Emitter<WindowHostTaskUnreadSignal>();
  const tasksRemovedSignals = new Emitter<WindowHostTasksRemovedSignal>();
  const registeredScopes = new Map<string, WindowHostControllerSourceScope>();
  const sourceAvailability = new Map<string, "online" | "offline">();
  const sourceTaskServices = new Map<string, ISparkTaskService>();
  const sourceSnapshotTaskServices = new Map<string, ISparkTaskService>();
  const sourceEventSubscriptions = new Map<string, { dispose(): void }>();
  const sourceRefreshFlights = new Map<
    string,
    { taskService: ISparkTaskService; promise: Promise<void> }
  >();
  const sourceRefreshGenerations = new Map<string, number>();
  const sourceLiveOverlays = new Map<string, WindowHostControllerSessionOverlay[]>();
  const sourceSessionObservers = new Map<
    string,
    { agentService: ISparkAgentService; observer: WindowHostSessionsIndexObserver }
  >();
  const pendingReplacementByNextSourceKey = new Map<string, WindowHostControllerSourceScope>();

  function forgetRegisteredSource(scope: WindowHostControllerSourceScope): void {
    const key = sourceKey(scope);
    registeredScopes.delete(key);
    sourceAvailability.delete(key);
    sourceTaskServices.delete(key);
    sourceSnapshotTaskServices.delete(key);
    sourceEventSubscriptions.get(key)?.dispose();
    sourceEventSubscriptions.delete(key);
    sourceSessionObservers.get(key)?.observer.dispose();
    sourceSessionObservers.delete(key);
    sourceLiveOverlays.delete(key);
    sourceRefreshGenerations.set(key, (sourceRefreshGenerations.get(key) ?? 0) + 1);
    sourceRefreshFlights.delete(key);
  }

  function ensureSourceSessionObserver(
    resolved: ResolvedWindowHostControllerSource,
  ): WindowHostSessionsIndexObserver | null {
    const key = sourceKey(resolved.scope);
    if (resolved.sourceAvailability !== "online") {
      return sourceSessionObservers.get(key)?.observer ?? null;
    }
    if (!resolved.agentService) {
      sourceSessionObservers.get(key)?.observer.dispose();
      sourceSessionObservers.delete(key);
      if (sourceLiveOverlays.delete(key)) {
        projection.replaceSourceSessionOverlays(resolved.scope, []);
      }
      return null;
    }
    const current = sourceSessionObservers.get(key);
    if (current?.agentService === resolved.agentService) return current.observer;
    current?.observer.dispose();
    if (sourceLiveOverlays.delete(key)) {
      projection.replaceSourceSessionOverlays(resolved.scope, []);
    }
    let observer!: WindowHostSessionsIndexObserver;
    observer = createWindowHostSessionsIndexObserver({
      agentService: resolved.agentService,
      target: {
        workspacePath: resolved.scope.workspacePath,
        ...(resolved.scope.workspaceIdentity
          ? { workspaceIdentity: resolved.scope.workspaceIdentity }
          : {}),
      },
      onRunStarted: (run) => {
        if (
          sourceSessionObservers.get(key)?.observer === observer &&
          sourceAvailability.get(key) === "online"
        )
          options.onRunStarted?.(run);
      },
      onNotification: (event) => {
        if (
          sourceSessionObservers.get(key)?.observer === observer &&
          sourceAvailability.get(key) === "online"
        )
          options.onNotification?.(event);
      },
      onSessionsChange: (sessions) => {
        if (sourceSessionObservers.get(key)?.observer !== observer) return;
        const overlays = sessions.map(sessionOverlay);
        sourceLiveOverlays.set(key, overlays);
        projection.replaceSourceSessionOverlays(resolved.scope, overlays);
      },
      onError: (error) => options.onSourceError?.(resolved.scope, "refresh", error),
    });
    sourceSessionObservers.set(key, { agentService: resolved.agentService, observer });
    return observer;
  }

  function resolveCurrentSource(
    scope: WindowHostControllerSourceScope,
  ): ResolvedWindowHostControllerSource | null {
    return options.resolveSource({
      workspacePath: scope.workspacePath,
      ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
    });
  }

  function notifyTasksRemoved(
    scope: WindowHostControllerSourceScope,
    taskIds: string[],
    permanentlyDeleted = false,
  ): void {
    options.onTasksArchivedOrDeleted?.(scope, taskIds);
    tasksRemovedSignals.fire({
      permanentlyDeleted,
      workspacePath: scope.workspacePath,
      ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
      ...(scope.kind === "remote" && scope.remoteSessionId
        ? { remoteSessionId: scope.remoteSessionId }
        : {}),
      taskIds,
    });
  }

  async function executeMutation(
    scope: WindowHostControllerSourceScope,
    address: WindowHostTaskAddress,
    mutation: WindowHostControllerMutation,
  ): Promise<WindowHostControllerMutationResult> {
    const current = resolveCurrentSource(scope);
    if (!current?.taskService || current.sourceAvailability !== "online") {
      throw new Error(
        scope.kind === "remote" ? "The remote source is offline, list write operations are not allowed" : "The local source is currently unavailable",
      );
    }
    const service = current.taskService;
    const base = mutationParams(address);
    switch (mutation.kind) {
      case "rename":
        await service.renameTask({ ...base, title: mutation.title });
        break;
      case "pin":
        await service.setTaskPinned({ ...base, pinned: mutation.pinned });
        break;
      case "archive":
        if (mutation.archived) await service.archiveTask(base);
        else await service.unarchiveTask(base);
        break;
      case "delete":
        await service.deleteTask(base);
        break;
      case "delete-archived":
        return await service.deleteArchivedTask(base);
      case "delete-archived-batch": {
        // The remote session may have been replaced during confirmation; a batch from the old address must not be written into the new source of the same identity.
        if (sourceKey(current.scope) !== sourceKey(scope)) {
          throw new Error("The source of the archive deletion batch was replaced");
        }
        return await service.deleteArchivedTasks({
          workspacePath: base.workspacePath,
          workspaceIdentity: base.workspaceIdentity,
          taskIds: mutation.taskIds,
        });
      }
      case "mark-read":
        return normalizeTaskMeta(
          await service.setTaskUnread({
            ...base,
            unread: false,
            ...(mutation.expectedUnreadAt != null
              ? { expectedUnreadAt: mutation.expectedUnreadAt }
              : {}),
          }),
          current.scope,
        );
      case "mark-unread":
        return normalizeTaskMeta(
          await service.setTaskUnread({ ...base, unread: true }),
          current.scope,
        );
      case "open":
      case "resume":
        // open/resume's Controller duty is validating the unique source; the conversation still goes through the scoped facade afterwards.
        break;
      default: {
        const exhaustive: never = mutation;
        throw new Error(`Unknown Controller mutation: ${String(exhaustive)}`);
      }
    }
  }

  function registerResolvedSource(resolved: ResolvedWindowHostControllerSource): void {
    const key = sourceKey(resolved.scope);
    if (!registeredScopes.has(key)) {
      registeredScopes.set(key, resolved.scope);
      projection.registerSource({
        scope: resolved.scope,
        mutate: (address, mutation) => executeMutation(resolved.scope, address, mutation),
      });
    }
    const previousAvailability = sourceAvailability.get(key);
    sourceAvailability.set(key, resolved.sourceAvailability);
    if (
      resolved.taskService &&
      sourceSnapshotTaskServices.has(key) &&
      sourceSnapshotTaskServices.get(key) !== resolved.taskService
    ) {
      sourceSnapshotTaskServices.delete(key);
    }
    if (
      resolved.taskService &&
      resolved.sourceAvailability === "online" &&
      typeof resolved.taskService.onDynamicWorkspaceEvent === "function" &&
      sourceTaskServices.get(key) !== resolved.taskService
    ) {
      sourceEventSubscriptions.get(key)?.dispose();
      const taskService = resolved.taskService;
      const isCurrentSource = () => {
        const current = resolveCurrentSource(resolved.scope);
        return (
          sourceTaskServices.get(key) === taskService &&
          sourceAvailability.get(key) === "online" &&
          current?.taskService === taskService &&
          current?.sourceAvailability === "online"
        );
      };
      sourceTaskServices.set(key, taskService);
      sourceEventSubscriptions.set(
        key,
        taskService.onDynamicWorkspaceEvent({
          workspacePath: resolved.scope.workspacePath,
          ...(resolved.scope.workspaceIdentity
            ? { workspaceIdentity: resolved.scope.workspaceIdentity }
            : {}),
        })((event) => {
          // Root cause: after the Controller took over observation, it only refreshed the list and dropped the Host's explicit completion signal.
          // Forward realtime facts along the existing source listener; old connections, offline sources, and ordinary snapshots must not create unread.
          if (!isCurrentSource()) return;
          const signal: WindowHostTaskUnreadSignal | undefined =
            event.type === "workspace_task_list_changed" &&
            event.reason === "task_status_changed" &&
            event.unreadSignal === "background_terminal" &&
            event.taskMeta &&
            (event.taskMeta.status === "completed" || event.taskMeta.status === "error")
              ? {
                  address: {
                    taskId: event.taskId ?? event.taskMeta.taskId,
                    workspacePath: resolved.scope.workspacePath,
                    ...(resolved.scope.workspaceIdentity
                      ? { workspaceIdentity: resolved.scope.workspaceIdentity }
                      : {}),
                    ...(resolved.scope.kind === "remote"
                      ? {
                          ...(resolved.scope.sourceServerId
                            ? { sourceServerId: resolved.scope.sourceServerId }
                            : {}),
                          ...(resolved.scope.remoteSessionId
                            ? { remoteSessionId: resolved.scope.remoteSessionId }
                            : {}),
                        }
                      : {}),
                  },
                  updatedAt: event.taskMeta.updatedAt,
                  status: event.taskMeta.status,
                }
              : undefined;
          // Root cause: notifying only after list IO would miss views during the wait; hand it to the window to record immediately, and row readiness is validated by the mutation.
          if (signal) unreadSignals.fire(signal);
          // Root cause: tab cleanup used to hang on executeMutation, so removals that bypass the command entry (auto-archive, CLI delete) were missed,
          // and a sound-producing Browser guest stayed in the background. Now it follows the source's task fact stream; batch permanent delete targets only archived tasks, and the event carries no taskId.
          if (
            event.type === "workspace_task_list_changed" &&
            (event.reason === "task_archived" || event.reason === "task_deleted") &&
            event.taskId
          ) {
            notifyTasksRemoved(resolved.scope, [event.taskId]);
          }
          // A workspace event may arrive while the list's first refresh is still reading; reusing the
          // single-flight directly would swallow the event. Wait for the in-flight read to finish first, then merge multiple events into the next refresh round.
          const inFlight = sourceRefreshFlights.get(key)?.promise;
          void (async () => {
            await inFlight?.catch(() => {});
            if (!isCurrentSource()) return;
            const current = resolveCurrentSource(resolved.scope);
            if (current) {
              // The completion signal is an already-received fact, and a projection read failure must not swallow it; writes are still validated against real rows by the original mutation.
              await refreshSource(current, true).catch((error) =>
                options.onSourceError?.(current.scope, "refresh", error),
              );
            }
          })().catch((error) => options.onSourceError?.(resolved.scope, "refresh", error));
        }),
      );
    }
    if (resolved.sourceAvailability === "offline" && previousAvailability === "online") {
      sourceSessionObservers.get(key)?.observer.dispose();
      sourceSessionObservers.delete(key);
      sourceSnapshotTaskServices.delete(key);
      projection.disconnectSource(resolved.scope);
    }
  }

  async function readSourceTaskIndex(resolved: ResolvedWindowHostControllerSource) {
    if (!resolved.taskService || resolved.sourceAvailability !== "online") {
      throw new Error("The Controller source cannot be read right now");
    }
    const request = {
      workspacePath: resolved.scope.workspacePath,
      ...(resolved.scope.workspaceIdentity
        ? { workspaceIdentity: resolved.scope.workspaceIdentity }
        : {}),
    };
    const [active, pinned, archived] = await Promise.all([
      resolved.taskService.listTasks(request),
      resolved.taskService.listPinnedTasks(request),
      resolved.taskService.listArchivedTasks(request),
    ]);
    const membershipByTaskKey = new Map<
      string,
      {
        meta: SparkTaskMeta;
        membership: { pinned: boolean; archived: boolean; active: boolean };
      }
    >();
    for (const task of active) {
      const normalized = normalizeTaskMeta(task, resolved.scope);
      membershipByTaskKey.set(taskKey(normalized), {
        meta: normalized,
        membership: { pinned: false, archived: false, active: true },
      });
    }
    for (const task of pinned) {
      const normalized = normalizeTaskMeta(task, resolved.scope);
      membershipByTaskKey.set(taskKey(normalized), {
        meta: normalized,
        membership: { pinned: true, archived: false, active: true },
      });
    }
    for (const task of archived) {
      const normalized = normalizeTaskMeta(task, resolved.scope);
      membershipByTaskKey.set(taskKey(normalized), {
        meta: normalized,
        membership: { pinned: false, archived: true, active: false },
      });
    }
    return Array.from(membershipByTaskKey.values());
  }

  async function replayPermanentRemovals(
    resolved: ResolvedWindowHostControllerSource,
    emit: (signal: WindowHostTasksRemovedSignal) => void,
  ): Promise<void> {
    const list = resolved.taskService?.listPermanentlyDeletedTaskIds;
    if (!list || resolved.sourceAvailability !== "online") return;
    try {
      const taskIds = await list({
        workspacePath: resolved.scope.workspacePath,
        workspaceIdentity: resolved.scope.workspaceIdentity,
      });
      const current = resolveCurrentSource(resolved.scope);
      if (
        !current ||
        current.taskService !== resolved.taskService ||
        current.sourceAvailability !== "online"
      )
        return;
      if (taskIds.length)
        emit({
          workspacePath: resolved.scope.workspacePath,
          workspaceIdentity: resolved.scope.workspaceIdentity,
          ...(resolved.scope.kind === "remote"
            ? { remoteSessionId: resolved.scope.remoteSessionId }
            : {}),
          taskIds,
          permanentlyDeleted: true,
        });
    } catch (error) {
      options.onSourceError?.(resolved.scope, "refresh", error);
    }
  }

  async function refreshSource(
    resolved: ResolvedWindowHostControllerSource,
    force = false,
    beforeCommit?: () => void,
  ): Promise<void> {
    registerResolvedSource(resolved);
    if (!resolved.taskService || resolved.sourceAvailability !== "online") {
      return;
    }
    const key = sourceKey(resolved.scope);
    await ensureSourceSessionObserver(resolved)?.start();
    if (!force && sourceSnapshotTaskServices.get(key) === resolved.taskService) return;
    const existing = sourceRefreshFlights.get(key);
    if (existing?.taskService === resolved.taskService) return existing.promise;
    const generation = (sourceRefreshGenerations.get(key) ?? 0) + 1;
    sourceRefreshGenerations.set(key, generation);
    const promise = (async () => {
      const taskIndex = await readSourceTaskIndex(resolved);
      // Phones/other windows may miss the realtime delete event; before restoring the snapshot, backfill the minimal delete evidence per original source.
      await replayPermanentRemovals(resolved, (signal) => tasksRemovedSignals.fire(signal));
      if (sourceRefreshGenerations.get(key) !== generation) {
        throw new Error("The Controller source refresh generation is no longer valid");
      }
      beforeCommit?.();
      const previousScope = pendingReplacementByNextSourceKey.get(key);
      projection.replaceSourceSnapshot({
        scope: resolved.scope,
        ...(previousScope ? { replacesScope: previousScope } : {}),
        taskIndex,
        // Live facts live only in Host memory; the observer uses existing-only, so list reads never start an Agent.
        sessionsIndex: sourceLiveOverlays.get(key) ?? [],
      });
      if (previousScope) {
        forgetRegisteredSource(previousScope);
        pendingReplacementByNextSourceKey.delete(key);
      }
      sourceAvailability.set(key, "online");
      sourceSnapshotTaskServices.set(key, resolved.taskService!);
    })();
    sourceRefreshFlights.set(key, { taskService: resolved.taskService, promise });
    try {
      await promise;
    } finally {
      if (sourceRefreshFlights.get(key)?.promise === promise) {
        sourceRefreshFlights.delete(key);
      }
    }
  }

  async function replaceDisconnectedSource(
    previousScope: WindowHostControllerSourceScope,
    resolved: ResolvedWindowHostControllerSource,
    transaction?: {
      canCommit?: () => boolean;
      rollbackOnFailure?: boolean;
    },
  ): Promise<void> {
    if (!resolved.taskService || resolved.sourceAvailability !== "online") {
      throw new Error("The reconnecting source is not online yet, so it cannot replace the offline projection");
    }
    registerResolvedSource(resolved);
    const previousKey = sourceKey(previousScope);
    const retainedPreviousScope =
      pendingReplacementByNextSourceKey.get(previousKey) ?? previousScope;
    if (sourceKey(retainedPreviousScope) !== previousKey) {
      // When consecutive reconnects all fail before the first snapshot, trusted rows still belong to an earlier generation of the source.
      // Remove the intermediate empty source and compress the replacement chain to the last trusted scope, avoiding orphan projections after success.
      pendingReplacementByNextSourceKey.delete(previousKey);
      forgetRegisteredSource(previousScope);
      projection.removeSource(previousScope);
    }
    pendingReplacementByNextSourceKey.set(sourceKey(resolved.scope), retainedPreviousScope);
    try {
      await refreshSource(resolved, true, () => {
        if (transaction?.canCommit?.() === false) {
          throw new Error("The Controller source replacement generation is no longer valid");
        }
      });
    } catch (error) {
      if (transaction?.rollbackOnFailure) {
        const key = sourceKey(resolved.scope);
        if (pendingReplacementByNextSourceKey.has(key)) {
          // Why: when the Registry had rolled back the provisional logical session, the Controller used to keep the
          // new generation's pending source/subscription, retry from the old session next round, and eventually leak an orphan owner.
          pendingReplacementByNextSourceKey.delete(key);
          forgetRegisteredSource(resolved.scope);
          projection.discardSource(resolved.scope);
        }
      }
      throw error;
    }
  }

  function resolveQuerySources(
    scopes: SparkTaskListWorkspaceScope[],
  ): ResolvedWindowHostControllerSource[] {
    const resolved = new Map<string, ResolvedWindowHostControllerSource>();
    for (const scope of scopes) {
      const source = options.resolveSource(scope);
      if (!source) {
        continue;
      }
      resolved.set(sourceKey(source.scope), source);
    }
    return Array.from(resolved.values());
  }

  async function listTaskList(
    query: SparkTaskListQuery,
  ): Promise<WindowHostControllerTaskListResult> {
    if (query.workspaceScopes === "host") {
      // Registered sources only cover opened workspaces; global history must go straight to the persistence owner.
      // No refreshSource, so search never creates a CLI/runtime or remote connection for unopened directories.
      const result = await options.readHostTaskList(query);
      const localRows = new Map(
        projection
          .getTasks()
          .filter((row) => !row.address.sourceServerId && !row.address.remoteSessionId)
          .map((row) => [taskKey(row.meta), row]),
      );
      return {
        ...result,
        items: result.items.map((item) => {
          const projected = localRows.get(taskKey(item));
          return {
            ...item,
            sourceAvailability: "online" as const,
            liveStatus: projected?.liveStatus ?? liveStatusFromMeta(item),
            ...(projected?.activity ? { activity: projected.activity } : {}),
          };
        }),
      };
    }
    const resolvedSources = resolveQuerySources(query.workspaceScopes);
    await Promise.all(
      resolvedSources.map(async (source) => {
        try {
          await refreshSource(source);
        } catch (error) {
          // A transient read failure of one remote source must not clear the trusted projections of local or other remotes.
          options.onSourceError?.(source.scope, "refresh", error);
        }
      }),
    );

    const search = query.search?.trim();
    let items: WindowHostControllerTaskListItem[];
    if (search) {
      const results = await Promise.all(
        resolvedSources
          .filter((source) => source.sourceAvailability === "online" && source.taskService != null)
          .map(async (source) => {
            try {
              const result = await source.taskService!.listTaskList({
                ...query,
                workspaceScopes: [
                  {
                    workspacePath: source.scope.workspacePath,
                    ...(source.scope.workspaceIdentity
                      ? { workspaceIdentity: source.scope.workspaceIdentity }
                      : {}),
                  },
                ],
                limit: undefined,
              });
              return result.items.map((item) => {
                const normalized = normalizeTaskMeta(item, source.scope);
                const projected = projection
                  .getTasks()
                  .find(
                    (row) =>
                      row.address.taskId === normalized.taskId &&
                      row.address.workspacePath === normalized.workspacePath &&
                      row.address.workspaceIdentity === normalized.workspaceIdentity &&
                      row.address.remoteSessionId ===
                        (source.scope.kind === "remote" ? source.scope.remoteSessionId : undefined),
                  );
                return {
                  ...(projected?.meta ?? normalized),
                  ...(source.scope.kind === "remote"
                    ? {
                        ...(source.scope.sourceServerId
                          ? { sourceServerId: source.scope.sourceServerId }
                          : {}),
                        ...(source.scope.serverDisplayName
                          ? { serverDisplayName: source.scope.serverDisplayName }
                          : {}),
                        remoteSessionId: source.scope.remoteSessionId,
                      }
                    : {}),
                  sourceAvailability: "online" as const,
                  liveStatus: projected?.liveStatus ?? liveStatusFromMeta(normalized),
                  ...(projected?.activity ? { activity: projected.activity } : {}),
                  ...(item.searchSnippets ? { searchSnippets: item.searchSnippets } : {}),
                };
              });
            } catch (error) {
              options.onSourceError?.(source.scope, "search", error);
              return [];
            }
          }),
      );
      items = results.flat();
    } else {
      const selectedSources = new Set<string>();
      for (const source of resolvedSources) {
        const key = sourceKey(source.scope);
        selectedSources.add(key);
        const pendingPreviousScope = pendingReplacementByNextSourceKey.get(key);
        if (pendingPreviousScope) {
          // When the new source's first snapshot fails, keep showing the previous generation's offline trusted projection; only a successful
          // replaceSourceSnapshot removes old rows and adds new rows in one delta frame.
          selectedSources.add(sourceKey(pendingPreviousScope));
        }
      }
      items = projection
        .getTasks()
        .filter((row) => {
          const scope: WindowHostControllerSourceScope =
            row.address.sourceServerId || row.address.remoteSessionId
              ? {
                  kind: "remote",
                  ...(row.address.sourceServerId
                    ? { sourceServerId: row.address.sourceServerId }
                    : {}),
                  remoteSessionId: row.address.remoteSessionId,
                  workspacePath: row.address.workspacePath,
                  workspaceIdentity: row.address.workspaceIdentity!,
                }
              : {
                  kind: "local",
                  workspacePath: row.address.workspacePath,
                  ...(row.address.workspaceIdentity
                    ? { workspaceIdentity: row.address.workspaceIdentity }
                    : {}),
                };
          return (
            selectedSources.has(sourceKey(scope)) &&
            (query.kind === "all" || matchesTaskListMembershipKind(row.membership, query.kind))
          );
        })
        .map((row) => {
          const resolvedSource = resolvedSources.find((source) => {
            const addressKey = row.address.workspaceIdentity?.trim() || row.address.workspacePath;
            const scopeKeyValue =
              source.scope.workspaceIdentity?.trim() || source.scope.workspacePath;
            return (
              addressKey === scopeKeyValue &&
              (source.scope.kind !== "remote" ||
                (row.address.sourceServerId
                  ? source.scope.sourceServerId === row.address.sourceServerId
                  : source.scope.remoteSessionId === row.address.remoteSessionId))
            );
          });
          return {
            ...row.meta,
            ...(row.address.sourceServerId ? { sourceServerId: row.address.sourceServerId } : {}),
            ...(resolvedSource?.scope.kind === "remote" && resolvedSource.scope.serverDisplayName
              ? { serverDisplayName: resolvedSource.scope.serverDisplayName }
              : {}),
            ...(row.address.remoteSessionId
              ? { remoteSessionId: row.address.remoteSessionId }
              : {}),
            sourceAvailability: row.sourceAvailability,
            liveStatus: row.liveStatus,
            ...(row.activity ? { activity: row.activity } : {}),
            ...(row.searchSnippets ? { searchSnippets: row.searchSnippets } : {}),
          };
        });
    }
    items.sort((left, right) => compareItems(left, right, query.sortBy));
    const total = items.length;
    const visible = query.limit == null ? items : items.slice(0, query.limit);
    return { items: visible, total, hasMore: total > visible.length };
  }

  function createAttachmentService(
    ownsUnreadSignals = true,
    attachmentOptions: {
      /** Passed in only for desktop attachments; phone attachments must not rewrite the desktop sidebar order. */
      onProjectDisplayOrder?: (order: ProjectDisplayOrderKey[]) => void;
    } = {},
  ): IWindowControllerService & { dispose(): void } {
    const frameEmitter = new Emitter<WindowHostControllerFrame>();
    const unreadEmitter = new Emitter<WindowHostTaskUnreadSignal>();
    const unreadSubscription = ownsUnreadSignals
      ? unreadSignals.event((signal) => unreadEmitter.fire(signal))
      : undefined;
    const tasksRemovedEmitter = new Emitter<WindowHostTasksRemovedSignal>();
    // Root cause: it used to share ownsUnreadSignals with the unread signal, so phone attachments got Event.None,
    // and after archiving, task tabs like terminals stayed in the phone's registry. Removal signals only drive each side to clean its own registry, are idempotent, and must reach every attachment.
    const tasksRemovedSubscription = tasksRemovedSignals.event((signal) =>
      tasksRemovedEmitter.fire(signal),
    );
    const subscriptions = new Map<string, { dispose(): void }>();
    let attachmentDisposed = false;
    function deletionSource(input: WindowHostTaskAddress) {
      const address = windowHostTaskAddressSchema.parse(input);
      const resolved = options.resolveSource({
        workspacePath: address.workspacePath,
        workspaceIdentity: address.workspaceIdentity,
      });
      if (
        attachmentDisposed ||
        !resolved ||
        resolved.sourceAvailability !== "online" ||
        !resolved.taskService
      )
        throw new Error("session-data.unavailable");
      const scope = resolved.scope;
      if (
        scope.workspacePath !== address.workspacePath ||
        scope.workspaceIdentity !== address.workspaceIdentity ||
        (scope.kind === "remote"
          ? (address.sourceServerId
              ? address.sourceServerId !== scope.sourceServerId
              : address.remoteSessionId !== scope.remoteSessionId) ||
            (address.remoteSessionId != null && address.remoteSessionId !== scope.remoteSessionId)
          : address.remoteSessionId != null || address.sourceServerId != null)
      )
        throw new Error("session-data.identity-mismatch");
      return resolved;
    }
    return {
      listTaskList,
      async previewArchivedTaskDeletion({ address }) {
        const source = deletionSource(address);
        const result = await source.taskService!.previewArchivedTaskDeletion(
          mutationParams(address),
        );
        if (deletionSource(address).taskService !== source.taskService)
          throw new Error("session-data.changed");
        return result;
      },
      async previewArchivedTaskDeletions({ addresses }) {
        // Group by original source, one batch precheck per group; identity validation and source-change judgment follow the per-item rules item by item.
        const errorOf = (error: unknown) => ({
          error: { code: (error instanceof Error && error.message) || "session-data.unavailable" },
        });
        const results: V4SessionDeletionPreviewBatchItem[] = [];
        const groups = new Map<ISparkTaskService, number[]>();
        for (const [index, address] of addresses.entries()) {
          try {
            const taskService = deletionSource(address).taskService!;
            groups.set(taskService, [...(groups.get(taskService) ?? []), index]);
          } catch (error) {
            results[index] = errorOf(error);
          }
        }
        for (const [taskService, indexes] of groups) {
          try {
            const batch = await taskService.previewArchivedTaskDeletions({
              tasks: indexes.map((index) => mutationParams(addresses[index]!)),
            });
            if (batch.results.length !== indexes.length)
              throw new Error("session-data.unavailable");
            indexes.forEach((index, position) => {
              try {
                if (deletionSource(addresses[index]!).taskService !== taskService)
                  throw new Error("session-data.changed");
                results[index] = batch.results[position]!;
              } catch (error) {
                results[index] = errorOf(error);
              }
            });
          } catch (error) {
            if (!isArchivedTaskDeletionBatchUnsupported(error)) {
              for (const index of indexes) results[index] = errorOf(error);
              continue;
            }
            // Compatible with old Sources: they do not know the batch method, so that group calls the per-item precheck one by one; identity and source-change judgment stay unchanged.
            for (const index of indexes) {
              try {
                const preview = await taskService.previewArchivedTaskDeletion(
                  mutationParams(addresses[index]!),
                );
                if (deletionSource(addresses[index]!).taskService !== taskService)
                  throw new Error("session-data.changed");
                results[index] = { preview };
              } catch (itemError) {
                results[index] = errorOf(itemError);
              }
            }
          }
        }
        return { results };
      },
      async permanentlyDeleteArchivedTask({ address, revision, operationId }) {
        const source = deletionSource(address);
        const result = await source.taskService!.permanentlyDeleteArchivedTask({
          ...mutationParams(address),
          revision,
          operationId,
        });
        if (result.status === "deleted") {
          notifyTasksRemoved(source.scope, result.sessionIds, true);
          await refreshSource(source, true).catch((error) =>
            options.onSourceError?.(source.scope, "refresh", error),
          );
        }
        return result;
      },
      async getTaskMeta(params) {
        const address = windowHostTaskAddressSchema.parse(params.address);
        const resolved = options.resolveSource({
          workspacePath: address.workspacePath,
          ...(address.workspaceIdentity ? { workspaceIdentity: address.workspaceIdentity } : {}),
        });
        const taskService = resolved?.taskService;
        const assertCurrentSource = (current: ResolvedWindowHostControllerSource | null) => {
          if (
            attachmentDisposed ||
            !resolved ||
            !taskService ||
            !current ||
            current.sourceAvailability !== "online" ||
            current.taskService !== taskService ||
            current.scope.workspacePath !== address.workspacePath ||
            current.scope.workspaceIdentity !== address.workspaceIdentity ||
            sourceKey(current.scope) !== sourceKey(resolved.scope) ||
            (current.scope.kind === "remote" &&
              resolved.scope.kind === "remote" &&
              current.scope.remoteSessionId !== resolved.scope.remoteSessionId)
          )
            throw new Error("The source became invalid while reading the task");
          const mismatched =
            current.scope.kind === "remote"
              ? (address.sourceServerId
                  ? address.sourceServerId !== current.scope.sourceServerId
                  : address.remoteSessionId !== current.scope.remoteSessionId) ||
                (address.remoteSessionId != null &&
                  address.remoteSessionId !== current.scope.remoteSessionId)
              : address.remoteSessionId != null || address.sourceServerId != null;
          if (mismatched) throw new Error("The task address does not match the source");
        };
        assertCurrentSource(resolved);
        // Root cause: a failed list read may keep the old projection; using it as a read marker would miss clearing or clear wrongly.
        // Read the single persistence owner directly, re-check the same service and attachment before and after IO, swallow no error, and never materialize the whole table.
        const result = await taskService!.getTaskMeta(mutationParams(address));
        assertCurrentSource(resolveCurrentSource(resolved!.scope));
        if (result && result.taskId !== address.taskId) throw new Error("The address returned by the task read does not match");
        return result ? normalizeTaskMeta(result, resolved!.scope) : null;
      },
      async deleteArchivedTasks({ address, taskIds }) {
        if (taskIds.length === 0) {
          return { deletedTaskIds: [], skippedTaskIds: [], failedTaskIds: [] };
        }
        const result = await projection.mutate(address, { kind: "delete-archived-batch", taskIds });
        if (!result || typeof result === "boolean" || !("deletedTaskIds" in result)) {
          throw new Error("The archive deletion batch did not return per-item results");
        }
        const resolved = options.resolveSource({
          workspacePath: address.workspacePath,
          workspaceIdentity: address.workspaceIdentity,
        });
        if (resolved) {
          // Converge the projection only after the whole batch ends, sharing a single-flight with the source's one event; a failed refresh does not rewrite committed results.
          await refreshSource(resolved, true).catch((error) =>
            options.onSourceError?.(resolved.scope, "refresh", error),
          );
        }
        return result;
      },
      async deleteArchivedTask({ address }) {
        const deleted = await projection.mutate(address, { kind: "delete-archived" });
        const resolved = options.resolveSource({
          workspacePath: address.workspacePath,
          workspaceIdentity: address.workspaceIdentity,
        });
        if (resolved) {
          // The delete already persisted successfully; a failed list re-query must not flip the report to delete failure; later events still refresh the projection.
          await refreshSource(resolved, true).catch((error) =>
            options.onSourceError?.(resolved.scope, "refresh", error),
          );
        }
        return deleted === true;
      },
      async mutateTask({ address, mutation }) {
        const resolved = options.resolveSource({
          workspacePath: address.workspacePath,
          ...(address.workspaceIdentity ? { workspaceIdentity: address.workspaceIdentity } : {}),
        });
        // The project tree also includes tasks of unopened tabs; validate rows by reading the single owner first, never depending on the UI querying another list first.
        if (!resolved || resolved.sourceAvailability !== "online")
          throw new Error(
            resolved?.scope.kind === "remote"
              ? "The remote source is offline, list write operations are not allowed"
              : "The task source is currently unavailable",
          );
        const taskService = resolved.taskService;
        const assertCurrentUnreadSource = () => {
          const current = resolveCurrentSource(resolved.scope);
          if (
            current?.taskService !== taskService ||
            current?.sourceAvailability !== "online" ||
            sourceAvailability.get(sourceKey(resolved.scope)) !== "online"
          ) {
            throw new Error("The source became invalid while writing the unread state");
          }
        };
        await refreshSource(resolved);
        // Even the first read waits for IO; a post-hoc check can only reject the reply and cannot stop a wrong write into the new source after mutation re-resolution.
        if (mutation.kind === "mark-read" || mutation.kind === "mark-unread") {
          // A cache hit does not mean the in-flight read has finished; wait for the old snapshot to wrap up first, read again when a row is missing, so a new task is not rejected by the old snapshot.
          // A failed old read does not negate a known task's completion fact; a refresh with a truly missing row must still succeed before it may be written.
          await sourceRefreshFlights.get(sourceKey(resolved.scope))?.promise.catch(() => {});
          assertCurrentUnreadSource();
          const known = projection
            .getTasks()
            .some(
              (row) =>
                row.address.taskId === address.taskId &&
                row.address.workspacePath === address.workspacePath &&
                row.address.workspaceIdentity === address.workspaceIdentity &&
                (address.sourceServerId
                  ? row.address.sourceServerId === address.sourceServerId
                  : row.address.remoteSessionId === address.remoteSessionId),
            );
          if (!known) {
            await refreshSource(resolved, true);
            assertCurrentUnreadSource();
          }
        }
        const mutationResult = await projection.mutate(
          address,
          mutation as WindowHostControllerMutation,
        );
        // The unread CAS must use the marker allocated by this write; a re-queried projection may already contain a later completion and must not replace the reply.
        if (mutationResult && typeof mutationResult !== "boolean" && "taskId" in mutationResult) {
          assertCurrentUnreadSource();
          // The write is already committed; a read failure only affects projection refresh and must not disguise a successful write as a retryable failure.
          await refreshSource(resolved, true).catch((error) =>
            options.onSourceError?.(resolved.scope, "refresh", error),
          );
          assertCurrentUnreadSource();
          return mutationResult;
        }
        await refreshSource(resolved, true);
        return (
          projection
            .getTasks()
            .find(
              (row) =>
                row.address.taskId === address.taskId &&
                row.address.workspacePath === address.workspacePath &&
                row.address.workspaceIdentity === address.workspaceIdentity &&
                (address.sourceServerId
                  ? row.address.sourceServerId === address.sourceServerId
                  : row.address.remoteSessionId === address.remoteSessionId),
            )?.meta ?? null
        );
      },
      async subscribeControllerV4(params: ControllerSubscribeParams) {
        const subscription = projection.subscribe({
          topic: params.topic,
          onFrame: (frame) => frameEmitter.fire(frame),
        });
        subscriptions.set(subscription.subscriptionId, subscription);
        return { ack: subscription.ack };
      },
      async resyncControllerV4(params) {
        for (const scope of registeredScopes.values()) {
          const source = resolveCurrentSource(scope);
          if (source)
            await replayPermanentRemovals(source, (signal) => tasksRemovedEmitter.fire(signal));
        }
        if (attachmentDisposed) throw new Error("The Controller attachment was released");
        return { ack: projection.resync(params.subscriptionId) };
      },
      async unsubscribeControllerV4(params) {
        subscriptions.get(params.subscriptionId)?.dispose();
        subscriptions.delete(params.subscriptionId);
      },
      onDynamicControllerFrame() {
        return frameEmitter.event;
      },
      onDynamicTaskUnreadSignal() {
        return ownsUnreadSignals ? unreadEmitter.event : Event.None;
      },
      onDynamicTasksRemovedSignal() {
        return (listener) => {
          const subscription = tasksRemovedEmitter.event(listener);
          let disposed = false;
          // The phone's cleanup listener attaches later than the list subscription. Sending evidence only before the list snapshot would lose events, so it must be resent after this listener is attached.
          for (const scope of registeredScopes.values()) {
            const source = resolveCurrentSource(scope);
            if (source)
              void replayPermanentRemovals(source, (signal) => {
                if (!disposed && !attachmentDisposed) listener(signal);
              });
          }
          return {
            dispose() {
              disposed = true;
              subscription.dispose();
            },
          };
        };
      },
      async setProjectDisplayOrder({ order }) {
        if (attachmentDisposed) return;
        attachmentOptions.onProjectDisplayOrder?.(order);
      },
      dispose() {
        attachmentDisposed = true;
        unreadSubscription?.dispose();
        unreadEmitter.dispose();
        tasksRemovedSubscription.dispose();
        tasksRemovedEmitter.dispose();
        for (const subscription of subscriptions.values()) {
          subscription.dispose();
        }
        subscriptions.clear();
        frameEmitter.dispose();
      },
    };
  }

  const service = createAttachmentService();
  return {
    service,
    createAttachmentService,
    /** The phone project tree layered with realtime interaction: reads only current projection rows and triggers no source refresh. */
    readTaskRows: (): WindowHostControllerTaskRow[] => projection.getTasks(),
    /** Any change to a projection row invokes the callback; subscribing immediately yields one snapshot callback. */
    subscribeTaskRows: (onChange: () => void): { dispose(): void } =>
      projection.subscribe({ topic: CONTROLLER_TASKS_INDEX_TOPIC, onFrame: () => onChange() }),
    replaceDisconnectedSource,
    async resolveTaskAddress(params: {
      taskId: string;
      workspacePath: string;
      workspaceIdentity?: string;
      attachmentScope?: import("@spark/shared").WindowHostAttachmentScope;
      allowMissingTask?: boolean;
    }): Promise<WindowHostTaskAddress> {
      const remoteAttachmentScope =
        params.attachmentScope?.kind === "remote" ? params.attachmentScope : undefined;
      if (remoteAttachmentScope) {
        if (
          remoteAttachmentScope.workspacePath !== params.workspacePath ||
          remoteAttachmentScope.workspaceIdentity !== params.workspaceIdentity
        ) {
          throw new Error("The list mutation does not match the remote attachment scope");
        }
      }
      const resolved = options.resolveSource({
        workspacePath: params.workspacePath,
        ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
      });
      const assertAttachmentSource = (source: ResolvedWindowHostControllerSource | null) => {
        if (
          remoteAttachmentScope &&
          (!source ||
            source.scope.kind !== "remote" ||
            source.scope.remoteSessionId !== remoteAttachmentScope.remoteSessionId ||
            source.scope.workspacePath !== remoteAttachmentScope.workspacePath ||
            source.scope.workspaceIdentity !== remoteAttachmentScope.workspaceIdentity)
        ) {
          throw new Error("The list mutation does not match the remote attachment source");
        }
      };
      assertAttachmentSource(resolved);
      if (resolved) {
        // A remote attachment used to return the address directly, skipping source refresh; a newly bound
        // workspace had no projection row before the Controller list was read, so first writes like unread/archive failed.
        // Only sources already validated by full remoteSessionId + identity are materialized here, keeping fail-closed.
        await refreshSource(resolved);
        assertAttachmentSource(resolveCurrentSource(resolved.scope));
      }
      // The sidebar may query by stable Source before the attachment is created; a projection row without the new sessionId
      // does not mean the task is missing. Validate the current attachment first, then match by the same Source; old address paths still match exactly.
      const sourceServerId =
        resolved?.scope.kind === "remote" ? resolved.scope.sourceServerId : undefined;
      const matches = projection
        .getTasks()
        .filter(
          (row) =>
            row.address.taskId === params.taskId &&
            row.address.workspacePath === params.workspacePath &&
            row.address.workspaceIdentity === params.workspaceIdentity &&
            (!remoteAttachmentScope ||
              (sourceServerId
                ? row.address.sourceServerId === sourceServerId
                : row.address.remoteSessionId === remoteAttachmentScope.remoteSessionId)),
        );
      if (matches.length !== 1) {
        if (matches.length === 0 && params.allowMissingTask && resolved) {
          // Conditional delete lets a target already deleted by another client skip idempotently at the Repo; the source identity must still be fully validated.
          return {
            taskId: params.taskId,
            workspacePath: resolved.scope.workspacePath,
            ...(resolved.scope.workspaceIdentity
              ? { workspaceIdentity: resolved.scope.workspaceIdentity }
              : {}),
            ...(resolved.scope.kind === "remote"
              ? { remoteSessionId: resolved.scope.remoteSessionId }
              : {}),
          };
        }
        throw new Error(
          `The list mutation could not resolve a unique source, taskId=${params.taskId}, matches=${matches.length}`,
        );
      }
      return matches[0]!.address;
    },
    disconnectSource(scope: WindowHostControllerSourceScope): void {
      const key = sourceKey(scope);
      if (!registeredScopes.has(key) || sourceAvailability.get(key) === "offline") {
        return;
      }
      sourceAvailability.set(key, "offline");
      sourceRefreshGenerations.set(key, (sourceRefreshGenerations.get(key) ?? 0) + 1);
      sourceRefreshFlights.delete(key);
      sourceSessionObservers.get(key)?.observer.dispose();
      sourceSessionObservers.delete(key);
      sourceSnapshotTaskServices.delete(key);
      projection.disconnectSource(scope);
    },
    removeSource(scope: WindowHostControllerSourceScope): void {
      const key = sourceKey(scope);
      if (!registeredScopes.has(key)) {
        return;
      }
      const retainedPreviousScope = pendingReplacementByNextSourceKey.get(key);
      forgetRegisteredSource(scope);
      pendingReplacementByNextSourceKey.delete(key);
      for (const [nextKey, previousScope] of pendingReplacementByNextSourceKey) {
        if (sourceKey(previousScope) === key) {
          pendingReplacementByNextSourceKey.delete(nextKey);
        }
      }
      projection.removeSource(scope);
      if (retainedPreviousScope && sourceKey(retainedPreviousScope) !== key) {
        // Before a successful resync, the current logical session still borrows the previous generation's offline rows; closing the current scope
        // equals closing this history scope, and must be cleaned together with the retained projection.
        forgetRegisteredSource(retainedPreviousScope);
        projection.removeSource(retainedPreviousScope);
      }
    },
    dispose(): void {
      service.dispose();
      unreadSignals.dispose();
      tasksRemovedSignals.dispose();
      for (const scope of registeredScopes.values()) {
        projection.removeSource(scope);
      }
      for (const subscription of sourceEventSubscriptions.values()) {
        subscription.dispose();
      }
      registeredScopes.clear();
      sourceAvailability.clear();
      sourceTaskServices.clear();
      sourceSnapshotTaskServices.clear();
      sourceEventSubscriptions.clear();
      sourceRefreshFlights.clear();
      sourceRefreshGenerations.clear();
      for (const entry of sourceSessionObservers.values()) entry.observer.dispose();
      sourceSessionObservers.clear();
      sourceLiveOverlays.clear();
      pendingReplacementByNextSourceKey.clear();
    },
  };
}
