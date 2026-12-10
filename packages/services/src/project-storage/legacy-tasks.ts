import type { DatabaseSync } from "node:sqlite";
import {
  resolveWorkspaceKey,
  parseRemoteWorkspaceIdentity,
  remoteHostIdFromWorkspaceIdentity,
} from "@spark/shared";
import { tableExists } from "#src/project-storage/schema.js";

export const HANDOFF_DELETE = 1;
export const HANDOFF_TITLE = 2;
export const HANDOFF_ORPHAN = 4;
export const OWNERSHIP_DECIDED = 8;

export function hostForWorkspace(workspaceKey: string): { hostId: string; kind: string } {
  const parsed = parseRemoteWorkspaceIdentity(workspaceKey);
  return {
    hostId: remoteHostIdFromWorkspaceIdentity(workspaceKey) ?? "local",
    kind: parsed?.kind ?? "local",
  };
}

export function ensureHost(db: DatabaseSync, workspaceKey: string, ownerHostId?: string): string {
  const { hostId, kind } = ownerHostId
    ? { hostId: ownerHostId, kind: ownerHostId === "local" ? "local" : "server" }
    : hostForWorkspace(workspaceKey);
  db.prepare(
    "INSERT OR IGNORE INTO hosts(host_id,kind,position) VALUES(?,?,(SELECT count(*) FROM hosts))",
  ).run(hostId, kind);
  return hostId;
}

export function uniqueRootProject(
  db: DatabaseSync,
  hostId: string,
  rootPath: string,
): string | null {
  const projects = db
    .prepare(`SELECT p.project_id FROM projects p JOIN project_roots r USING(project_id)
    WHERE p.host_id=? AND p.deleted=0 AND r.root_path=? LIMIT 2`)
    .all(hostId, rootPath) as { project_id: string }[];
  return projects.length === 1 ? projects[0]!.project_id : null;
}

/** The persisted parent fact of the same workspace takes precedence over directory matching; when the parent reference is missing, do not fall back to directory guessing. */
function discoveredProject(
  db: DatabaseSync,
  row: {
    workspace_key: string;
    task_id: string;
    root_path: string;
    host_id: string;
    forked_from_task_id?: string | null;
  },
): string | null {
  if (row.forked_from_task_id) {
    const parent = db
      .prepare(`SELECT t.project_id FROM tasks t JOIN projects p USING(project_id)
      WHERE t.workspace_key=? AND t.task_id=? AND t.host_id=? AND t.root_path=?
      AND p.host_id=t.host_id AND t.deleted=0 AND coalesce(t.cli_deleted,0)=0
      AND (t.host_id='local' OR ((SELECT count(*) FROM project_roots WHERE project_id=p.project_id)=1
        AND EXISTS(SELECT 1 FROM project_roots WHERE project_id=p.project_id AND root_path=t.root_path)))`)
      .get(row.workspace_key, row.forked_from_task_id, row.host_id, row.root_path);
    return parent?.project_id ? String(parent.project_id) : null;
  }
  const project = uniqueRootProject(db, row.host_id, row.root_path);
  // A historical remote multi-root project does not satisfy the current open gate; NULL must not be repaired into another invalid ownership.
  if (
    project &&
    row.host_id !== "local" &&
    db.prepare("SELECT count(*) AS count FROM project_roots WHERE project_id=?").get(project)
      ?.count !== 1
  )
    return null;
  return project;
}

export const REMOTE_TASK_OWNERSHIP_MIGRATION =
  "remote NULL ownership v1: exact parent first, otherwise unique active root; preserve local and assigned rows";

/** Data migration only: NULLs with the remote project gate enabled belong to an unfinished handover, not legitimate local uncategorized state. */
export function repairRemoteTaskOwnership(db: DatabaseSync): void {
  if (!tableExists(db, "tasks")) return;
  // The input order of nested forks is nondeterministic; only NULLs are filled each pass, and the loop stops when zero rows were written, without relying on timing or retry timeouts.
  let changed: number;
  do {
    changed = 0;
    const rows = db
      .prepare(`SELECT workspace_key,task_id,root_path,host_id,forked_from_task_id
      FROM tasks WHERE host_id<>'local' AND project_id IS NULL AND deleted=0 AND coalesce(cli_deleted,0)=0`)
      .all() as Array<{
      workspace_key: string;
      task_id: string;
      root_path: string;
      host_id: string;
      forked_from_task_id: string | null;
    }>;
    for (const row of rows) {
      const project = discoveredProject(db, row);
      if (project)
        changed += Number(
          db
            .prepare(`UPDATE tasks SET project_id=?,handoff_pending=handoff_pending | ?
        WHERE workspace_key=? AND task_id=? AND project_id IS NULL`)
            .run(project, OWNERSHIP_DECIDED, row.workspace_key, row.task_id).changes,
        );
    }
  } while (changed > 0);
}

export function initializeLegacyTaskIdentity(
  db: DatabaseSync,
  assignProject: boolean,
  ownerHostId?: string,
): void {
  if (!tableExists(db, "tasks")) return;
  const rows = db
    .prepare(
      "SELECT workspace_key,workspace_path,task_id,project_id FROM tasks WHERE host_id IS NULL",
    )
    .all() as {
    workspace_key: string;
    workspace_path: string;
    task_id: string;
    project_id: string | null;
  }[];
  const update = db.prepare(`UPDATE tasks SET host_id=?,root_path=workspace_path,project_id=?,
    cli_title=title,cli_title_source=CASE WHEN title_overridden=1 THEN 'custom' ELSE 'default' END,
    cli_created_at=created_at,cli_updated_at=updated_at,
    cli_last_outcome=CASE WHEN task_status='error' THEN 'error' WHEN task_status='interrupted' THEN 'interrupted' WHEN task_status='completed' THEN 'completed' ELSE NULL END,
    cli_deleted=0,handoff_pending=handoff_pending | ? | CASE WHEN deleted=1 THEN 1 ELSE 0 END | CASE WHEN title_overridden=1 THEN 2 ELSE 0 END
    WHERE workspace_key=? AND task_id=? AND host_id IS NULL`);
  for (const row of rows) {
    const hostId = ensureHost(db, row.workspace_key, ownerHostId);
    const projectId =
      row.project_id ?? (assignProject ? uniqueRootProject(db, hostId, row.workspace_path) : null);
    update.run(
      hostId,
      projectId,
      assignProject ? OWNERSHIP_DECIDED : 0,
      row.workspace_key,
      row.task_id,
    );
  }
}

function initializeLegacyDefinitions(db: DatabaseSync, ownerHostId?: string): void {
  for (const table of ["automations", "off_peak_tasks"]) {
    if (!tableExists(db, table)) continue;
    const rows = db
      .prepare(
        `SELECT DISTINCT workspace_key,workspace_path,project_id FROM ${table} WHERE host_id IS NULL`,
      )
      .all() as {
      workspace_key: string;
      workspace_path: string;
      project_id: string | null;
    }[];
    const update =
      db.prepare(`UPDATE ${table} SET host_id=?,project_id=?,additional_directories=coalesce(additional_directories,'[]')
      WHERE workspace_key=? AND workspace_path=? AND host_id IS NULL`);
    for (const row of rows) {
      const hostId = ensureHost(db, row.workspace_key, ownerHostId);
      // Reason: definitions added in the old version do not re-run the v3 migration; host_id marks a one-time handover and legitimate NULL ownership must not be recomputed.
      // The old version only had cwd; additional directories stay [], and existing auto-execution scope is not widened by current project roots.
      update.run(
        hostId,
        row.project_id ?? uniqueRootProject(db, hostId, row.workspace_path),
        row.workspace_key,
        row.workspace_path,
      );
    }
  }
}

export function reconcileLegacy(db: DatabaseSync, ownerHostId?: string): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    // Bug cause: on the same machine the local desktop and the Source Server share tasks-index; 0005 runs only once per database,
    // writing only the first opener's host row, so a later-opening owner creating a project triggers a projects.host_id foreign-key failure.
    // On every startup, idempotently fill in the current owner's host row; task host_id and project ownership are unchanged.
    ensureHost(db, "local", ownerHostId);
    initializeLegacyTaskIdentity(db, true, ownerHostId);
    initializeLegacyDefinitions(db, ownerHostId);
    if (tableExists(db, "tasks")) {
      db.exec(`UPDATE tasks SET handoff_pending=handoff_pending | ${HANDOFF_DELETE} WHERE deleted=1 AND coalesce(cli_deleted,0)=0;
        UPDATE tasks SET handoff_pending=handoff_pending | ${HANDOFF_TITLE}
        WHERE title_overridden=1 AND (coalesce(cli_title_source,'')<>'custom' OR coalesce(cli_title,'')<>title);`);
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

/** The location a same-directory fork child task row must inherit when the parent task runs in a managed worktree (docs/git/worktree.md section 3.6). */
export interface InheritedWorktreePlacement {
  rootPath: string;
  worktreeRoot: string;
  executionDirectories: string | null;
}

/**
 * A same-directory fork child task's cwd comes solely from the parent row. A child task row has two first-write points (CLI first report, App Control
 * fork reservation), and both call here inside their own write transactions; when the parent task is not in a worktree, return null and the normal rules apply.
 * Additional directories are inherited too, so that derivation by project roots never hands the source repository to a worktree task (I3).
 */
export function readInheritedWorktreePlacement(
  db: DatabaseSync,
  parent: { workspaceKey: string; hostId: string; taskId: string },
): InheritedWorktreePlacement | null {
  const row = db
    .prepare(
      "SELECT root_path,worktree_root,execution_directories FROM tasks WHERE workspace_key=? AND task_id=? AND host_id=?",
    )
    .get(parent.workspaceKey, parent.taskId, parent.hostId) as
    | {
        root_path: string | null;
        worktree_root: string | null;
        execution_directories: string | null;
      }
    | undefined;
  if (!row || row.worktree_root === null || row.root_path === null) return null;
  return {
    rootPath: row.root_path,
    worktreeRoot: row.worktree_root,
    executionDirectories: row.execution_directories,
  };
}

/** The new version inserts identity and first ownership; it does not borrow old columns to fabricate CLI facts. The caller shares the write transaction with the INSERT. */
export function admitTaskIdentity(
  db: DatabaseSync,
  task: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskId: string;
    forkedFromTaskId?: string;
  },
  ownerHostId?: string,
): void {
  const key = resolveWorkspaceKey(task);
  const hostId = ensureHost(db, key, ownerHostId);
  // Accepted ownership (including NULL) changes only through user organization actions; a repeated fact must not re-inherit the parent project.
  const existing = db
    .prepare(
      "SELECT host_id,project_id,handoff_pending,forked_from_task_id FROM tasks WHERE workspace_key=? AND task_id=?",
    )
    .get(key, task.taskId) as
    | {
        host_id: string | null;
        project_id: string | null;
        handoff_pending: number;
        forked_from_task_id: string | null;
      }
    | undefined;
  if (!existing) return;
  if (existing.host_id != null) {
    // An already-decided NULL is a user organization state; only fill historical handovers for the same remote owner whose decision is still pending.
    if (
      existing.host_id !== hostId ||
      hostId === "local" ||
      existing.project_id != null ||
      (existing.handoff_pending & OWNERSHIP_DECIDED) !== 0
    )
      return;
    const projectId = discoveredProject(db, {
      workspace_key: key,
      task_id: task.taskId,
      root_path: task.workspacePath,
      host_id: hostId,
      forked_from_task_id: existing.forked_from_task_id,
    });
    if (projectId)
      db.prepare(`UPDATE tasks SET project_id=?,handoff_pending=handoff_pending | ?
      WHERE workspace_key=? AND task_id=? AND host_id=? AND project_id IS NULL AND (handoff_pending & ?)=0`).run(
        projectId,
        OWNERSHIP_DECIDED,
        key,
        task.taskId,
        hostId,
        OWNERSHIP_DECIDED,
      );
    return;
  }

  let projectId: string | null;
  // A same-directory fork child session shares cwd with the parent session; when the parent task is in a managed worktree, cwd does not equal workspace_path.
  let worktreePlacement: InheritedWorktreePlacement | null = null;
  if (task.forkedFromTaskId) {
    // Bug cause: projects sharing a cwd are not unique, so inferring by root loses fork ownership; the parent row is the only source of truth.
    // Shares the transaction with the child row INSERT and is scoped to the same Host/workspace; when the parent ownership is unavailable, roll back rather than fixing NULL in place.
    const parent = db
      .prepare(`SELECT t.project_id,p.project_id AS resolved_project_id
      FROM tasks t LEFT JOIN projects p ON p.project_id=t.project_id AND p.host_id=t.host_id
      WHERE t.workspace_key=? AND t.task_id=? AND t.host_id=? AND (t.handoff_pending & ?)<>0`)
      .get(key, task.forkedFromTaskId, hostId, OWNERSHIP_DECIDED) as
      | { project_id: string | null; resolved_project_id: string | null }
      | undefined;
    if (!parent || (parent.project_id !== null && parent.resolved_project_id === null))
      throw new Error(`Fork parent ownership is unavailable: ${task.forkedFromTaskId}`);
    projectId = parent.project_id;
    // Bug cause: child rows used to always write root_path=workspace_path, so for a worktree task forked inside the current worktree
    // the child task's cwd was recorded as the project main directory, and the Git panel, terminal and file tree all acted on the main directory; deleting the worktree also
    // could not see it. In the CLI a child session's directory inherits the parent session, and the Host's cwd likewise inherits from the parent row (worktree.md section 3.6).
    worktreePlacement = readInheritedWorktreePlacement(db, {
      workspaceKey: key,
      hostId,
      taskId: task.forkedFromTaskId,
    });
  } else {
    projectId = uniqueRootProject(db, hostId, task.workspacePath);
  }
  if (worktreePlacement) {
    db.prepare(
      "UPDATE tasks SET host_id=?,root_path=?,worktree_root=?,execution_directories=?,project_id=?,handoff_pending=handoff_pending | ? WHERE workspace_key=? AND task_id=? AND host_id IS NULL",
    ).run(
      hostId,
      worktreePlacement.rootPath,
      worktreePlacement.worktreeRoot,
      worktreePlacement.executionDirectories,
      projectId,
      OWNERSHIP_DECIDED,
      key,
      task.taskId,
    );
    return;
  }
  db.prepare(
    "UPDATE tasks SET host_id=?,root_path=workspace_path,project_id=?,handoff_pending=handoff_pending | ? WHERE workspace_key=? AND task_id=? AND host_id IS NULL",
  ).run(hostId, projectId, OWNERSHIP_DECIDED, key, task.taskId);
  if (task.forkedFromTaskId) {
    // Whichever arrives first, the first fact or the ACK, inherits the parent task's already-fixed execution directory.
    db.prepare(`UPDATE tasks SET execution_directories=(SELECT execution_directories FROM tasks
      WHERE workspace_key=? AND task_id=? AND host_id=? AND root_path=?)
      WHERE workspace_key=? AND task_id=? AND execution_directories IS NULL`).run(
      key,
      task.forkedFromTaskId,
      hostId,
      task.workspacePath,
      key,
      task.taskId,
    );
  }
}
