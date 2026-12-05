import { useEffect } from "react";
import type {
  IPlatformService,
  WebRemoteControlRendererActionRequest,
  WebRemoteControlRendererActionResult,
} from "@spark/shared";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { resolveRemoteWorkspaceSessionIdForTarget } from "@/hooks/useResolvedRemoteWorkspaceSessionId.js";
import { mutateProjectTask } from "@/project-sidebar/task-mutation.js";
import type {
  IProjectService,
  IWindowControllerService,
  ISparkTaskService,
} from "@/project-sidebar/contract.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { logger } from "@/logger.js";

export interface WebRemoteControlRendererActionPorts {
  services: {
    sparkTaskService: ISparkTaskService;
    windowControllerService?: IWindowControllerService;
    /** Uses only the directory-creation capability of the desktop scratch workspace (~/SparkProject/<name>). */
    fileService: { createScratchWorkspace(params: { name: string }): Promise<{ path: string }> };
    projectService?: IProjectService;
  };
  resolveRemoteSessionId: (target: {
    workspacePath: string;
    workspaceIdentity?: string;
  }) => string | null;
  removeTaskState: (workspacePath: string, taskId: string, workspaceIdentity?: string) => void;
}

async function createLocalProject(
  ports: WebRemoteControlRendererActionPorts,
  name: string,
): Promise<{ workspacePath: string; projectId?: string; hostId?: string }> {
  // Directory and validation reuse the desktop scratch workspace: ~/SparkProject/<name>, and a same-named directory is reused idempotently.
  const { path: workspacePath } = await ports.services.fileService.createScratchWorkspace({ name });
  const projectService = ports.services.projectService;
  if (!projectService) return { workspacePath };
  // When the same directory is already registered as a project, reuse it directly, to keep repeated taps on the phone from generating multiple projects with the same root.
  const existing = (await projectService.readProjects()).find(
    (project) =>
      !project.deleted &&
      !project.legacySingleRoot &&
      project.roots.some((root) => root.rootPath === workspacePath),
  );
  const project =
    existing ??
    (await projectService.saveProject({
      name,
      defaultName: name,
      roots: [workspacePath],
      primaryRoot: workspacePath,
    }));
  return { workspacePath, projectId: project.id, hostId: project.hostId };
}

/**
 * Executes phone actions. Pin/archive go through the same mutateProjectTask path as the sidebar's useProjectTaskActions,
 * and after the write the Host's state:projects broadcast drives the desktop sidebar and the phone to re-read, with no extra snapshot pushed here.
 */
export async function executeWebRemoteControlRendererAction(
  request: WebRemoteControlRendererActionRequest,
  ports: WebRemoteControlRendererActionPorts,
): Promise<WebRemoteControlRendererActionResult> {
  if (request.kind === "workspace-create") {
    return {
      requestId: request.requestId,
      success: true,
      ...(await createLocalProject(ports, request.name)),
    };
  }
  const target = {
    taskId: request.taskId,
    workspacePath: request.workspacePath,
    ...(request.workspaceIdentity ? { workspaceIdentity: request.workspaceIdentity } : {}),
  };
  const taskPorts = {
    service: ports.services.sparkTaskService,
    controller: ports.services.windowControllerService,
  };
  const remoteSessionId = ports.resolveRemoteSessionId(target);
  if (request.kind === "task-pin") {
    await mutateProjectTask(
      taskPorts,
      target,
      { kind: "pin", pinned: request.pinned },
      remoteSessionId,
    );
  } else {
    await mutateProjectTask(
      taskPorts,
      target,
      { kind: "archive", archived: request.archived },
      remoteSessionId,
    );
    // Consistent with sidebar archiving: after archiving, clear this window's session state, otherwise the main area keeps showing the archived task; unarchiving does not clean up.
    if (request.archived) {
      ports.removeTaskState(target.workspacePath, target.taskId, target.workspaceIdentity);
    }
  }
  return { requestId: request.requestId, success: true };
}

/** Root-level registration: only the desktop platform provides this IPC, and the Web/phone shell layers naturally skip it. */
export function useWebRemoteControlRendererActions(platform: IPlatformService): void {
  const services = useBaseWorkspaceServices();
  useEffect(() => {
    if (!platform.onWebRemoteControlRendererAction) return;
    return platform.onWebRemoteControlRendererAction(async (request) => {
      try {
        return await executeWebRemoteControlRendererAction(request, {
          services,
          resolveRemoteSessionId: (target) =>
            resolveRemoteWorkspaceSessionIdForTarget({
              workspacePath: target.workspacePath,
              workspaceIdentity: target.workspaceIdentity,
              state: useRemoteWorkspaceSessionStore.getState(),
            }),
          removeTaskState: (...args) => useSparkSessionStore.getState().removeTaskState(...args),
        });
      } catch (error) {
        logger.warn("[web-remote-control] The phone action failed", { kind: request.kind, error });
        return {
          requestId: request.requestId,
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }, [platform, services]);
}
