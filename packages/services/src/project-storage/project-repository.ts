import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { basename, isAbsolute, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pauseAutomationsForArchivedTask } from "#src/session/automationRepo.js";
import {
  generateTraceId,
  isRemoteWorkspaceIdentity,
  resolveWorkspaceKey,
  SPARK_AGENT_PROVIDER,
} from "@spark/shared";
import type {
  AutoArchiveInput,
  ProjectDirectories,
  ProjectRepositoryContract,
  ProjectTask,
  ProjectTaskRef,
  ProjectTree,
  SaveProjectInput,
  VirtualProject,
} from "#src/project-storage/contract.js";
import { hostMismatch } from "#src/project-storage/host-mismatch.js";
import {
  ensureHost,
  OWNERSHIP_DECIDED,
  readInheritedWorktreePlacement,
} from "#src/project-storage/legacy-tasks.js";
import type { ProjectDataRepositoryContract } from "#src/project-storage/purge/contract.js";
import {
  assertRemoteProjectRoots,
  assertRemoteTaskDirectories,
} from "#src/project-storage/remote-policy.js";

const executionDirectoriesSchema = z.array(z.string().min(1)).max(256);

function transaction<T>(db: DatabaseSync, body: () => T, write = true): T {
  db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
  try {
    const result = body();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function readProjects(db: DatabaseSync, includeDeleted = true): VirtualProject[] {
  const roots = db
    .prepare(
      "SELECT project_id,root_path,position,is_primary FROM project_roots ORDER BY position,root_path",
    )
    .all();
  return db
    .prepare(
      `SELECT * FROM projects ${includeDeleted ? "" : "WHERE deleted=0"} ORDER BY position,project_id`,
    )
    .all()
    .map((row) => ({
      id: String(row.project_id),
      hostId: String(row.host_id),
      name: String(row.name),
      nameOverridden: row.name_overridden === 1,
      position: Number(row.position),
      pinned: row.pinned === 1,
      deleted: row.deleted === 1,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      roots: roots
        .filter((root) => root.project_id === row.project_id)
        .map((root) => ({
          rootPath: String(root.root_path),
          position: Number(root.position),
          isPrimary: root.is_primary === 1,
        })),
    }));
}

function requireProject(db: DatabaseSync, id: string): VirtualProject {
  const project = readProjects(db).find((entry) => entry.id === id);
  if (!project) throw new Error("project.not-found");
  return project;
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined
  );
}

/**
 * Placement of a worktree task: the workspace is the project, and the cwd sits inside a managed worktree (docs/git/worktree.md section 6.6.1).
 * Only the combination of local, project-owned, cwd inside the worktree root is allowed; any other combination means a caller assembly error and is rejected outright.
 */
function resolveWorktreePlacement(input: {
  task: { workspaceIdentity?: string };
  projectId: string | null;
  cwd?: string;
  worktreeRoot?: string;
}): { cwd: string; worktreeRoot: string } | null {
  if (input.cwd === undefined && input.worktreeRoot === undefined) return null;
  if (!input.cwd || !input.worktreeRoot) throw new Error("project.worktree-placement-incomplete");
  if (input.task.workspaceIdentity?.trim()) throw new Error("project.worktree-local-only");
  if (!input.projectId) throw new Error("project.worktree-requires-project");
  const relativeCwd = relative(input.worktreeRoot, input.cwd);
  if (relativeCwd.startsWith("..") || isAbsolute(relativeCwd))
    throw new Error("project.worktree-cwd-outside-root");
  return { cwd: input.cwd, worktreeRoot: input.worktreeRoot };
}

function readTask(db: DatabaseSync, task: ProjectTaskRef) {
  return db
    .prepare("SELECT * FROM tasks WHERE workspace_key=? AND task_id=?")
    .get(resolveWorkspaceKey(task), task.taskId);
}

function resolveDirectories(
  db: DatabaseSync,
  task: ProjectTaskRef,
  ownerHostId = "local",
): ProjectDirectories {
  const row = readTask(db, task);
  // Legacy remote shadow rows may still remain; a row agreeing with the project does not mean the current Host has the right to load its directory.
  if (row && row.host_id !== ownerHostId)
    throw hostMismatch("owner", task, {
      rowHostId: row.host_id,
      ownerHostId,
      projectId: row.project_id,
    });
  // root_path is the cwd; a worktree task's workspace is workspace_path (the project main directory). The two are returned separately,
  // navigation-type callers open the workspace, and only callers that need the cwd get the execution directory (section 6.6.1).
  const cwd = row ? String(row.root_path) : task.workspacePath;
  const workspacePath =
    row && typeof row.worktree_root === "string" ? String(row.workspace_path) : cwd;
  const project = row?.project_id ? requireProject(db, String(row.project_id)) : null;
  if (project && row?.host_id !== project.hostId)
    throw hostMismatch("project", task, {
      rowHostId: row?.host_id,
      ownerHostId,
      projectId: project.id,
      projectHostId: project.hostId,
    });
  assertRemoteTaskDirectories(
    ownerHostId,
    project,
    cwd,
    typeof row?.execution_directories === "string"
      ? executionDirectoriesSchema.parse(JSON.parse(row.execution_directories))
      : [],
  );
  return {
    workspacePath,
    ...(workspacePath !== cwd ? { cwd } : {}),
    ...(typeof row?.workspace_identity === "string"
      ? { workspaceIdentity: row.workspace_identity }
      : task.workspaceIdentity
        ? { workspaceIdentity: task.workspaceIdentity }
        : {}),
    projectId: project?.id ?? null,
    additionalDirectories:
      typeof row?.execution_directories === "string"
        ? executionDirectoriesSchema.parse(JSON.parse(row.execution_directories))
        : (project?.roots.map((root) => root.rootPath).filter((path) => path !== cwd) ?? []),
  };
}

function readTasks(db: DatabaseSync): ProjectTask[] {
  // Migrated legacy backend rows also carry CLI timestamps; keep the list's provider boundary so sessions the Controller cannot operate are not shown.
  return db
    .prepare(
      "SELECT * FROM tasks WHERE provider=? AND deleted=0 AND coalesce(cli_deleted,0)=0 AND cli_created_at IS NOT NULL ORDER BY cli_updated_at DESC,task_id",
    )
    .all(SPARK_AGENT_PROVIDER)
    .map((row) => {
      // Spark: one corrupt meta_json row must not take down the whole task list; treat it as empty meta.
      let meta: Record<string, any> = {};
      if (typeof row.meta_json === "string") {
        try {
          const parsedMeta: unknown = JSON.parse(row.meta_json);
          if (parsedMeta && typeof parsedMeta === "object") meta = parsedMeta as Record<string, any>;
        } catch {
          meta = {};
        }
      }
      return {
        ...meta,
        taskId: String(row.task_id),
        traceId: meta.traceId ?? generateTraceId(String(row.task_id)),
        // workspacePath is the workspace the task belongs to; a worktree task's cwd is given separately by cwd
        // (docs/git/worktree.md section 6.6.1). For ordinary tasks the two columns are identical and behavior is unchanged.
        workspacePath: String(row.workspace_path),
        ...(typeof row.worktree_root === "string" ? { worktreeRoot: row.worktree_root } : {}),
        ...(row.root_path && row.root_path !== row.workspace_path
          ? { cwd: String(row.root_path) }
          : {}),
        workspaceIdentity:
          row.workspace_identity === row.workspace_key
            ? String(row.workspace_identity)
            : isRemoteWorkspaceIdentity(String(row.workspace_key))
              ? String(row.workspace_key)
              : undefined,
        title: String(row.title_overridden === 1 ? row.title : (row.cli_title ?? "")),
        titleOverridden: row.title_overridden === 1 || row.cli_title_source === "custom",
        createdAt: Number(row.cli_created_at),
        updatedAt: Number(row.cli_updated_at),
        status:
          row.cli_last_outcome === "error"
            ? "error"
            : row.cli_last_outcome
              ? "completed"
              : undefined,
        mode: meta.mode ?? "default",
        pinned: row.pinned === 1,
        archived: row.archived === 1,
        unreadAt: row.unread_at == null ? undefined : Number(row.unread_at),
        projectId: row.project_id == null ? null : String(row.project_id),
        hostId: String(row.host_id),
      };
    });
}

export class ProjectRepository implements ProjectRepositoryContract, ProjectDataRepositoryContract {
  constructor(
    private readonly db: DatabaseSync,
    private readonly ownerHostId?: string,
  ) {}

  archiveInactive(input: AutoArchiveInput): ProjectTaskRef[] {
    return transaction(this.db, () => {
      const active = new Set(
        input.activeTasks.map((task) => JSON.stringify([resolveWorkspaceKey(task), task.taskId])),
      );
      // 2026-09-15 ruling: archive purely by CLI last activity time, no longer looking at last_outcome or unread;
      // only pinned and syncer-observed running sessions are exempt. The old criteria kept error / no-result old sessions in the list forever.
      const candidates = this.db
        .prepare(`SELECT workspace_key,workspace_path,workspace_identity,task_id FROM tasks
        WHERE archived=0 AND pinned=0 AND deleted=0 AND coalesce(cli_deleted,0)=0
        AND cli_updated_at < ? AND host_id=?`)
        .all(input.cutoff, this.ownerHostId ?? "local");
      const result: ProjectTaskRef[] = [];
      for (const row of candidates) {
        if (active.has(JSON.stringify([row.workspace_key, row.task_id]))) continue;
        this.db
          .prepare("UPDATE tasks SET archived=1 WHERE workspace_key=? AND task_id=?")
          .run(row.workspace_key!, row.task_id!);
        pauseAutomationsForArchivedTask(this.db, String(row.workspace_key), String(row.task_id));
        result.push({
          workspacePath: String(row.workspace_path),
          taskId: String(row.task_id),
          workspaceIdentity:
            row.workspace_identity === row.workspace_key
              ? String(row.workspace_identity)
              : isRemoteWorkspaceIdentity(String(row.workspace_key))
                ? String(row.workspace_key)
                : undefined,
        });
      }
      return result;
    });
  }

  readTree(options?: {
    includeDeleted?: boolean;
    includeDeletedTasks?: boolean;
    includeTasks?: boolean;
  }): ProjectTree {
    const read = () => ({
      projects: readProjects(this.db, options?.includeDeleted ?? false).filter(
        (project) => project.hostId === (this.ownerHostId ?? "local"),
      ),
      ...(options?.includeDeletedTasks
        ? {
            deletedTasks: this.db
              .prepare(`
        SELECT task_id AS taskId,workspace_path AS workspacePath,workspace_identity AS workspaceIdentity,host_id AS hostId
        FROM tasks WHERE host_id=? AND (deleted=1 OR coalesce(cli_deleted,0)=1)`)
              .all(this.ownerHostId ?? "local")
              .map((row) => ({
                taskId: String(row.taskId),
                workspacePath: String(row.workspacePath),
                hostId: String(row.hostId),
                ...(typeof row.workspaceIdentity === "string"
                  ? { workspaceIdentity: row.workspaceIdentity }
                  : {}),
              })),
          }
        : {}),
      tasks:
        options?.includeTasks === false
          ? []
          : readTasks(this.db).filter((task) => task.hostId === (this.ownerHostId ?? "local")),
    });
    return this.db.isTransaction ? read() : transaction(this.db, read, false);
  }

  saveProject(input: SaveProjectInput): VirtualProject {
    return transaction(this.db, () => {
      const old =
        input.id || input.restoreProjectId
          ? requireProject(this.db, input.id ?? input.restoreProjectId!)
          : undefined;
      if (input.id && old?.deleted) throw new Error("project.deleted");
      const hostId = this.ownerHostId ?? "local";
      if (old && old.hostId !== hostId) throw new Error("project.cross-host-move");
      if (input.hostId && input.hostId !== hostId) throw new Error("project.host-immutable");
      const roots = [...new Set(input.roots ?? old?.roots.map((root) => root.rootPath) ?? [])];
      assertRemoteProjectRoots(this.ownerHostId, roots, old);
      if (input.reuseExistingRoot) {
        if (hostId !== "local" || old || roots.length !== 1)
          throw new Error("project.invalid-directory-open");
        // System open-directory used to create only the workspace, leaving drafts without a project; lookup and creation must happen in the same
        // write transaction to avoid duplicate projects from concurrent multi-window right-click creation. Reuse never changes existing names, roots or ordering.
        const existing = this.db
          .prepare(`
          SELECT p.project_id FROM projects p JOIN project_roots r ON r.project_id=p.project_id
          WHERE p.host_id=? AND p.deleted=0 AND r.root_path=?
          ORDER BY r.is_primary DESC,p.position,p.project_id LIMIT 1
        `)
          .get(hostId, roots[0]!);
        if (existing) return requireProject(this.db, String(existing.project_id));
      }
      if (
        input.restoreProjectId &&
        (!old?.deleted ||
          roots.length !== old.roots.length ||
          roots.some((root) => !old.roots.some((entry) => entry.rootPath === root)))
      )
        throw new Error("project.restore-roots-mismatch");
      const primary =
        input.primaryRoot ??
        old?.roots.find((root) => root.isPrimary && roots.includes(root.rootPath))?.rootPath ??
        roots[0];
      if (primary !== undefined && !roots.includes(primary))
        throw new Error("project.invalid-primary-root");
      const id = old?.id ?? randomUUID();
      const overridden =
        input.name !== undefined ? input.name.trim().length > 0 : (old?.nameOverridden ?? false);
      const baseName =
        input.name?.trim() ||
        (overridden ? old?.name : undefined) ||
        (roots[0] ? basename(roots[0]) : input.defaultName?.trim() || old?.name || "New project");
      let name = baseName;
      for (
        let suffix = 2;
        this.db
          .prepare(
            "SELECT 1 FROM projects WHERE host_id=? AND name=? AND deleted=0 AND project_id<>?",
          )
          .get(hostId, name, id);
        suffix++
      )
        name = `${baseName} (${suffix})`;
      const now = Date.now();
      // Previously max(position)+1 placed new projects at the end; within the same-Host write transaction, take the minimum minus one, preserving existing order.
      this.db
        .prepare(`INSERT INTO projects(project_id,host_id,name,name_overridden,position,pinned,pinned_at,created_at,updated_at)
        VALUES(?,?,?,?,(SELECT coalesce(min(position),1)-1 FROM projects WHERE host_id=?),?,?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET name=excluded.name,name_overridden=excluded.name_overridden,
        pinned=excluded.pinned,pinned_at=excluded.pinned_at,deleted=0,deleted_at=NULL,updated_at=excluded.updated_at`)
        .run(
          id,
          hostId,
          name,
          overridden ? 1 : 0,
          hostId,
          (input.pinned ?? old?.pinned) ? 1 : 0,
          (input.pinned ?? old?.pinned) ? now : null,
          now,
          now,
        );
      this.db.prepare("DELETE FROM project_roots WHERE project_id=?").run(id);
      roots.forEach((root, position) =>
        this.db
          .prepare(
            "INSERT INTO project_roots(project_id,root_path,position,is_primary) VALUES(?,?,?,?)",
          )
          .run(id, root, position, root === primary ? 1 : 0),
      );
      return requireProject(this.db, id);
    });
  }

  initializeProjectRoot(id: string, path: string): VirtualProject {
    return transaction(this.db, () => {
      const project = requireProject(this.db, id);
      if (project.hostId !== (this.ownerHostId ?? "local"))
        throw new Error("project.cross-host-move");
      if (project.deleted) throw new Error("project.deleted");
      assertRemoteProjectRoots(this.ownerHostId, [path], project);
      if (!project.roots.length) {
        this.db
          .prepare(
            "INSERT INTO project_roots(project_id,root_path,position,is_primary) VALUES(?,?,0,1)",
          )
          .run(id, path);
        this.db.prepare("UPDATE projects SET updated_at=? WHERE project_id=?").run(Date.now(), id);
      }
      return requireProject(this.db, id);
    });
  }

  deleteProject(id: string): void {
    this.db
      .prepare(
        "UPDATE projects SET deleted=1,deleted_at=?,updated_at=? WHERE project_id=? AND deleted=0 AND host_id=?",
      )
      .run(Date.now(), Date.now(), id, this.ownerHostId ?? "local");
  }

  readProjectTaskRefs(id: string): Array<ProjectTaskRef & { cwd: string }> {
    return this.db
      .prepare("SELECT * FROM tasks WHERE project_id=? AND host_id=? ORDER BY task_id")
      .all(id, this.ownerHostId ?? "local")
      .map((row) => ({
        taskId: String(row.task_id),
        workspacePath: String(row.workspace_path),
        ...(row.workspace_identity == null
          ? {}
          : { workspaceIdentity: String(row.workspace_identity) }),
        cwd: String(row.root_path ?? row.workspace_path),
      }));
  }

  readTaskDirectories(): Array<{ projectId: string | null; cwd: string }> {
    return this.db
      .prepare(
        "SELECT DISTINCT project_id, coalesce(root_path, workspace_path) AS cwd FROM tasks WHERE host_id=? AND deleted=0",
      )
      .all(this.ownerHostId ?? "local")
      .map((row) => ({
        projectId: row.project_id == null ? null : String(row.project_id),
        cwd: String(row.cwd),
      }));
  }

  purgeTasks(tasks: readonly ProjectTaskRef[]): void {
    const host = this.ownerHostId ?? "local";
    // The group admission table exists only in new-version databases; in old or test databases without the table there are no rows to delete.
    const admissions = tableExists(this.db, "task_group_admissions");
    transaction(this.db, () => {
      for (const task of tasks) {
        const key = resolveWorkspaceKey(task);
        const row = readTask(this.db, task);
        if (row && row.host_id !== host) continue;
        this.db
          .prepare("DELETE FROM tasks WHERE workspace_key=? AND task_id=?")
          .run(key, task.taskId);
        this.db
          .prepare("DELETE FROM task_group_members WHERE workspace_key=? AND task_id=?")
          .run(key, task.taskId);
        if (admissions)
          this.db
            .prepare("DELETE FROM task_group_admissions WHERE workspace_key=? AND task_id=?")
            .run(key, task.taskId);
      }
    });
  }

  markTasksDeleted(tasks: readonly ProjectTaskRef[]): void {
    const host = this.ownerHostId ?? "local";
    transaction(this.db, () => {
      for (const task of tasks)
        this.db
          .prepare(
            "UPDATE tasks SET deleted=1,cli_deleted=1,handoff_pending=handoff_pending & ~1 WHERE workspace_key=? AND task_id=? AND host_id=?",
          )
          .run(resolveWorkspaceKey(task), task.taskId, host);
    });
  }

  purgeProjectIfUnreferenced(id: string): boolean {
    return transaction(this.db, () => {
      const project = readProjects(this.db).find((entry) => entry.id === id);
      if (!project?.deleted || project.hostId !== (this.ownerHostId ?? "local")) return false;
      // Keep the soft delete while retained running sessions, schedules and off-peak definitions still reference it: deleting would leave them pointing at a nonexistent project.
      const referenced = ["tasks", "automations", "off_peak_tasks"].some(
        (table) =>
          this.db.prepare(`SELECT 1 FROM ${table} WHERE project_id=? LIMIT 1`).get(id) !==
          undefined,
      );
      if (referenced) return false;
      this.db.prepare("DELETE FROM project_roots WHERE project_id=?").run(id);
      this.db.prepare("DELETE FROM projects WHERE project_id=?").run(id);
      return true;
    });
  }

  hasProjectWorkspace(workspace: { workspacePath: string; workspaceIdentity?: string }): boolean {
    const host = this.ownerHostId ?? "local";
    // The default task migration clears task ownership but keeps soft-deleted projects' roots; only an active root can independently prove ownership.
    // Tasks kept after the user deleted a project are still decided by the project_id below and must not be re-pooled into the shared pool.
    return Boolean(
      this.db
        .prepare(`SELECT 1 FROM project_roots r JOIN projects p ON p.project_id=r.project_id
      WHERE p.host_id=? AND p.deleted=0 AND r.root_path=?
      UNION ALL SELECT 1 FROM tasks WHERE host_id=? AND workspace_key=? AND project_id IS NOT NULL LIMIT 1`)
        .get(host, workspace.workspacePath, host, resolveWorkspaceKey(workspace)),
    );
  }

  moveTask(input: { task: ProjectTaskRef; projectId: string; addMissingRoot?: boolean }): void {
    transaction(this.db, () => {
      const project = requireProject(this.db, input.projectId);
      if (project.deleted) throw new Error("project.deleted");
      const task = readTask(this.db, input.task);
      if (!task) throw new Error("project.task-not-found");
      if (project.hostId !== (this.ownerHostId ?? "local") || task.host_id !== project.hostId)
        throw new Error("project.cross-host-move");
      // A worktree task's cwd sits under the managed root; a move would turn the worktree path into another project's root (section 7.1).
      if (typeof task.worktree_root === "string")
        throw new Error("project.worktree-task-immovable");
      assertRemoteTaskDirectories(this.ownerHostId, project, String(task.root_path));
      if (!project.roots.some((root) => root.rootPath === task.root_path)) {
        if (!input.addMissingRoot) throw new Error("project.root-confirmation-required");
        this.db
          .prepare(
            "INSERT INTO project_roots(project_id,root_path,position,is_primary) VALUES(?,?,?,?)",
          )
          .run(
            project.id,
            String(task.root_path),
            project.roots.length,
            project.roots.length === 0 ? 1 : 0,
          );
      }
      this.db
        .prepare(
          "UPDATE tasks SET project_id=?,handoff_pending=handoff_pending | ? WHERE workspace_key=? AND task_id=?",
        )
        .run(project.id, OWNERSHIP_DECIDED, resolveWorkspaceKey(input.task), input.task.taskId);
    });
  }

  reorderProjects(ids: string[]): void {
    transaction(this.db, () => {
      if (new Set(ids).size !== ids.length) throw new Error("project.duplicate-order");
      ids.forEach((id, position) => {
        if (requireProject(this.db, id).hostId !== (this.ownerHostId ?? "local"))
          throw new Error("project.cross-host-move");
        this.db.prepare("UPDATE projects SET position=? WHERE project_id=?").run(position, id);
      });
    });
  }

  resolveSessionDirectories(task: ProjectTaskRef): ProjectDirectories {
    return transaction(this.db, () => resolveDirectories(this.db, task, this.ownerHostId), false);
  }

  findCreationReceipts(
    input: Parameters<ProjectRepositoryContract["findCreationReceipts"]>[0],
  ): Array<{ sessionId: string; directories: ProjectDirectories }> {
    // Bug root cause: the original query carried workspace_key, so an App Control retry looked up by the project's current main directory; once that changed, the first receipt could not be found,
    // and it had to re-reserve under the new directory and send to the wrong owner. commandId is already unique within the caller's namespace, so query by command.
    return transaction(
      this.db,
      () =>
        this.db
          .prepare(
            `SELECT c.session_id, t.workspace_path, t.workspace_identity
            FROM session_creation_commands c
            LEFT JOIN tasks t ON t.workspace_key=c.workspace_key AND t.task_id=c.session_id
            WHERE c.client_id=? AND c.command_id=?`,
          )
          .all(input.creationCommand.clientId, input.creationCommand.commandId)
          .map((row) => {
            if (typeof row.workspace_path !== "string")
              throw new Error("project.creation-task-missing");
            const task = {
              workspacePath: row.workspace_path,
              ...(typeof row.workspace_identity === "string"
                ? { workspaceIdentity: row.workspace_identity }
                : {}),
              taskId: String(row.session_id),
            };
            return {
              sessionId: task.taskId,
              directories: resolveDirectories(this.db, task, this.ownerHostId),
            };
          }),
      false,
    );
  }

  private reserveForkedTask(input: {
    task: ProjectTaskRef;
    parentTaskId: string;
  }): ProjectDirectories {
    return transaction(this.db, () => {
      const parentRef = { ...input.task, taskId: input.parentTaskId };
      const parent = readTask(this.db, parentRef);
      if (
        !parent ||
        parent.deleted === 1 ||
        parent.cli_deleted === 1 ||
        input.task.taskId === input.parentTaskId
      )
        throw new Error("project.task-not-found");
      const directories = resolveDirectories(this.db, parentRef, this.ownerHostId);
      if (directories.workspacePath !== input.task.workspacePath)
        throw new Error("project.cwd-not-in-roots");
      // When the ACK arrives first, the parent-row inheritance rules of first-fact intake must also apply, otherwise the child task loses its worktree marker,
      // navigation mistakes cwd for workspace, and the delete-occupancy check misses this child task too.
      const inherited = readInheritedWorktreePlacement(this.db, {
        workspaceKey: resolveWorkspaceKey(input.task),
        hostId: String(parent.host_id),
        taskId: input.parentTaskId,
      });
      const existing = readTask(this.db, input.task);
      if (
        existing &&
        (existing.host_id !== parent.host_id ||
          existing.root_path !== parent.root_path ||
          (existing.forked_from_task_id && existing.forked_from_task_id !== input.parentTaskId))
      )
        throw hostMismatch("fork-parent", input.task, {
          rowHostId: existing.host_id,
          ownerHostId: this.ownerHostId,
          projectId: existing.project_id ?? directories.projectId,
          parentHostId: parent.host_id,
        });
      if (!existing) {
        // The fork body is submitted by the CLI first; the Host persists the parent task ownership before the ACK is UI-visible, avoiding an empty ownership on immediate open.
        this.db
          .prepare(`INSERT INTO tasks(workspace_key,workspace_path,workspace_identity,task_id,created_at,updated_at,
          host_id,root_path,project_id,handoff_pending,execution_directories,forked_from_task_id,worktree_root)
          VALUES(?,?,?,?,0,0,?,?,?,?,?,?,?)`)
          .run(
            resolveWorkspaceKey(input.task),
            input.task.workspacePath,
            input.task.workspaceIdentity ?? null,
            input.task.taskId,
            String(parent.host_id),
            inherited?.rootPath ?? String(parent.root_path),
            directories.projectId,
            OWNERSHIP_DECIDED,
            inherited?.executionDirectories ?? parent.execution_directories ?? null,
            input.parentTaskId,
            inherited?.worktreeRoot ?? null,
          );
      } else if (
        parent.host_id !== "local" &&
        existing.project_id == null &&
        (Number(existing.handoff_pending) & OWNERSHIP_DECIDED) === 0
      ) {
        // sessions-index may arrive before the ACK; only fill missing remote ownership on the same parent chain, replays must not override a user move.
        this.db
          .prepare(`UPDATE tasks SET project_id=?,handoff_pending=handoff_pending | ?
          WHERE workspace_key=? AND task_id=? AND project_id IS NULL AND (handoff_pending & ${OWNERSHIP_DECIDED})=0`)
          .run(
            directories.projectId,
            OWNERSHIP_DECIDED,
            resolveWorkspaceKey(input.task),
            input.task.taskId,
          );
      }
      return resolveDirectories(this.db, input.task, this.ownerHostId);
    });
  }

  reserveCreatedTask(
    input: Parameters<ProjectRepositoryContract["reserveCreatedTask"]>[0],
  ): ProjectDirectories & { taskId: string } {
    if ("parentTaskId" in input)
      return { ...this.reserveForkedTask(input), taskId: input.task.taskId };
    return transaction(this.db, () => {
      const key = resolveWorkspaceKey(input.task);
      const host = ensureHost(this.db, key, this.ownerHostId);
      if (host !== (this.ownerHostId ?? "local")) throw new Error("project.cross-host-move");
      const command = input.creationCommand;
      const receipt = command
        ? this.db
            .prepare(
              "SELECT session_id FROM session_creation_commands WHERE workspace_key=? AND client_id=? AND command_id=?",
            )
            .get(key, command.clientId, command.commandId)
        : undefined;
      let taskId = input.task.taskId;
      if (receipt) {
        if (taskId !== undefined && taskId !== receipt.session_id)
          throw new Error("project.creation-id-conflict");
        taskId = String(receipt.session_id);
        if (!readTask(this.db, { ...input.task, taskId }))
          throw new Error("project.creation-task-missing");
      } else if (taskId === undefined && command) {
        // Old commands from 3.16 may already be persisted; the hash is only for exact lookup of old rows, never for allocating a new session_ ID.
        const legacyId = `session_${createHash("sha256")
          .update(JSON.stringify([key, command.clientId, command.commandId]))
          .digest("hex")
          .slice(0, 32)}`;
        if (readTask(this.db, { ...input.task, taskId: legacyId })) taskId = legacyId;
      }
      const task = { ...input.task, taskId: taskId ?? `sess_${randomUUID()}` };
      const placement = resolveWorktreePlacement(input);
      // Bug cause: App Control fork used to write the child task row here by workspace; when the CLI fact later arrived the row already had ownership,
      // first-report inheritance was skipped, and a child task forked inside a worktree had its cwd recorded as the project main directory; the delete gate also let it through.
      // Both first-write points share the same inheritance function (section 3.6).
      const inherited =
        !placement && input.forkedFromTaskId
          ? readInheritedWorktreePlacement(this.db, {
              workspaceKey: key,
              hostId: host,
              taskId: input.forkedFromTaskId,
            })
          : null;
      if (!readTask(this.db, task)) {
        assertRemoteTaskDirectories(
          this.ownerHostId,
          input.projectId ? requireProject(this.db, input.projectId) : null,
          task.workspacePath,
          input.additionalDirectories,
        );
        if (input.projectId) {
          const project = requireProject(this.db, input.projectId);
          if (project.deleted && input.additionalDirectories === undefined)
            throw new Error("project.deleted");
          if (project.hostId !== host) throw new Error("project.cross-host-move");
          if (
            input.additionalDirectories === undefined &&
            !project.roots.some((root) => root.rootPath === task.workspacePath)
          )
            throw new Error("project.cwd-not-in-roots");
        }
        // Creation ownership must precede the CLI's first send; an empty fact is not a fake session, and the list only reads rows that already have CLI facts.
        this.db
          .prepare(`INSERT INTO tasks(workspace_key,workspace_path,workspace_identity,task_id,created_at,updated_at,host_id,root_path,project_id,handoff_pending,execution_directories,worktree_root)
          VALUES(?,?,?,?,0,0,?,?,?,?,?,?)`)
          .run(
            key,
            task.workspacePath,
            task.workspaceIdentity ?? null,
            task.taskId,
            host,
            placement?.cwd ?? inherited?.rootPath ?? task.workspacePath,
            input.projectId,
            OWNERSHIP_DECIDED,
            input.additionalDirectories === undefined
              ? (inherited?.executionDirectories ?? null)
              : JSON.stringify(executionDirectoriesSchema.parse(input.additionalDirectories)),
            placement?.worktreeRoot ?? inherited?.worktreeRoot ?? null,
          );
      }
      const directories = resolveDirectories(this.db, task, this.ownerHostId);
      // Old-client retries happen before CLI dedup; recording the first allocation in the same transaction avoids extra task reservations.
      if (command && !receipt) {
        this.db
          .prepare(
            "INSERT INTO session_creation_commands(workspace_key,client_id,command_id,session_id) VALUES(?,?,?,?)",
          )
          .run(key, command.clientId, command.commandId, task.taskId);
      }
      return { ...directories, taskId: task.taskId };
    });
  }

  readTaskCwd(task: ProjectTaskRef): string | null {
    const row = readTask(this.db, task);
    return row && row.host_id === (this.ownerHostId ?? "local") ? String(row.root_path) : null;
  }

  releaseReservedTask(
    input: Parameters<ProjectRepositoryContract["releaseReservedTask"]>[0],
  ): "released" | "absent" | "kept" {
    // Fix reason: it used to return only whether a row was deleted, so a missing row (never reserved or already revoked) and "row already has CLI facts" both returned
    // false, and callers misread the former as the session already existing. Three outcomes are now returned separately; only kept means a real task.
    return transaction(this.db, () => {
      const key = resolveWorkspaceKey(input.task);
      const row = readTask(this.db, input.task);
      if (row && (row.host_id !== (this.ownerHostId ?? "local") || row.cli_created_at != null))
        return "kept";
      if (row)
        this.db
          .prepare("DELETE FROM tasks WHERE workspace_key=? AND task_id=?")
          .run(key, input.task.taskId);
      // The creation receipt is revoked together with the reservation, so no receipt points at a nonexistent row and the same command later reports creation-task-missing.
      this.db
        .prepare("DELETE FROM session_creation_commands WHERE workspace_key=? AND session_id=?")
        .run(key, input.task.taskId);
      return row ? "released" : "absent";
    });
  }

  listTasksByWorktree(
    input: Parameters<ProjectRepositoryContract["listTasksByWorktree"]>[0],
  ): ReturnType<ProjectRepositoryContract["listTasksByWorktree"]> {
    // Exact match on worktree_root (partial index idx_tasks_host_worktree); includes reservation rows without CLI facts yet,
    // the delete check must count tasks still being created as "in use".
    return this.db
      .prepare(
        "SELECT task_id,workspace_path,workspace_identity,project_id,cli_title,title,archived FROM tasks WHERE host_id=? AND worktree_root=? AND deleted=0 AND coalesce(cli_deleted,0)=0 ORDER BY cli_updated_at DESC,task_id",
      )
      .all(this.ownerHostId ?? "local", input.worktreeRoot)
      .map((row) => ({
        taskId: String(row.task_id),
        workspacePath: String(row.workspace_path),
        ...(typeof row.workspace_identity === "string"
          ? { workspaceIdentity: row.workspace_identity }
          : {}),
        projectId: typeof row.project_id === "string" ? row.project_id : null,
        title: String(row.cli_title || row.title || ""),
        archived: Number(row.archived) === 1,
      }));
  }
}
