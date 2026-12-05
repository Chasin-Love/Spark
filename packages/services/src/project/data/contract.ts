// Port and result types for permanent project-data deletion; the two data commands of IProjectService use these types.

/**
 * One session of permanent data deletion: sessionId is the task ID; workspacePath is the session's owning workspace,
 * which decides which Agent process executes it (docs/git/worktree.md §2.1). A worktree task's cwd differs from it.
 */
export interface ProjectDataSession {
  sessionId: string;
  workspacePath: string;
}

/**
 * Side-effect port of project-data deletion (node.ts assembly: CLI session data + git checkpoint directory).
 * Size counts only files actually deleted from disk; database row deletions are not counted (the DB file does not shrink).
 */
export interface ProjectDataPort {
  measure(input: { sessions: ProjectDataSession[]; directories: string[] }): Promise<{
    sessions: Array<{ sessionId: string; bytes: number }>;
    directories: Array<{ path: string; memoryBytes: number; checkpointBytes: number }>;
  }>;
  /** Sessions still running, or whose attachments are still referenced by other sessions, are kept in kept; sessions whose file deletion fails keep their rows and count into failed. */
  purgeSessions(sessions: ProjectDataSession[]): Promise<{
    deleted: Array<{ sessionId: string; bytes: number }>;
    kept: Array<{ sessionId: string; reason: "running" | "referenced" }>;
    failed: string[];
  }>;
  /** Delete the memory and file checkpoints of these directories. */
  purgeDirectories(directories: string[]): Promise<{ bytes: number; failed: string[] }>;
}

export interface ProjectDataMeasure {
  id: string;
  sessions: number;
  sessionBytes: number;
  checkpointBytes: number;
  memoryBytes: number;
}

export interface ProjectDataDeleteResult {
  freedBytes: number;
  deletedSessions: number;
  /** Number of sessions kept because still running; when >0 the project stays soft-deleted, restorable and retryable. */
  runningSessions: number;
  /** Number of sessions kept because attachments are still referenced by other sessions (e.g. a fork in another project); the project likewise stays soft-deleted. */
  referencedSessions: number;
  /** Number of sessions and directories that failed to delete; when >0 the project likewise stays soft-deleted. */
  failed: number;
}
