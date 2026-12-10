// Subscription to worktree creation records (docs/git/worktree.md §6.2). Records live only in Host memory and are the
// sole data source for the creation phase: here only the complete list pushed by the Host is mirrored, and the renderer does not infer phase or progress.
import { useEffect, useState } from "react";
import type { ManagedWorktreeCreation, ManagedWorktreeCreationSettlement } from "@spark/shared";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";

const EMPTY: readonly ManagedWorktreeCreation[] = [];

export function useManagedWorktreeCreations(): readonly ManagedWorktreeCreation[] {
  // Creation records belong only to the local Host; the current project's remote service would send the subscription to a managed-worktrees channel that does not exist.
  const managedWorktreeService = useOptionalBaseWorkspaceServices()?.managedWorktreeService;
  const [creations, setCreations] = useState<readonly ManagedWorktreeCreation[]>(EMPTY);
  useEffect(() => {
    if (!managedWorktreeService) return;
    let disposed = false;
    // Subscribe first, then read: push updates that arrive before the read returns take precedence, and the read result is used only if no push has been received yet.
    let pushed = false;
    const subscription = managedWorktreeService.onDidChangeCreations((next) => {
      pushed = true;
      if (!disposed) setCreations(next);
    });
    void managedWorktreeService.listCreations().then(
      (initial) => {
        if (!disposed && !pushed) setCreations(initial);
      },
      (error: unknown) => logger.warn("[worktree] Failed to read the create record", { error }),
    );
    return () => {
      disposed = true;
      subscription.dispose();
    };
  }, [managedWorktreeService]);
  return managedWorktreeService ? creations : EMPTY;
}

/** Subscribes to the creation-finished event; the handler is memoized by the caller. */
export function useManagedWorktreeSettlements(
  handler: (settlement: ManagedWorktreeCreationSettlement) => void,
): void {
  const managedWorktreeService = useOptionalBaseWorkspaceServices()?.managedWorktreeService;
  useEffect(() => {
    if (!managedWorktreeService) return;
    const subscription = managedWorktreeService.onDidSettleCreation(handler);
    return () => subscription.dispose();
  }, [handler, managedWorktreeService]);
}
