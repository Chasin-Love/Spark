import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { IServiceAccessor } from "@spark/services";
import type { TaskChatMessage as TestChatMessage } from "@/lib/taskChatMessageTypes.js";
import type { BrowserNavigationRequest } from "@/hooks/useAppPanels.js";
import { logger } from "@/logger.js";
import {
  getWorkspaceDisplayedTaskState,
  getWorkspaceInitState,
  useSparkSessionStore,
} from "@/store/sparkSessionStore.js";

export function useWorkspaceShellLifecycle({
  workspaceAbsPath,
  workspaceIdentity,
  services,
  setBrowserNavigationRequest,
  setTestMessages,
}: {
  workspaceAbsPath: string;
  workspaceIdentity?: string;
  services: IServiceAccessor;
  setBrowserNavigationRequest: Dispatch<SetStateAction<BrowserNavigationRequest | null>>;
  setTestMessages: Dispatch<SetStateAction<TestChatMessage[] | null>>;
}) {
  const previousWorkspaceAbsPathRef = useRef(workspaceAbsPath);

  useEffect(() => {
    if (previousWorkspaceAbsPathRef.current === workspaceAbsPath) {
      return;
    }

    previousWorkspaceAbsPathRef.current = workspaceAbsPath;

    // Root previously relied on changing the key by workspacePath to "rebuild the whole App tree on workspace switch",
    // which conveniently cleared local state but also unmounted the sidebar / TaskList together, causing a whole-column flicker on task switch.
    // Now that the same App instance is kept, only state truly bound to the old workspace is explicitly cleaned,
    // avoiding leaking the previous project's code preview or test coverage messages into the new project.
    // The side pane now does memory restoration by workspaceIdentity/workspacePath.
    // Git/source or tabs must not be cleared by workspacePath changes here, or switching back across workspaces would overwrite the cache.
    setBrowserNavigationRequest(null);
    setTestMessages(null);
  }, [setBrowserNavigationRequest, setTestMessages, workspaceAbsPath]);

  useEffect(() => {
    return () => {
      const currentWorkspaceState = useSparkSessionStore
        .getState()
        .getWorkspaceState(workspaceAbsPath);
      const displayedTaskState = getWorkspaceDisplayedTaskState(currentWorkspaceState);
      if (
        currentWorkspaceState.activeTaskId ||
        displayedTaskState.taskStatus === "creating" ||
        displayedTaskState.taskStatus === "streaming"
      ) {
        return;
      }

      // A prewarmed session makes even a workspace with no task keep a Spark Agent process resident.
      // If these "prewarmed but never actually used" sessions are not cleaned when switching away from a tab, switching back and forth
      // across several workspaces leaves multiple idle processes running in the background. Here a best-effort reclaim runs when leaving the current workspace.
      // The workspace initialization state must also be synced back to idle, or the next entry into the page may still see
      // the previous round's leftover ready/failed. Under a single Spark Agent, this no longer cleans up by provider loop.
      const workspaceInitState = getWorkspaceInitState(currentWorkspaceState);
      if (workspaceInitState.status === "idle") {
        return;
      }

      const provider = currentWorkspaceState.selectedProvider;
      logger.info(
        `[App] Rolling back the workspace warm-up state workspace=${workspaceAbsPath} provider=${provider}`,
      );
      useSparkSessionStore
        .getState()
        .setWorkspaceInitAttempts(workspaceAbsPath, 0, workspaceIdentity);
      useSparkSessionStore
        .getState()
        .setWorkspaceInitState(workspaceAbsPath, "idle", null, workspaceIdentity);

      void services.sparkTaskService
        .releaseWorkspacePreparation({
          workspacePath: workspaceAbsPath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          provider,
        })
        .catch((error: unknown) => {
          logger.error(
            `[App] Failed to release the workspace warm-up state workspace=${workspaceAbsPath} provider=${provider}:`,
            error,
          );
        });
    };
  }, [services.sparkTaskService, workspaceIdentity, workspaceAbsPath]);
}
