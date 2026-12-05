// The session's cwd and the managed worktree it is in (docs/git/worktree.md §2.1, §3.7, §3.12).
// Reads only the task metadata of the Host tasks-index (the same data source as the session header); worktree tasks appear only locally,
// and remote sessions are not read. cwd defaults to the workspace directory.
import { useEffect, useState } from "react";
import { useIndexedTaskMeta } from "@/hooks/useWorkspaceActiveTaskState.js";
import { useServices } from "@/hooks/useServices.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";

export interface TaskWorktreePlacement {
  cwd: string;
  /** undefined for an ordinary task. */
  worktreeRoot: string | undefined;
  /** false when the worktree has been deleted, and the task is treated as read-only; always true for an ordinary task. */
  worktreeAvailable: boolean;
}

export function useTaskWorktreePlacement({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  sessionId,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  sessionId: string | null | undefined;
}): TaskWorktreePlacement {
  const { managedWorktreeService } = useServices();
  const { broadcastService } = useBaseWorkspaceServices();
  // Bug cause: it used to read from the task list cache of the renderer store, and new sessions and fork child tasks are not in the cache,
  // so cwd fell back to the workspace, and the Git panel and the fork menu treated a worktree task as an ordinary task.
  const local = !workspaceIdentity?.trim() && !remoteSessionId;
  const meta = useIndexedTaskMeta({
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    taskId: local ? (sessionId ?? null) : null,
  });
  const worktreeRoot = meta?.worktreeRoot;
  const [unavailableRoot, setUnavailableRoot] = useState<string | null>(null);
  useEffect(() => {
    if (!worktreeRoot || !managedWorktreeService) return;
    let disposed = false;
    // The sequence number is incremented on every check, and only the latest result may be written, so an earlier request arriving late does not overwrite a new result.
    let latest = 0;
    const check = () => {
      const request = ++latest;
      void managedWorktreeService.isWorktreeAvailable({ worktreeRoot }).then(
        (available) => {
          if (!disposed && request === latest) setUnavailableRoot(available ? null : worktreeRoot);
        },
        // A query failure is not judged as read-only: read-only is triggered only by a definite "does not exist".
        (error: unknown) => logger.warn("[worktree] Failed to read the worktree availability", { error }),
      );
    };
    // Reason for fix: it used to query only when worktreeRoot changed; after a worktree is deleted worktreeRoot does not change, and the input area
    // of an already open task stayed writable. After a successful delete the Host publishes a project change, and that is the sole trigger for re-querying, with no polling (§3.12).
    const projects = broadcastService.onMessage((event) => {
      if (event.channel === "state:projects") check();
    });
    check();
    return () => {
      disposed = true;
      projects.dispose();
    };
  }, [broadcastService, managedWorktreeService, worktreeRoot]);
  return {
    cwd: meta?.cwd ?? workspacePath,
    worktreeRoot,
    worktreeAvailable: !worktreeRoot || unavailableRoot !== worktreeRoot,
  };
}
