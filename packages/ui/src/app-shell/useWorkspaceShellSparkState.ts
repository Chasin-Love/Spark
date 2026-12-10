import { useShallow } from "zustand/react/shallow";
import {
  getWorkspaceDisplayedTaskState,
  selectWorkspaceSparkState,
  useSparkSessionStore,
  type WorkspaceSparkUIState,
} from "@/store/sparkSessionStore.js";
import { resolveWorkspaceModelConfigSyncScope } from "@/lib/modelConfigSync.js";
import { hasBusyTaskInWorkspaceProvider } from "@/lib/workspaceBusyTaskLock.js";

type WorkspaceShellSparkState = Pick<
  WorkspaceSparkUIState,
  | "activeTaskId"
  | "draftFocusVersion"
  | "modelSwitchPending"
  | "modelSwitchStage"
  | "selectedProvider"
  | "selectedSupplierKey"
  | "configOptions"
  | "optimisticTaskListByTaskId"
  | "workspaceInit"
> &
  ReturnType<typeof getWorkspaceDisplayedTaskState>;

export function useWorkspaceShellSparkState(workspaceAbsPath: string, workspaceIdentity?: string) {
  // App previously subscribed to the whole workspaceSparkState directly, and every streaming chunk changed taskMessagesByTaskId.
  // That dragged the sidebar, Header and Git derived logic into synchronous re-renders together - the long-task string in performance traces was amplified exactly this way.
  // Here the fields the shell truly depends on are narrowed into shallow-compare selectors, keeping the message stream from disturbing unrelated UI.
  const workspaceShellSparkState = useSparkSessionStore(
    useShallow((state): WorkspaceShellSparkState => {
      const workspaceState = selectWorkspaceSparkState(state, workspaceAbsPath, workspaceIdentity);
      const displayedTaskState = getWorkspaceDisplayedTaskState(workspaceState);
      return {
        activeTaskId: workspaceState.activeTaskId,
        draftFocusVersion: workspaceState.draftFocusVersion,
        modelSwitchPending: workspaceState.modelSwitchPending,
        modelSwitchStage: workspaceState.modelSwitchStage,
        selectedProvider: workspaceState.selectedProvider,
        selectedSupplierKey: workspaceState.selectedSupplierKey,
        configOptions: workspaceState.configOptions,
        optimisticTaskListByTaskId: workspaceState.optimisticTaskListByTaskId,
        workspaceInit: workspaceState.workspaceInit,
        taskStatus: displayedTaskState.taskStatus,
        taskError: displayedTaskState.taskError,
      };
    }),
  );

  const reloadSessionDisabled = useSparkSessionStore((state) => {
    const workspaceState = selectWorkspaceSparkState(state, workspaceAbsPath, workspaceIdentity);
    const actionScope = resolveWorkspaceModelConfigSyncScope(workspaceState);
    return hasBusyTaskInWorkspaceProvider(
      actionScope.provider,
      workspaceState.taskRuntimeByTaskId,
      workspaceState.optimisticTaskListByTaskId,
      workspaceState.taskListCache,
      workspaceState.activeTaskId,
    );
  });

  return { workspaceShellSparkState, reloadSessionDisabled };
}
