import type { SparkProvider } from "@spark/shared";
import { selectWorkspaceSparkState, useSparkSessionStore } from "@/store/sparkSessionStore.js";
import type { WorkspaceSparkUIState } from "@/store/sparkSessionStoreTypes.js";
import { useTabStore } from "@/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/store/tabStore.js";

export function resolveChatViewActiveTaskProvider(
  taskId: string | null,
  workspaceState: Pick<
    WorkspaceSparkUIState,
    "selectedProvider" | "taskListCache" | "optimisticTaskListByTaskId"
  >,
): SparkProvider {
  if (!taskId) {
    return workspaceState.selectedProvider;
  }

  // The $/ skill list and the / panel in the input box used to look only at the provider currently selected in the workspace.
  // Once the user switched to a history task, a fork task, or the task provider briefly disagreed with the workspace default,
  // the panel would mix in another agent's skills, and even the available_skills injected before sending would drift along.
  // Here the task's own provider is uniformly read first, making "the task currently being viewed" the only source of truth.
  // In addition, after a successful Agent switch, the old provider in taskListCache may refresh one beat later;
  // the optimistic meta is the latest result the frontend just confirmed, so optimistic must be taken first for the icon to switch immediately.
  return (
    workspaceState.optimisticTaskListByTaskId[taskId]?.provider ??
    workspaceState.taskListCache?.find((task) => task.taskId === taskId)?.provider ??
    workspaceState.selectedProvider
  );
}

export function useChatViewActiveTaskProvider(
  taskId: string | null,
  workspacePath: string,
  workspaceIdentity?: string,
) {
  const activeTabWorkspaceIdentity = useTabStore((state) => {
    if (!state.activeTabId) {
      return undefined;
    }

    const activeTab = state.tabs.find((tab) => tab.id === state.activeTabId);
    if (!activeTab || !isWorkspaceTab(activeTab) || activeTab.workspacePath !== workspacePath) {
      return undefined;
    }

    return activeTab.workspaceIdentity;
  });
  const resolvedWorkspaceIdentity = workspaceIdentity ?? activeTabWorkspaceIdentity;

  return useSparkSessionStore((state) => {
    const workspaceState = selectWorkspaceSparkState(
      state,
      workspacePath,
      resolvedWorkspaceIdentity,
    );

    return resolveChatViewActiveTaskProvider(taskId, workspaceState);
  });
}
