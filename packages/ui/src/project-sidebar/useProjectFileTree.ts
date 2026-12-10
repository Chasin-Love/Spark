import { useCallback, useEffect, useRef } from "react";
import type {
  IRemoteProjectService,
  ProjectSidebarProps,
  ProjectTask,
  RemoteProjectDirectory,
  VirtualProject,
} from "@/project-sidebar/contract.js";
import { getPathLeaf } from "@/lib/path.js";
import { resolveProjectFileTarget } from "@/project-sidebar/project-file-navigation.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";
import { useRemoteWorkspaceConnectionGate } from "@/project-sidebar/useRemoteWorkspaceConnectionGate.js";

export function useProjectFileTree(
  props: ProjectSidebarProps,
  directory: RemoteProjectDirectory,
  remoteService?: IRemoteProjectService,
) {
  const {
    workspacePath,
    workspaceIdentity,
    webRemoteControlWorkspaceSwitcher,
    onConnectRemote,
    onSelectRemoteProject,
    onCancelRemoteProject,
    onOpenFileManager,
    fileTreeOpenRequest,
    reconnectingRemoteWorkspaceKeys,
  } = props;
  const { hosts } = directory;
  const request = useRef(0);
  const waitForConnection = useRemoteWorkspaceConnectionGate(reconnectingRemoteWorkspaceKeys);
  const consumedRequest = useRef<ProjectSidebarProps["fileTreeOpenRequest"]>(null);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  useEffect(() => {
    const next = fileTreeOpenRequest;
    if (!next || consumedRequest.current === next || !onOpenFileManager) return;
    consumedRequest.current = next;
    request.current++;
    onOpenFileManager(next.target);
  }, [fileTreeOpenRequest, onOpenFileManager]);
  const openFiles = useCallback(
    async (project: VirtualProject, rootPath: string) => {
      const generation = ++request.current;
      const isCurrent = () => generation === request.current;
      // Bug cause: the generation only blocked the file panel at the very end, and a superseded old request, after waiting for the reconnect to finish, would still connect the device and bind,
      // bind switches the tab, creates a new draft, and also grabs the in-flight connection of the same device, making the latest request fail. Now the generation is handed to navigation
      // and bind, and an old request exits before initiating a connection, taking over a connection, and writing the tab; being superseded is the user's new intent, and the old request shows no error.
      const target = await resolveProjectFileTarget({
        isCurrent,
        project,
        rootPath,
        props: {
          workspacePath,
          workspaceIdentity,
          webRemoteControlWorkspaceSwitcher,
          onConnectRemote,
          onSelectRemoteProject,
          onCancelRemoteProject,
        },
        remoteService,
        isRemote: hosts.some((host) => host.id === project.hostId),
        findSession: (identity) =>
          Object.values(useRemoteWorkspaceSessionStore.getState().sessionsById).find(
            (session) => session.workspaceIdentity === identity,
          ),
        waitForPendingConnection: waitForConnection,
      }).catch((error: unknown) => {
        if (isCurrent()) throw error;
        return null;
      });
      // Reason: connection completion may be later than another view/close, and an old target must not overwrite the latest file tree selection.
      if (target && isCurrent()) onOpenFileManager?.(target);
    },
    // Reason: depending on the whole props would propagate unrelated changes such as the back button to all projects; keep the real navigation dependencies and the cancellation generation.
    [
      workspacePath,
      workspaceIdentity,
      webRemoteControlWorkspaceSwitcher,
      onConnectRemote,
      onSelectRemoteProject,
      onCancelRemoteProject,
      onOpenFileManager,
      hosts,
      remoteService,
      waitForConnection,
    ],
  );

  const openTaskFiles = useCallback(
    async (task: ProjectTask, remoteSessionId?: string) => {
      const generation = ++request.current;
      const identity = task.workspaceIdentity?.trim();
      const key = identity || task.workspacePath;
      if (
        webRemoteControlWorkspaceSwitcher &&
        (workspaceIdentity?.trim() || workspacePath) !== key
      ) {
        await webRemoteControlWorkspaceSwitcher.switchWorkspace(key, {
          taskHostId: task.hostId,
          fileTreeTaskId: task.taskId,
          mobileNavigationIntent: "chat",
        });
        // Across workspaces the new Root consumes the file request, and the old page must not create a tab again.
        return;
      }
      if (generation !== request.current) return;
      const sessions = useRemoteWorkspaceSessionStore.getState();
      const sessionId = identity
        ? (sessions.sessionIdByWorkspaceIdentity[identity] ?? remoteSessionId)
        : undefined;
      const session = sessionId ? sessions.sessionsById[sessionId] : undefined;
      // Reason: a remote cwd can have the same name as a local one; accept only the session corresponding to that task's identity, and do not fall back to a local read.
      // The phone bridge stores the identity binding separately in the index, and does not necessarily write it again into the session metadata.
      if (
        identity &&
        (!session ||
          (sessions.sessionIdByWorkspaceIdentity[identity] !== sessionId &&
            session.workspaceIdentity !== identity))
      )
        throw new Error("project.connection-unavailable");
      // The files of a worktree task are in its own cwd, not in the project main directory (docs/git/worktree.md §3.7).
      const filesPath = task.cwd ?? task.workspacePath;
      onOpenFileManager?.({
        workspacePath: filesPath,
        workspaceName: getPathLeaf(filesPath) || filesPath,
        ...(identity ? { workspaceIdentity: identity, workspaceRemoteSessionId: sessionId } : {}),
      });
    },
    [webRemoteControlWorkspaceSwitcher, workspaceIdentity, workspacePath, onOpenFileManager],
  );
  return { openFiles, openTaskFiles };
}
