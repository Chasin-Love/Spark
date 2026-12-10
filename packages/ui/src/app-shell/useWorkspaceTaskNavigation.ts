/* eslint-disable max-lines -- workspace tasks, automations and the plugin marketplace share browser-style history; handling them centrally is the only way to keep forward/back targets consistent. */
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import {
  canGoBack as navCanGoBack,
  canGoForward as navCanGoForward,
  goBack,
  goForward,
  isAutomationsNavEntry,
  isPluginStoreNavEntry,
  type AutomationsNavigationTab,
} from "@/lib/taskNavigationHistory.js";
import { shouldBlockTaskSelectionDuringModelRestart } from "@/lib/taskSwitchGuard.js";
import { logger } from "@/logger.js";
import { toast } from "@/components/ui/toast.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { buildTaskEntityKey, buildTaskWorkspaceKey } from "@/lib/taskQueryCache.js";
import {
  markTaskQueryCacheScopesStale,
  reconcileTaskQueryCacheUnread,
  rollbackTaskQueryCacheUnread,
  setTaskQueryCacheUnreadOverlay,
  useTaskQueryCacheStore,
} from "@/store/taskQueryCacheStore.js";
import { getRemoteWorkspaceSession } from "@/store/remoteWorkspaceSessionStore.js";
import { useTabStoreApi } from "@/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/store/tabStore.js";
import { bumpTaskListMembershipVersion } from "@/v4/taskListMembershipVersion.js";
import {
  onTaskNavigationCommitted,
  onTaskNavigationRequested,
} from "@/store/sparkSessionStoreNavigation.js";
import { ensureTaskNavigationWorkspace } from "@/app-shell/taskNavigationWorkspace.js";
import { selectWorkbenchSession } from "@/v4/workbenchSessionPlacement.js";

export interface AutomationsNavigationTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  automationId?: string;
  automationTab?: AutomationsNavigationTab;
}

export function useWorkspaceTaskNavigation({
  intl,
  workspaceAbsPath,
  workspaceIdentity,
  isWebRemoteControl = false,
  activateTabByPath,
  onNavigateToTask,
  onNavigateToAutomations,
  onNavigateToPluginStore,
}: {
  intl: { formatMessage: (descriptor: { id: string }) => string };
  workspaceAbsPath: string;
  workspaceIdentity?: string;
  isWebRemoteControl?: boolean;
  activateTabByPath: (workspacePath: string, options?: { workspaceIdentity?: string }) => boolean;
  onNavigateToTask?: () => void;
  onNavigateToAutomations?: (target: AutomationsNavigationTarget) => void;
  onNavigateToPluginStore?: (target: Omit<AutomationsNavigationTarget, "automationId">) => void;
}) {
  // Cross-workspace selection switches the tab synchronously first, but the ambient services captured by this React
  // render may still belong to the old remote attachment. A local target must be initiated strictly from the window base attachment,
  // then routed by the Host Controller; a local path must not be sent into the old remote scope.
  const baseServices = useBaseWorkspaceServices();
  const tabStoreApi = useTabStoreApi();
  const setActiveTaskId = useSparkSessionStore((s) => s.setActiveTaskId);
  const taskNavHistory = useSparkSessionStore((s) => s.taskNavHistory);
  const taskNavPushAutomations = useSparkSessionStore((s) => s.taskNavPushAutomations);
  const taskNavPushPluginStore = useSparkSessionStore((s) => s.taskNavPushPluginStore);
  const navigationVersion = useRef(0);
  useEffect(() => {
    const subscription = onTaskNavigationCommitted(() => {
      navigationVersion.current += 1;
    });
    return () => {
      navigationVersion.current += 1;
      subscription.dispose();
    };
  }, []);

  const handleSelectTask = useCallback(
    (
      targetWorkspacePath: string,
      taskId: string,
      targetWorkspaceIdentityHint?: string,
      selectedRowUnreadAt?: number,
    ) => {
      const targetWorkspaceState = useSparkSessionStore
        .getState()
        .getWorkspaceState(targetWorkspacePath, targetWorkspaceIdentityHint);
      if (
        shouldBlockTaskSelectionDuringModelRestart(
          targetWorkspaceState.modelSwitchPending,
          targetWorkspaceState.modelSwitchStage,
        )
      ) {
        // When a model-provider switch triggers a runtime rebuild, the current provider-workspace's task handle is briefly reclaimed.
        // Switching to another task right then concurrently triggers resumeTask alongside the rebuild flow, easily misjudging the switch failure as a task-resume failure.
        // Here the interception happens uniformly at the task-switch entry: switching is allowed only after the rebuild completes, keeping the UI out of the false notReady/error state.
        logger.info(
          `[App] The model runtime is being rebuilt, ignoring the task switch workspace=${targetWorkspacePath} taskId=${taskId} stage=${targetWorkspaceState.modelSwitchStage}`,
        );
        toast(intl.formatMessage({ id: "taskList.switchBlockedByModelRestart" }));
        return;
      }

      // Clearing unread for a remote workspace can no longer reverse-look up the session by workspacePath alone.
      // When multiple remote tabs with the same path exist in one window, path mapping hits the old session,
      // so "clicking open this task" writes the read state onto another remote connection.
      // Here the target tab is activated first, then the more precise remoteSessionId is read from the currently active tab.
      // Global search can return directories not yet open; activate alone would fail and leave the user on the original task.
      const workspaceResult = ensureTaskNavigationWorkspace({
        workspacePath: targetWorkspacePath,
        workspaceIdentity: targetWorkspaceIdentityHint,
        activateTabByPath,
        addLocalWorkspaceTab: (path) => {
          tabStoreApi.getState().addTab(path);
        },
      });
      if (!workspaceResult.accepted) {
        toast(intl.formatMessage({ id: "automations.runs.openSessionFailed" }));
        return;
      }
      const activeTab = tabStoreApi
        .getState()
        .tabs.find((tab) => tab.id === tabStoreApi.getState().activeTabId);
      const targetWorkspaceKey = buildTaskWorkspaceKey(
        targetWorkspacePath,
        targetWorkspaceIdentityHint,
      );
      const activeWorkspaceTabMatchesTarget = Boolean(
        activeTab &&
        isWorkspaceTab(activeTab) &&
        buildTaskWorkspaceKey(activeTab.workspacePath, activeTab.workspaceIdentity) ===
          targetWorkspaceKey,
      );
      const resolvedRemoteSessionId =
        activeTab && isWorkspaceTab(activeTab) && activeWorkspaceTabMatchesTarget
          ? activeTab.remoteSessionId
          : undefined;
      const targetWorkspaceIdentity =
        activeTab && isWorkspaceTab(activeTab) && activeWorkspaceTabMatchesTarget
          ? (activeTab.workspaceIdentity ?? targetWorkspaceIdentityHint)
          : targetWorkspaceIdentityHint;
      const targetTask = {
        taskId,
        workspacePath: targetWorkspacePath,
        ...(targetWorkspaceIdentity ? { workspaceIdentity: targetWorkspaceIdentity } : {}),
      };
      const taskEntityKey = buildTaskEntityKey(targetTask);
      const cachedTaskMeta = useTaskQueryCacheStore.getState().taskMetaByEntityKey[taskEntityKey];
      const previousUnreadAt = cachedTaskMeta?.unreadAt;
      // The task timeline's row data is provided directly by the Window Controller; unlike the project list, it does not
      // write background-created tasks into the query cache. A click transaction that only checks the cache would misjudge a row already showing a blue dot as read.
      // The clicked row is the snapshot the user actually saw this time; prefer its unreadAt for compare-and-clear.
      // Older entry points that pass no row snapshot keep falling back to the query cache, staying compatible.
      const expectedUnreadAt =
        typeof selectedRowUnreadAt === "number" ? selectedRowUnreadAt : previousUnreadAt;
      const shouldClearUnread = typeof expectedUnreadAt === "number";
      const isRemoteWorkspace = Boolean(
        targetWorkspaceIdentity ||
        (activeTab &&
          isWorkspaceTab(activeTab) &&
          activeWorkspaceTabMatchesTarget &&
          (activeTab.remoteSessionId || activeTab.remoteTarget)),
      );

      if (shouldClearUnread) {
        // unread used to be persistently cleared only after resumeTask in useTaskRestore.
        // When the user clicks the current task again, restore does not rerun, so unreadAt lingers on disk,
        // showing up as "already opened and read it, but after an app restart it's unread again".
        // Here explicitly selecting a task also counts as a read entry, guaranteeing that re-entering the same task also clears the persisted unread state.
        // v4 task rows are rendered from the query cache; updating only the old Zustand unread map
        // does not re-render the blue dot. First apply a field-level overlay on the exact entity key, then reconcile
        // after the server replies; meanwhile no old membership refresh may write the blue dot back.
        setTaskQueryCacheUnreadOverlay(targetTask, undefined);
        const targetServices = resolvedRemoteSessionId
          ? (getRemoteWorkspaceSession(resolvedRemoteSessionId)?.services ?? null)
          : isRemoteWorkspace
            ? null
            : baseServices;
        if (!targetServices) {
          // When a remote workspace disconnects, do not fall back by the same workspacePath to
          // another remote session or the local base services, or another workspace's unread state would be cleared.
          rollbackTaskQueryCacheUnread(targetTask, previousUnreadAt);
          logger.warn(
            `[App] Skipping unread persistence when selecting the task, the remote workspace is not connected workspace=${targetWorkspacePath} taskId=${taskId}`,
          );
        } else {
          void targetServices.sparkTaskService
            .setTaskUnread({
              ...targetTask,
              unread: false,
              expectedUnreadAt,
            })
            .then((meta) => {
              reconcileTaskQueryCacheUnread(targetTask, meta.unreadAt);
              bumpTaskListMembershipVersion();
            })
            .catch((error: unknown) => {
              rollbackTaskQueryCacheUnread(targetTask, previousUnreadAt);
              markTaskQueryCacheScopesStale([targetTask]);
              bumpTaskListMembershipVersion();
              logger.warn(
                `[App] Failed to clear the unread state when selecting the task workspace=${targetWorkspacePath} taskId=${taskId}:`,
                error instanceof Error ? error.message : String(error),
              );
            });
        }
      }

      // slashCommands is a workspace-identity-level catalog, not a task projection.
      // If it were cleared first when selecting an existing task, then only the conversation projection would be restored,
      // and the workspace catalog the composer reads would never get backfilled. Here the same-identity bucket is kept;
      // when a cold restore truly comes back empty, the workspace catalog hydration fills it in independently.
      setActiveTaskId(targetWorkspacePath, taskId, targetWorkspaceIdentity);
      onNavigateToTask?.();
    },
    [activateTabByPath, intl, onNavigateToTask, baseServices, tabStoreApi, setActiveTaskId],
  );

  const handleOpenAutomations = useCallback(
    (automationId?: string, automationTab?: AutomationsNavigationTab) => {
      const normalizedAutomationId = automationId?.trim() || undefined;
      // Automations used to only switch WorkspaceShellLayout's local view, bypassing
      // browser-style navigation history entirely, so the top forward/back could not return to or restore that page. Here it is pushed onto the stack as a
      // formal navigation target isolated by workspace identity; history replay only consumes entries, never pushes again.
      taskNavPushAutomations(
        workspaceAbsPath,
        workspaceIdentity,
        normalizedAutomationId,
        automationTab,
      );
      onNavigateToAutomations?.({
        workspacePath: workspaceAbsPath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        ...(normalizedAutomationId ? { automationId: normalizedAutomationId } : {}),
        ...(automationTab ? { automationTab } : {}),
      });
    },
    [onNavigateToAutomations, taskNavPushAutomations, workspaceAbsPath, workspaceIdentity],
  );

  const handleOpenPluginStore = useCallback(() => {
    taskNavPushPluginStore(workspaceAbsPath, workspaceIdentity);
    onNavigateToPluginStore?.({ workspacePath: workspaceAbsPath, workspaceIdentity });
  }, [onNavigateToPluginStore, taskNavPushPluginStore, workspaceAbsPath, workspaceIdentity]);

  const navigateHistory = useCallback(
    async (direction: "back" | "forward") => {
      const sessionStore = useSparkSessionStore.getState();
      const origin = sessionStore.getWorkspaceState(workspaceAbsPath, workspaceIdentity);
      if (
        shouldBlockTaskSelectionDuringModelRestart(
          origin.modelSwitchPending,
          origin.modelSwitchStage,
        )
      ) {
        toast(intl.formatMessage({ id: "taskList.switchBlockedByModelRestart" }));
        return;
      }
      const request = ++navigationVersion.current;
      const originalHistory = sessionStore.taskNavHistory;
      const originalTabId = tabStoreApi.getState().activeTabId;
      const isCurrent = () => {
        const state = useSparkSessionStore.getState();
        const current = state.getWorkspaceState(workspaceAbsPath, workspaceIdentity);
        return (
          request === navigationVersion.current &&
          state.taskNavHistory === originalHistory &&
          tabStoreApi.getState().activeTabId === originalTabId &&
          current.activeTaskId === origin.activeTaskId &&
          current.draftFocusVersion === origin.draftFocusVersion
        );
      };
      const step = direction === "back" ? goBack : goForward;
      let history = originalHistory;
      try {
        for (let next = step(history); next; next = step(history)) {
          const { entry } = next;
          if (isAutomationsNavEntry(entry) || isPluginStoreNavEntry(entry)) {
            if (!isCurrent()) return;
            useSparkSessionStore.setState({ taskNavHistory: next.history });
            activateTabByPath(entry.workspacePath, { workspaceIdentity: entry.workspaceIdentity });
            if (isAutomationsNavEntry(entry)) onNavigateToAutomations?.(entry);
            else onNavigateToPluginStore?.(entry);
            return;
          }
          const targetTab = tabStoreApi
            .getState()
            .tabs.find(
              (tab) =>
                isWorkspaceTab(tab) &&
                buildTaskWorkspaceKey(tab.workspacePath, tab.workspaceIdentity) ===
                  buildTaskWorkspaceKey(entry.workspacePath, entry.workspaceIdentity),
            );
          const remoteSessionId =
            targetTab && isWorkspaceTab(targetTab) ? targetTab.remoteSessionId : undefined;
          const remote = Boolean(
            entry.workspaceIdentity ||
            (targetTab && isWorkspaceTab(targetTab) && targetTab.remoteTarget),
          );
          const services = remoteSessionId
            ? getRemoteWorkspaceSession(remoteSessionId)?.services
            : remote
              ? undefined
              : baseServices;
          if (!services) throw new Error("Navigation target is disconnected");
          // The sidebar has migrated to the project tree; an old cache miss does not mean deletion - trust only the Host index's explicit empty result.
          // Do not move the real cursor during the query; a new selection, draft or connection generation change invalidates late results.
          const meta = await services.sparkTaskService.getTaskMeta({
            workspacePath: entry.workspacePath,
            workspaceIdentity: entry.workspaceIdentity,
            taskId: entry.taskId,
          });
          if (
            !isCurrent() ||
            (remoteSessionId && getRemoteWorkspaceSession(remoteSessionId)?.services !== services)
          )
            return;
          if (!meta) {
            // Delete only the exact entry queried this time, keeping the current position; batch-deleting duplicate tasks would skip adjacent targets.
            history = {
              entries: history.entries.filter((_, index) => index !== next.history.cursor),
              cursor: history.cursor - (next.history.cursor < history.cursor ? 1 : 0),
            };
            continue;
          }
          const targetState = useSparkSessionStore
            .getState()
            .getWorkspaceState(entry.workspacePath, entry.workspaceIdentity);
          if (
            shouldBlockTaskSelectionDuringModelRestart(
              targetState.modelSwitchPending,
              targetState.modelSwitchStage,
            )
          ) {
            toast(intl.formatMessage({ id: "taskList.switchBlockedByModelRestart" }));
            return;
          }
          const workspace = ensureTaskNavigationWorkspace({
            workspacePath: entry.workspacePath,
            workspaceIdentity: entry.workspaceIdentity,
            activateTabByPath,
            addLocalWorkspaceTab: (path) => {
              tabStoreApi.getState().addTab(path);
            },
          });
          if (!workspace.accepted) throw new Error("Navigation target is disconnected");
          // Shares the workbench owner with sidebar selection, avoiding changing only the shell activeTaskId while the split view still shows the original session.
          if (!isWebRemoteControl)
            selectWorkbenchSession(
              origin.activeTaskId
                ? {
                    sessionId: origin.activeTaskId,
                    workspaceScope: { workspacePath: workspaceAbsPath, workspaceIdentity },
                  }
                : null,
              {
                workspacePath: entry.workspacePath,
                workspaceIdentity: entry.workspaceIdentity,
                remoteSessionId,
                sessionId: entry.taskId,
              },
            );
          useSparkSessionStore.setState({ taskNavHistory: next.history });
          handleSelectTask(
            entry.workspacePath,
            entry.taskId,
            entry.workspaceIdentity,
            meta.unreadAt,
          );
          return;
        }
        if (isCurrent()) {
          useSparkSessionStore.setState({ taskNavHistory: history });
          toast(
            intl.formatMessage({
              id: direction === "back" ? "taskNav.noMoreBack" : "taskNav.noMoreForward",
            }),
          );
        }
      } catch (error) {
        if (!isCurrent()) return;
        logger.warn("[task-navigation] The history target lookup or open failed, keeping the current selection and history", {
          direction,
          error,
        });
        toast(intl.formatMessage({ id: "automations.runs.openSessionFailed" }));
      }
    },
    [
      activateTabByPath,
      baseServices,
      handleSelectTask,
      intl,
      isWebRemoteControl,
      onNavigateToAutomations,
      onNavigateToPluginStore,
      tabStoreApi,
      workspaceAbsPath,
      workspaceIdentity,
    ],
  );
  const handleTaskNavBack = useCallback(() => {
    void navigateHistory("back");
  }, [navigateHistory]);
  const handleTaskNavForward = useCallback(() => {
    void navigateHistory("forward");
  }, [navigateHistory]);

  const canGoBack = navCanGoBack(taskNavHistory);
  const canGoForward = navCanGoForward(taskNavHistory);
  // Deep components' jump requests (spec 0.13) land here: this hook is the sole owner of handleSelectTask,
  // and only with the subscription placed here can a second navigation path not appear. App mounts once, so the subscriber is unique.
  const selectTaskRef = useRef(handleSelectTask);
  useLayoutEffect(() => {
    selectTaskRef.current = handleSelectTask;
  });
  useEffect(() => {
    const subscription = onTaskNavigationRequested((request) => {
      selectTaskRef.current(request.workspacePath, request.taskId, request.workspaceIdentity);
    });
    return () => subscription.dispose();
  }, []);

  const currentWorkspaceState = useSparkSessionStore.getState().getWorkspaceState(workspaceAbsPath);
  const isTaskSwitchLockedByModelRestart = shouldBlockTaskSelectionDuringModelRestart(
    currentWorkspaceState.modelSwitchPending,
    currentWorkspaceState.modelSwitchStage,
  );
  const canTaskNavBack = canGoBack && !isTaskSwitchLockedByModelRestart;
  const canTaskNavForward = canGoForward && !isTaskSwitchLockedByModelRestart;

  return {
    handleSelectTask,
    handleOpenAutomations,
    handleOpenPluginStore,
    handleTaskNavBack,
    handleTaskNavForward,
    canGoBack,
    canGoForward,
    canTaskNavBack,
    canTaskNavForward,
  };
}
