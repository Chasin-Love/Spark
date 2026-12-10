import { parseRemoteWorkspaceIdentity } from "@spark/shared";
import type { V4SessionDeletionPreviewBatchItem } from "@spark/shared/zcode-protocol-v4";
import { isArchivedTaskDeletionBatchUnsupported } from "@/project-sidebar/contract.js";
import type {
  ProjectTaskRef,
  ISparkTaskService,
  IWindowControllerService,
  WindowHostControllerMutation,
  WindowHostTaskAddress,
} from "@/project-sidebar/contract.js";
export type ProjectTaskMutation = Exclude<
  WindowHostControllerMutation,
  { kind: "open" | "resume" }
>;
interface ProjectTaskPorts {
  service: ISparkTaskService;
  controller?: IWindowControllerService;
}
function taskAddress(task: ProjectTaskRef, remoteSessionId?: string | null): WindowHostTaskAddress {
  const identity = parseRemoteWorkspaceIdentity(task.workspaceIdentity ?? "");
  return {
    workspacePath: task.workspacePath,
    workspaceIdentity: task.workspaceIdentity,
    taskId: task.taskId,
    ...(remoteSessionId ? { remoteSessionId } : {}),
    ...(identity?.kind === "server" ? { sourceServerId: identity.sourceServerId } : {}),
  };
}
/** The viewed event reads the marker of the sole owner; it does not borrow the UI row cache, nor use a local service across Sources. */
export function readProjectTaskMeta(
  ports: ProjectTaskPorts,
  task: ProjectTaskRef,
  remoteSessionId?: string | null,
) {
  return ports.controller
    ? ports.controller.getTaskMeta({ address: taskAddress(task, remoteSessionId) })
    : ports.service.getTaskMeta(task);
}
/** The two list entries share the full address and command routing; organization state and CLI facts are each still written only by their original owners. */
export async function mutateProjectTask(
  ports: ProjectTaskPorts,
  task: ProjectTaskRef,
  mutation: ProjectTaskMutation,
  remoteSessionId?: string | null,
) {
  const target = {
    workspacePath: task.workspacePath,
    workspaceIdentity: task.workspaceIdentity,
    taskId: task.taskId,
  };
  if (ports.controller)
    return ports.controller.mutateTask({
      address: taskAddress(task, remoteSessionId),
      mutation,
    });
  switch (mutation.kind) {
    case "archive":
      return mutation.archived
        ? ports.service.archiveTask(target)
        : ports.service.unarchiveTask(target);
    case "delete":
      await ports.service.deleteTask(target);
      return null;
    case "rename":
      return ports.service.renameTask({ ...target, title: mutation.title });
    case "pin":
      return ports.service.setTaskPinned({ ...target, pinned: mutation.pinned });
    case "mark-read":
      return ports.service.setTaskUnread({
        ...target,
        unread: false,
        expectedUnreadAt: mutation.expectedUnreadAt,
      });
    case "mark-unread":
      return ports.service.setTaskUnread({ ...target, unread: true });
  }
}

/** Single-item pre-check: used item by item as a fallback when the batch method is unavailable (an old Host). */
function previewProjectTaskDeletion(
  ports: ProjectTaskPorts,
  task: ProjectTaskRef,
  remoteSessionId?: string | null,
) {
  return ports.controller
    ? ports.controller.previewArchivedTaskDeletion({ address: taskAddress(task, remoteSessionId) })
    : ports.service.previewArchivedTaskDeletion(task);
}
/** Archive permanent deletion is independent of the old soft-delete command; pre-check and execution use the same Source identity.
 * Pre-check runs per batch and results follow the input order; each item keeps its own Source identity. */
export async function previewProjectTaskDeletions(
  ports: ProjectTaskPorts,
  targets: Array<{ task: ProjectTaskRef; remoteSessionId?: string | null }>,
): Promise<{ results: V4SessionDeletionPreviewBatchItem[] }> {
  try {
    return ports.controller
      ? await ports.controller.previewArchivedTaskDeletions({
          addresses: targets.map(({ task, remoteSessionId }) => taskAddress(task, remoteSessionId)),
        })
      : await ports.service.previewArchivedTaskDeletions({
          tasks: targets.map(({ task }) => ({
            taskId: task.taskId,
            workspacePath: task.workspacePath,
            ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
          })),
        });
  } catch (error) {
    if (!isArchivedTaskDeletionBatchUnsupported(error)) throw error;
    // Compatible with an old Host: it does not know the batch method, so call the single-item pre-check item by item and assemble the same ordered result.
    const results: V4SessionDeletionPreviewBatchItem[] = [];
    for (const { task, remoteSessionId } of targets)
      results.push(
        await previewProjectTaskDeletion(ports, task, remoteSessionId).then(
          (preview) => ({ preview }),
          (itemError: unknown) => ({
            error: {
              code: (itemError instanceof Error && itemError.message) || "session-data.unavailable",
            },
          }),
        ),
      );
    return { results };
  }
}
export function permanentlyDeleteProjectTask(
  ports: ProjectTaskPorts,
  task: ProjectTaskRef,
  revision: string,
  operationId: string,
  remoteSessionId?: string | null,
) {
  return ports.controller
    ? ports.controller.permanentlyDeleteArchivedTask({
        address: taskAddress(task, remoteSessionId),
        revision,
        operationId,
      })
    : ports.service.permanentlyDeleteArchivedTask({ ...task, revision, operationId });
}
