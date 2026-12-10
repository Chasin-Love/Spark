// The deletion lease and session operation gate of managed worktrees (docs/git/worktree.md section 8.3).
// A lease is recorded by worktree root directory and is the only data source of 'being deleted'; the Agent service's session commands, cold subscriptions and terminal creation
// are all checked through here. Session busy state is not judged here, and is decided by the project CLI (session/releaseUnderDirectory).
import { isPathInside } from "@spark/shared/managed-worktree";

export const WORKTREE_REMOVING_ERROR = "worktree.removing";

export interface WorktreeRemovalGate {
  /**
   * Obtain a deletion lease; returns false when the same worktree is already being deleted. Completes synchronously, and the caller must not await before obtaining the lease,
   * and does the task, terminal and busy checks after obtaining it.
   */
  acquire(worktreeRoot: string): boolean;
  release(worktreeRoot: string): void;
  /** The path is inside a worktree being deleted. */
  isRemoving(path: string): boolean;
  /**
   * Wrap one session operation: first register it as in progress, then check whether the session cwd is inside a worktree being deleted (reject if so),
   * and finally execute. Registration comes before the check, so after the deleter obtains the lease, waiting for settle covers operations that passed the check before the lease.
   * Operations are registered by sessionId for diagnostics only; settle waits for all operations, because a same-directory fork produces a new session during the operation.
   */
  runSessionOperation<T>(
    sessionId: string,
    /** The session cwd; null means it cannot be determined (for example tasks-index does not yet have a row for the session), and it is always rejected during deletion. */
    resolveCwd: () => Promise<string | null>,
    operation: () => Promise<T>,
  ): Promise<T>;
  /**
   * Wait for all currently registered session operations to end (success or failure); no timeout is used.
   * Not filtered by session: sessions not yet mirrored in tasks-index (for example the child session just produced by a same-directory fork) must also be covered.
   */
  settle(): Promise<void>;
}

export function createWorktreeRemovalGate(): WorktreeRemovalGate {
  const leases = new Set<string>();
  const inflight = new Map<string, Set<Promise<void>>>();

  const isRemoving = (path: string) => [...leases].some((root) => isPathInside(root, path));

  return {
    acquire(worktreeRoot) {
      if (isRemoving(worktreeRoot)) return false;
      leases.add(worktreeRoot);
      return true;
    },
    release(worktreeRoot) {
      leases.delete(worktreeRoot);
    },
    isRemoving,
    async runSessionOperation(sessionId, resolveCwd, operation) {
      let finish!: () => void;
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const entries = inflight.get(sessionId) ?? new Set<Promise<void>>();
      entries.add(done);
      inflight.set(sessionId, entries);
      try {
        // With no lease there is no need to read the cwd; a lease obtained afterwards waits for this registration to end.
        if (leases.size > 0) {
          const cwd = await resolveCwd();
          // Reason for the fix: when the cwd was unknown it once fell back to the project directory and was let through; a child session just produced by a same-directory fork and not yet mirrored
          // could therefore reactivate a session in the worktree during deletion (section 8.3). An unknown cwd is always rejected during deletion.
          if (cwd === null || isRemoving(cwd)) throw new Error(WORKTREE_REMOVING_ERROR);
        }
        return await operation();
      } finally {
        entries.delete(done);
        if (entries.size === 0) inflight.delete(sessionId);
        finish();
      }
    },
    async settle() {
      await Promise.all([...inflight.values()].flatMap((entries) => [...entries]));
    },
  };
}
