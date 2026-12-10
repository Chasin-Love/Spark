import type {
  CreateManagedWorktreeRequest,
  CreateManagedWorktreeResult,
  ListManagedWorktreesRequest,
  ListManagedWorktreesResult,
  ManagedWorktreeStartRefs,
  PruneWorktreesRequest,
  RemoveManagedWorktreeRequest,
  RemoveManagedWorktreeResult,
} from "@spark/shared";

export interface GitWorktreeCreateOptions {
  /** git output and progress lines, called back in arrival order (written into the creation record, section 6.2). */
  onOutput?: (text: string) => void;
  /** Called back with the worktree root directory right after the bucket is reserved, for the creation record and cleanup after an interruption. */
  onPathAllocated?: (worktreeRoot: string) => void;
}

/**
 * The Git port of a managed worktree. The only source of truth is `git worktree list` + the managed directory layout;
 * the implementation caches no copy. The task occupancy (running, terminal) check is not here, and is the Host orchestration's job.
 */
export interface GitWorktreeRepo {
  list(request: ListManagedWorktreesRequest): Promise<ListManagedWorktreesResult>;
  create(
    request: CreateManagedWorktreeRequest,
    options?: GitWorktreeCreateOptions,
  ): Promise<CreateManagedWorktreeResult>;
  remove(request: RemoveManagedWorktreeRequest): Promise<RemoveManagedWorktreeResult>;
  prune(request: PruneWorktreesRequest): Promise<void>;
  /** Start point candidates: the current HEAD, local branches, remote branches (no fetch). Returns null for a non-repository. */
  listStartRefs(request: { sourcePath: string }): Promise<ManagedWorktreeStartRefs | null>;
  /**
   * Whether the worktree has changes or untracked files (the same judgment as the remove precheck); returns null on a read failure.
   * The orchestration layer calls it before unloading the session, and a rejected delete has no side effects (docs/git/worktree.md section 8.3).
   */
  isDirty(worktreeRoot: string): Promise<boolean | null>;
  /** Whether the path is inside some managed worktree; returns the worktree root and the source repository, otherwise null. */
  resolveManagedWorktree(
    path: string,
  ): Promise<{ worktreeRoot: string; sourceRoot: string } | null>;
}
