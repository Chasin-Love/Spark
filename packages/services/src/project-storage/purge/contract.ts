import type { ProjectTaskRef } from "#src/project-storage/contract.js";

/**
 * Host-side row operations when project data is permanently deleted (spec: docs/superpowers/specs/2026-10-24-project-management.md
 * "permanently delete data" section). Same instance and same Host scope as ProjectRepositoryContract; deletes only rows owned by this Host.
 */
export interface ProjectDataRepositoryContract {
  /** All tasks of a project (including archived and soft-deleted), reading only this Host's rows; cwd is the session-bound directory. */
  readProjectTaskRefs(id: string): Array<ProjectTaskRef & { cwd: string }>;
  /**
   * Project ownership and cwd of all undeleted tasks (`deleted=0`) on this Host (including uncategorized rows and rows without CLI facts yet), used to judge whether a directory is still in use.
   * Tasks of soft-deleted projects are included: removing a project only changes the project row; task rows stay `deleted=0`. `deleted=1` only means the session itself was deleted
   * (deleted by the user, or cleaned-up rows marked by markTasksDeleted); the session cannot be restored and no longer occupies the directory.
   */
  readTaskDirectories(): Array<{ projectId: string | null; cwd: string }>;
  /** After permanently deleting data, deletes this Host's rows for these tasks (tasks, group members, group admission); deletes only this Host's rows. */
  purgeTasks(tasks: readonly ProjectTaskRef[]): void;
  /**
   * Marks tasks that the CLI has permanently deleted but whose directories are not fully removed as CLI-deleted (`deleted=1, cli_deleted=1`, clearing the delete-handover bit):
   * the list no longer shows them, the rows remain, and on retry their cwd can still be recovered from these rows. Only changes this Host's rows.
   */
  markTasksDeleted(tasks: readonly ProjectTaskRef[]): void;
  /** Deletes the project row (roots cascade) once soft-deleted and no longer referenced by tasks, automations or off-peak tasks; returns whether it was deleted. */
  purgeProjectIfUnreferenced(id: string): boolean;
}
