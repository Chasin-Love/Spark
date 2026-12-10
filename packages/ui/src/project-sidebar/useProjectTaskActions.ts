import { useCallback, useContext, useMemo } from "react";
import { mutateProjectTask, type ProjectTaskMutation } from "@/project-sidebar/task-mutation.js";
import type { ProjectTask } from "@/project-sidebar/contract.js";
import { ProjectTaskListContext } from "@/project-sidebar/ProjectTaskListContext.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useResolvedRemoteWorkspaceSessionId } from "@/hooks/useResolvedRemoteWorkspaceSessionId.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { toast } from "@/components/ui/toast.js";
import { logger } from "@/logger.js";
import { FAVOURITES_KEY, dropFavourite, toggleFavourite, updateOrganise } from "@/lib/sparkChatOrganise.js";

/** UI command adaptation: reuses the original Host entry, and after success handles only this window's display, saving no session facts. */
export function useProjectTaskActions(task: ProjectTask, refresh: () => Promise<void>) {
  const { sparkTaskService: service, windowControllerService: controller } =
    useBaseWorkspaceServices();
  const { onPin } = useContext(ProjectTaskListContext);
  const removeTaskState = useSparkSessionStore((state) => state.removeTaskState);
  const { intl } = useSparkIntl();
  const confirmDialog = useConfirmDialog();
  const remoteSessionId = useResolvedRemoteWorkspaceSessionId(
    task.workspacePath,
    undefined,
    task.workspaceIdentity,
  );
  const target = useMemo(
    () => ({
      workspacePath: task.workspacePath,
      workspaceIdentity: task.workspaceIdentity,
      taskId: task.taskId,
    }),
    [task.workspacePath, task.workspaceIdentity, task.taskId],
  );
  const mutate = useCallback(
    (mutation: ProjectTaskMutation) =>
      mutateProjectTask({ service, controller }, target, mutation, remoteSessionId),
    [service, controller, target, remoteSessionId],
  );
  const report = useCallback(
    (kind: string, error: unknown) => {
      logger.error("[project-sidebar] Task operation failed", { ...target, kind, error });
      toast(intl.formatMessage({ id: `taskList.${kind}Failed` }));
    },
    [intl, target],
  );
  const rename = useCallback(
    async (_id: string, title: string) => {
      const result = await mutate({ kind: "rename", title });
      await refresh();
      return result ?? null;
    },
    [mutate, refresh],
  );
  const pin = useCallback(
    async (_id: string, pinned: boolean) => {
      try {
        const commit = async () => {
          const result = await mutate({ kind: "pin", pinned });
          await refresh();
          return result ?? null;
        };
        // v114 (item 24): "Pin task" also puts the task in the Pinned tile grid (and unpin removes the tile).
        const syncTile = () =>
          updateOrganise(FAVOURITES_KEY, (o) =>
            o.favourites.includes(task.taskId) === pinned ? o : toggleFavourite(o, task.taskId),
          );
        if (onPin) {
          await onPin(task, pinned, commit);
          syncTile();
          return null;
        }
        const result = await commit();
        syncTile();
        return result;
      } catch (error) {
        report("pin", error);
        return null;
      }
    },
    [mutate, refresh, onPin, task, report],
  );
  const archive = useCallback(async () => {
    try {
      const result = await mutate({ kind: "archive", archived: !task.archived });
      // The refactor missed the UI cleanup after archiving, so the sidebar entry disappeared while the main area kept showing it; keep the same semantics as the Header.
      if (!task.archived) {
        removeTaskState(task.workspacePath, task.taskId, task.workspaceIdentity);
        dropFavourite(task.taskId);
      }
      await refresh();
      return result ?? null;
    } catch (error) {
      report("archive", error);
      return null;
    }
  }, [mutate, refresh, task, removeTaskState, report]);
  // v44: used by the Clear button and its Undo; the caller refreshes once.
  const setArchived = useCallback(
    async (archived: boolean) => {
      await mutate({ kind: "archive", archived });
      if (archived) {
        removeTaskState(task.workspacePath, task.taskId, task.workspaceIdentity);
        dropFavourite(task.taskId);
      }
    },
    [mutate, removeTaskState, task.workspacePath, task.taskId, task.workspaceIdentity],
  );
  // Spark: Delete = a safe copy goes to ~/.spark/v2/trash first, then the task is hidden. Nothing is erased.
  const remove = useCallback(async () => {
    try {
      const ok = await confirmDialog({
        title: intl.formatMessage({ id: "taskList.deleteConfirmTitle" }, { title: task.title ?? "" }),
        description: intl.formatMessage({ id: "taskList.deleteConfirmBody" }),
      });
      if (!ok) return null;
      await mutate({ kind: "delete" });
      removeTaskState(task.workspacePath, task.taskId, task.workspaceIdentity);
      dropFavourite(task.taskId);
      await refresh();
      return null;
    } catch (error) {
      report("delete", error);
      return null;
    }
  }, [confirmDialog, intl, mutate, refresh, task, removeTaskState, report]);
  const unread = useCallback(
    async (_id: string, value: boolean) => {
      try {
        const result = await mutate(
          value ? { kind: "mark-unread" } : { kind: "mark-read", expectedUnreadAt: task.unreadAt },
        );
        await refresh();
        return result ?? null;
      } catch (error) {
        report("markAsUnread", error);
        return null;
      }
    },
    [mutate, refresh, task.unreadAt, report],
  );
  return { remoteSessionId, rename, pin, archive, setArchived, remove, unread };
}
