import type {
  WebRemoteControlMobileNavigationIntent,
  WebRemoteControlTaskTarget,
} from "@spark/shared";
import { resolveWebRemoteControlWorkspaceKey } from "@spark/shared";
import { logger } from "@/logger.js";
import type { WebRemoteControlWorkspaceSwitcherApi } from "@/root/types.js";

export function buildWebRemoteControlTaskRowKey(task: WebRemoteControlTaskTarget): string {
  return `${resolveWebRemoteControlWorkspaceKey(task)}:${task.taskId}`;
}

interface OpenWebRemoteControlTaskOptions {
  switcher: WebRemoteControlWorkspaceSwitcherApi;
  activeWorkspacePath: string;
  activeWorkspaceIdentity?: string;
  activeTaskId: string | null;
  task: WebRemoteControlTaskTarget;
  markTaskReadOnOpen?: boolean;
  mobileNavigationIntent?: WebRemoteControlMobileNavigationIntent;
  onSelectTask: (
    targetWorkspacePath: string,
    taskId: string,
    targetWorkspaceIdentity?: string,
  ) => void;
  onNavigateToChat?: () => void;
  onTaskOpen?: (options: { crossWorkspace: boolean }) => void;
  onSwitchingChange?: (switching: boolean) => void;
  onNavigateHome?: () => void;
  setSwitchingTaskKey?: (taskKey: string | null) => void;
  setError?: (error: string | null) => void;
}

function isDisconnectedRemoteWorkspaceBridgeError(message: string): boolean {
  return message.includes("远程工作区尚未连接") || message.includes("请先重连");
}

export async function openWebRemoteControlTask({
  activeWorkspaceIdentity,
  activeWorkspacePath,
  markTaskReadOnOpen,
  mobileNavigationIntent,
  onNavigateHome,
  onNavigateToChat,
  onSelectTask,
  onSwitchingChange,
  onTaskOpen,
  setError,
  setSwitchingTaskKey,
  switcher,
  task,
}: OpenWebRemoteControlTaskOptions): Promise<void> {
  const activeWorkspaceKey = resolveWebRemoteControlWorkspaceKey({
    workspacePath: activeWorkspacePath,
    workspaceIdentity: activeWorkspaceIdentity,
  });
  const taskWorkspaceKey = resolveWebRemoteControlWorkspaceKey(task);
  const isCrossWorkspace = taskWorkspaceKey !== activeWorkspaceKey;
  onTaskOpen?.({ crossWorkspace: isCrossWorkspace });

  if (!isCrossWorkspace) {
    if (markTaskReadOnOpen && typeof task.unreadAt === "number" && switcher.markTaskRead) {
      const logReadFailure = (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        // A failed unread write must not stop the user from opening the task; after returning to the home page the blue dot is restored from the authoritative tasks-index snapshot.
        logger.warn("[useWebRemoteControlTaskOpen] Failed to mark the task as read on the phone", {
          error: message,
          taskId: task.taskId,
          workspaceKey: taskWorkspaceKey,
        });
      };
      try {
        // Fix reason: the unread state of the phone's project sidebar comes from the Host's task row snapshot, and the current Root's query cache
        // may not be hydrated yet. "The user has viewed it" is expressed explicitly here, and it must not keep depending on a cache hit in the desktop selection logic.
        void switcher.markTaskRead(task).catch(logReadFailure);
      } catch (err) {
        logReadFailure(err);
      }
    }
    onSelectTask(task.workspacePath, task.taskId, task.workspaceIdentity);
    try {
      await switcher.updateMobileViewState?.(taskWorkspaceKey, task.taskId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("[useWebRemoteControlTaskOpen] Failed to update the phone viewing state", {
        error: message,
        taskId: task.taskId,
        workspaceKey: taskWorkspaceKey,
      });
    }
    onNavigateToChat?.();
    return;
  }

  const rowKey = buildWebRemoteControlTaskRowKey(task);
  onSwitchingChange?.(true);
  setSwitchingTaskKey?.(rowKey);
  setError?.(null);
  logger.info("[useWebRemoteControlTaskOpen] Started switching the remote control workspace", {
    taskId: task.taskId,
    workspaceKey: taskWorkspaceKey,
  });

  try {
    await switcher.switchWorkspace(taskWorkspaceKey, {
      taskId: task.taskId,
      ...(task.hostId ? { taskHostId: task.hostId } : {}),
      ...(mobileNavigationIntent ? { mobileNavigationIntent } : {}),
      ...(markTaskReadOnOpen && typeof task.unreadAt === "number"
        ? { markTaskReadExpectedUnreadAt: task.unreadAt }
        : {}),
    });
  } catch (err) {
    // What the bridge requester rejects is a plain object that keeps reason; using String directly would lose the error text.
    const message =
      err && typeof err === "object" && "message" in err && typeof err.message === "string"
        ? err.message
        : String(err);
    logger.error("[useWebRemoteControlTaskOpen] Failed to open the remote task", {
      error: message,
      taskId: task.taskId,
      workspaceKey: taskWorkspaceKey,
    });
    setSwitchingTaskKey?.(null);
    onSwitchingChange?.(false);
    if (isDisconnectedRemoteWorkspaceBridgeError(message)) {
      // Bugfix: after the phone reconnects, the workspace list may not yet be synced to the new remoteSessionId,
      // and opening a task then would be refused by desktop main when creating the bridge. It falls back to the project sidebar home page here,
      // so the user sees the disconnected state and the reconnect button, instead of being stuck on an error hint in the chat page.
      onNavigateHome?.();
      return;
    }
    setError?.(message);
  }
}
