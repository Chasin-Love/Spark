export interface ProjectRoot {
  rootPath: string;
  position: number;
  isPrimary: boolean;
}
export interface VirtualProject {
  /** Read-only projection probed asynchronously by the owning Host; never written into the project database or the remote entry cache; old Servers may omit it. */
  primaryRootStatus?: "available" | "missing" | "unavailable";
  /** The old Server's read-only single-root projection, not a locally persisted project. */
  legacySingleRoot?: true;
  /** Directory-match value derived from the old single root by the owning Host's rules; never persisted, never changes the original root, project ID or task cwd. */
  directoryMatchPath?: string;
  id: string;
  hostId: string;
  name: string;
  nameOverridden: boolean;
  roots: ProjectRoot[];
  position: number;
  pinned: boolean;
  deleted: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface ProjectTaskRef {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string;
}
export type ProjectTask = import("@spark/shared").SparkTaskMeta & {
  projectId: string | null;
  hostId: string;
  pinned: boolean;
  archived: boolean;
};
export interface ProjectTree {
  legacySingleRoot?: true;
  projects: VirtualProject[];
  tasks: ProjectTask[];
  /** Deletion facts are returned only on explicit request; offline absence cannot stand in for these references. */
  deletedTasks?: Array<ProjectTaskRef & { hostId: string }>;
}

export const LEGACY_SINGLE_ROOT_PROJECT_PREFIX = "legacy-single-root:";
export interface SaveProjectInput {
  /** Explicit local single-directory open: reuses an undeleted project or creates one in the same transaction, without modifying matched projects. */
  reuseExistingRoot?: boolean;
  id?: string;
  hostId?: string;
  name?: string;
  defaultName?: string;
  roots?: string[];
  primaryRoot?: string;
  pinned?: boolean;
  restoreProjectId?: string;
}
export interface ProjectDirectories {
  /** The workspace the task belongs to; for a worktree task this is the project main directory, not the cwd. */
  workspacePath: string;
  /** Task cwd; present only when it differs from workspacePath (managed worktree tasks, docs/git/worktree.md section 6.6.1). */
  cwd?: string;
  /** The attachment identity after registration by the remote assembly layer; execution still uses workspacePath. */
  workspaceIdentity?: string;
  additionalDirectories: string[];
  projectId: string | null;
}
export interface AutoArchiveInput {
  cutoff: number;
  activeTasks: readonly ProjectTaskRef[];
}

/** Project organization-state repository contract; migration and assembly contracts stay in contract.ts and the public import path is unchanged. */
export interface ProjectRepositoryContract {
  /** Read at the CLI's first allocation for directory association; historical tasks of soft-deleted projects and removed roots still keep their project ownership. */
  hasProjectWorkspace(workspace: { workspacePath: string; workspaceIdentity?: string }): boolean;

  /** Single transaction filters by CLI last activity time, except pinned and activeTasks; archiving also pauses bound scheduled tasks and covers uncategorized cwds. */
  archiveInactive(input: AutoArchiveInput): ProjectTaskRef[];
  /** May return directories only, and participates in the caller's existing SQLite read snapshot. */
  readTree(options?: {
    includeDeleted?: boolean;
    includeDeletedTasks?: boolean;
    includeTasks?: boolean;
  }): ProjectTree;
  saveProject(input: SaveProjectInput): VirtualProject;
  deleteProject(id: string): void;
  /** Inside the write transaction, initializes the root only for an empty project; concurrent edits to already-added directories win. */
  initializeProjectRoot(id: string, path: string): VirtualProject;
  moveTask(input: { task: ProjectTaskRef; projectId: string; addMissingRoot?: boolean }): void;
  reorderProjects(ids: string[]): void;
  resolveSessionDirectories(task: ProjectTaskRef): ProjectDirectories;
  /**
   * Read-only lookup of a receipt by creation command, without workspace: on retry the project main directory may have changed, and the receipt plus its task rows are the retry's only source of truth.
   * Returns the directory of each receipt's task (cwd, immutable after creation); returns an empty array when there is no receipt; errors when the receipt's task no longer exists.
   */
  findCreationReceipts(input: {
    creationCommand: { clientId: string; commandId: string };
  }): Array<{ sessionId: string; directories: ProjectDirectories }>;
  /** Ordinary creation is reserved before the CLI's first send; fork inherits by parentTaskId before the ACK returns. Rows without facts do not enter lists, and retries do not override organization actions. */
  reserveCreatedTask(
    input:
      | {
          task: Omit<ProjectTaskRef, "taskId"> & { taskId?: string };
          projectId: string | null;
          /** Creates the identity receipt; does not take on CLI command execution or ACK arbitration. */
          creationCommand?: { clientId: string; commandId: string };
          /** The execution directory fixed by the Host; persisted at first reservation and never changed by retries. undefined means an ordinary new task. */
          additionalDirectories?: string[];
          /**
           * The cwd and the worktree root of a worktree task (docs/git/worktree.md section 6.6.1) must appear together;
           * task.workspacePath remains the project workspace. Written only at first reservation, unchanged afterwards.
           */
          cwd?: string;
          worktreeRoot?: string;
          /**
           * Parent task ID of a same-directory fork (App Control fork reservation). When the parent task is in a managed worktree, the child row inherits
           * the parent's cwd, worktree root and additional directories in the same transaction (docs/git/worktree.md section 3.6).
           */
          forkedFromTaskId?: string;
        }
      | { task: ProjectTaskRef; parentTaskId: string },
  ): ProjectDirectories & { taskId: string };
  /** The cwd recorded on the task row (`root_path`); returns null when the row is missing, never falling back to the workspace path. */
  readTaskCwd(task: ProjectTaskRef): string | null;
  /**
   * Revokes a creation reservation that has no CLI fact yet, together with its creation receipt (after a worktree creation failure, "give up" or "don't use worktree",
   * docs/git/worktree.md section 3.5). released = revoked; absent = no such row; kept = the row already has CLI facts
   * (the session exists) and is not deleted.
   */
  releaseReservedTask(input: { task: ProjectTaskRef }): "released" | "absent" | "kept";
  /**
   * Read-only: undeleted tasks on this Host running in the given managed worktree (exact match on worktree_root),
   * used by the management popup's "tasks using it" and the pre-delete occupancy check (docs/git/worktree.md section 6.6.1).
   */
  listTasksByWorktree(input: {
    worktreeRoot: string;
  }): Array<ProjectTaskRef & { projectId: string | null; title: string; archived: boolean }>;
}
