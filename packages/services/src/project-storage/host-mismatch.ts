import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type { ProjectTaskRef } from "#src/project-storage/contract.js";

const log = createServiceLogger("project-storage");

const HOST_MISMATCH_CODES = {
  owner: "project.host-mismatch.owner",
  project: "project.host-mismatch.project",
  "fork-parent": "project.host-mismatch.fork",
} as const;

/**
 * When session ownership does not match, log a diagnostic before throwing.
 * Reason: users reported scheduled-task immediate runs failing every time (rejected while materializing the directory in session/resume); three throw sites had identical text and no logs,
 * making it impossible to tell which ownership check rejected or what the session row's host_id actually was. Here we only emit one warn on error,
 * without recording full paths; error codes are split per branch but keep the project.host-mismatch prefix, so prefix search and UI recognition still work.
 */
export function hostMismatch(
  branch: keyof typeof HOST_MISMATCH_CODES,
  task: ProjectTaskRef,
  fields: {
    rowHostId: unknown;
    ownerHostId?: string;
    projectId?: unknown;
    projectHostId?: string;
    parentHostId?: unknown;
  },
): Error {
  const code = HOST_MISMATCH_CODES[branch];
  log.warn(undefined, "The session ownership does not match, refusing to resolve the session folder", {
    event: "project_storage.host_mismatch",
    branch,
    code,
    taskId: task.taskId,
    remoteWorkspace: Boolean(task.workspaceIdentity?.trim()),
    rowHostId: fields.rowHostId ?? null,
    ownerHostId: fields.ownerHostId ?? null,
    projectId: fields.projectId ?? null,
    projectHostId: fields.projectHostId ?? null,
    ...(branch === "fork-parent" ? { parentHostId: fields.parentHostId ?? null } : {}),
  });
  return new Error(code);
}
