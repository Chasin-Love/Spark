// The data hook of the managed worktree management dialog (docs/git/worktree.md §3.6).
// The sole source of truth is the Host's listWorktrees; here only the display projection of the latest read result is kept, with no caching and no merging.
import { useCallback, useEffect, useRef, useState } from "react";
import type { IManagedWorktreeService, ManagedWorktreeGroup } from "@/project-sidebar/contract.js";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";

/**
 * A worktree exists only on the local Host: when the current tab is remote, useServices() points to the remote,
 * so it is always read from base services; phones and old Hosts return undefined when absent, and the entry is not shown.
 */
export function useManagedWorktreeService(): IManagedWorktreeService | undefined {
  return useOptionalBaseWorkspaceServices()?.managedWorktreeService;
}

export interface ManagedWorktreeListState {
  /** null = never read successfully yet. During a re-read the previous result is kept, to avoid the list flashing empty. */
  groups: ManagedWorktreeGroup[] | null;
  loading: boolean;
  /** Diagnostic info of the latest failed read; cleared after a successful read. */
  error: string | null;
}

export function useManagedWorktreeList(service: IManagedWorktreeService, projectId: string) {
  const [state, setState] = useState<ManagedWorktreeListState>({
    groups: null,
    loading: true,
    error: null,
  });
  // It is re-read after delete and record removal; only the result of the last request is adopted, and a late old result is discarded.
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    const current = ++sequence.current;
    setState((previous) => ({ ...previous, loading: true, error: null }));
    try {
      const { groups } = await service.listWorktrees({ projectId });
      if (current !== sequence.current) return;
      setState({ groups, loading: false, error: null });
    } catch (cause) {
      if (current !== sequence.current) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      logger.warn("[managed-worktree] Failed to read the worktree list", { projectId, error: message });
      setState((previous) => ({ ...previous, loading: false, error: message }));
    }
  }, [service, projectId]);

  useEffect(() => {
    void reload();
    return () => {
      // After the dialog closes, no more state is written into an unmounted component.
      sequence.current += 1;
    };
  }, [reload]);

  return { ...state, reload };
}
