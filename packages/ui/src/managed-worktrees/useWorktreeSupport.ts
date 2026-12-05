// Visibility and availability of worktree entries (the composer checkbox, "fork in a new worktree") (docs/git/worktree.md §3.1).
// Visible: a local Git repository; available: the project CLI declares worktreeCwd in runtime/capabilities.
import { useEffect, useState } from "react";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";

export interface WorktreeSupport {
  visible: boolean;
  available: boolean;
}

const HIDDEN: WorktreeSupport = { visible: false, available: false };

export function useWorktreeSupport(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  enabled: boolean,
): WorktreeSupport {
  const { managedWorktreeService, gitService } = useServices();
  const [state, setState] = useState<{ path: string; support: WorktreeSupport } | null>(null);
  const active = enabled && Boolean(managedWorktreeService) && !workspaceIdentity?.trim();
  useEffect(() => {
    if (!active || !managedWorktreeService) return;
    let disposed = false;
    void Promise.all([
      gitService.getWorkspaceRepositoryInfo({ workspacePath }),
      managedWorktreeService.supportsWorktreeCwd({ workspacePath }),
    ]).then(
      ([info, supported]) => {
        if (disposed) return;
        const visible = info.kind !== "not-repository";
        setState({ path: workspacePath, support: { visible, available: visible && supported } });
      },
      (error: unknown) => {
        // A query failure is treated as not visible: the existing one-click fork is kept, and the conversation is not blocked.
        logger.warn("[worktree] Failed to read the worktree capability", { error });
        if (!disposed) setState({ path: workspacePath, support: HIDDEN });
      },
    );
    return () => {
      disposed = true;
    };
  }, [active, gitService, managedWorktreeService, workspacePath]);
  return active && state?.path === workspacePath ? state.support : HIDDEN;
}
