// Deletion of managed worktrees (docs/git/worktree.md section 8.3): the deletion lease, check order and CLI session unloading are centralized here.
// Assembled by service.ts; shares with the creation flow the 'ask the CLI to unload resident sessions in a directory'.
import type { ManagedWorktreeError, ManagedWorktreeErrorCode } from "@spark/shared";
import { isPathInside } from "@spark/shared/managed-worktree";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type { ManagedWorktreeServicePorts } from "#src/managed-worktree-tasks/ports.js";
import type { IManagedWorktreeService, ManagedWorktreeWorkspace } from "./contract.js";

const log = createServiceLogger("managed-worktree");

export function errorOf(code: ManagedWorktreeErrorCode, detail?: string): ManagedWorktreeError {
  return { code, ...(detail ? { detail } : {}) };
}

interface WorktreeRemovalDeps {
  ports: ManagedWorktreeServicePorts;
  requireProject(
    projectId: string,
  ): Promise<{ id: string; roots: ReadonlyArray<{ rootPath: string }> }>;
  /** Whether this worktree has an in-progress creation record. */
  isCreatingAt(worktreeRoot: string): boolean;
}

export function createWorktreeRemoval(deps: WorktreeRemovalDeps) {
  /**
   * Ask the project CLI to unload all resident sessions whose cwd is inside directory (session/releaseUnderDirectory).
   * The project CLI is keyed by the task's owning workspace; when the task row is not yet mirrored, the project roots cover the same process.
   * Stop and return when any workspace reports busy; throw when a request fails.
   */
  async function releaseCliSessionsUnder(
    projectId: string,
    workspacesInUse: readonly ManagedWorktreeWorkspace[],
    directory: string,
  ): Promise<{ released: string[]; busy: string[] }> {
    const project = await deps.requireProject(projectId);
    const workspaces = new Map<string, ManagedWorktreeWorkspace>();
    for (const workspace of workspacesInUse)
      workspaces.set(workspace.workspacePath, {
        workspacePath: workspace.workspacePath,
        ...(workspace.workspaceIdentity ? { workspaceIdentity: workspace.workspaceIdentity } : {}),
      });
    for (const root of project.roots)
      if (!workspaces.has(root.rootPath))
        workspaces.set(root.rootPath, { workspacePath: root.rootPath });
    const released: string[] = [];
    for (const workspace of workspaces.values()) {
      const result = await deps.ports.runtime.releaseSessionsUnder({ ...workspace, directory });
      if (result.busy.length > 0) return { released, busy: result.busy };
      released.push(...result.released);
    }
    return { released, busy: [] };
  }

  async function removeWorktree(
    params: Parameters<IManagedWorktreeService["removeWorktree"]>[0],
  ): ReturnType<IManagedWorktreeService["removeWorktree"]> {
    const project = await deps.requireProject(params.projectId);
    const managed = await deps.ports.git.resolveManagedWorktree(params.path);
    // Only managed worktrees whose source repository belongs to this project's root may be deleted; a project entry must not be used to delete a directory of another repository.
    if (!managed || !project.roots.some((root) => isPathInside(managed.sourceRoot, root.rootPath)))
      return { ok: false, error: errorOf("not-managed") };
    if (deps.isCreatingAt(managed.worktreeRoot))
      return { ok: false, error: errorOf("worktree-in-use", "creating") };
    // First obtain the lease synchronously (no await between it and the creation check above), then do all the checks (section 8.3):
    // It used to read the run state first and then block session commands, and the await in between let a new command in, so the deletion ran concurrently with a new turn.
    if (!deps.ports.removalGate.acquire(managed.worktreeRoot))
      return { ok: false, error: errorOf("worktree-in-use", "removing") };
    try {
      // All session operations that passed the gate before the lease end here: input accepted by the CLI makes the busy check below judge busy,
      // and child sessions produced by a same-directory fork have also entered the CLI's resident table. The task list is read after this (section 8.3).
      await deps.ports.removalGate.settle();
      const tasks = (await deps.ports.repository()).listTasksByWorktree({
        worktreeRoot: managed.worktreeRoot,
      });
      if (params.force && tasks.length > 0)
        return { ok: false, error: errorOf("worktree-in-use", "tasks") };
      if (await deps.ports.runtime.hasTerminalsUnder(managed.worktreeRoot))
        return { ok: false, error: errorOf("worktree-in-use", "terminal") };
      // The check for changes comes before unloading sessions: a rejected deletion must not leave the side effect that 'the session has been unloaded' (section 8.3 step 6).
      // git worktree remove without --force is still the final protection.
      if (!params.force) {
        const dirty = await deps.ports.git.isDirty(managed.worktreeRoot);
        if (dirty === null) return { ok: false, error: errorOf("git-failed") };
        if (dirty) return { ok: false, error: errorOf("worktree-dirty") };
      }
      // Which sessions to unload and whether they are busy are both judged by the CLI from its own resident table (section 8.3). Cause of the bug: they used to be closed one by one by the tasks-index mirror,
      // and when the mirror lagged, the child session just produced by a same-directory fork was not visible, and the directory was deleted while it was resident.
      let cli: { released: string[]; busy: string[] };
      try {
        cli = await releaseCliSessionsUnder(project.id, tasks, managed.worktreeRoot);
      } catch (error) {
        log.warn(undefined, "Failed to unload the sessions before deleting the worktree, keeping the worktree", {
          worktreeRoot: managed.worktreeRoot,
          error: String(error),
        });
        return { ok: false, error: errorOf("session-close-failed", String(error)) };
      }
      if (cli.busy.length > 0) return { ok: false, error: errorOf("worktree-in-use", "running") };
      // Reason for the fix: force deletion used to look only at the tasks-index mirror; a just-forked child session not yet mirrored is not in the mirror,
      // and would be treated as 'used by no task' and force-deleted together with its changes. The CLI resident table is the authoritative fact on 'who is using it' (section 8.3).
      if (params.force && cli.released.length > 0)
        return { ok: false, error: errorOf("worktree-in-use", "tasks") };
      const result = await deps.ports.git.remove({
        path: managed.worktreeRoot,
        ...(params.force ? { force: true } : {}),
      });
      if (result.ok) await deps.ports.afterChange?.();
      return result;
    } finally {
      deps.ports.removalGate.release(managed.worktreeRoot);
    }
  }

  return { releaseCliSessionsUnder, removeWorktree };
}
