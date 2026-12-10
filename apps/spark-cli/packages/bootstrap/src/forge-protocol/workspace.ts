import { resolve } from "node:path";
import { parseRemoteWorkspaceIdentity, type SparkWorkspaceRef } from "@spark/shared";

const REMOTE_WORKSPACE_ID_PREFIX = "remote:";

export function buildWorkspaceRef(input: {
  workspaceIdentity?: string;
  workspacePath: string;
}): SparkWorkspaceRef {
  const workspaceIdentity = input.workspaceIdentity?.trim() || undefined;
  return {
    workspaceIdentity,
    workspaceKey: workspaceIdentity ?? input.workspacePath,
    workspacePath: input.workspacePath,
  };
}

/**
 * Uniformly restore the V4 workspaceId local-path / remote-identity dual shapes into a workspace ref.
 */
export function resolveWorkspaceRefFromId(workspaceId: string): SparkWorkspaceRef {
  const parsedRemote = parseRemoteWorkspaceIdentity(workspaceId);
  if (!parsedRemote) {
    // An illegal remote identity, if still handled as a local path, would again be written into
    // directory/path. The remote namespace must fail closed; local paths keep the original fallback.
    if (workspaceId.startsWith(REMOTE_WORKSPACE_ID_PREFIX)) {
      throw new Error(`Invalid remote workspace identity: ${workspaceId}`);
    }
    return buildWorkspaceRef({ workspacePath: workspaceId });
  }

  // A WSL identity with an explicit user, once failing to parse, used to fall into the local-path branch,
  // making the full identity be taken as workingDirectory. Here identity and path are split uniformly through the shared parser.
  return buildWorkspaceRef({
    workspaceIdentity: workspaceId,
    workspacePath: parsedRemote.workspacePath,
  });
}

// ---- session cwd separated from workspace (managed worktree, docs/git/worktree.md section 1.1 / section 9.3) ----
// A worktree tasks workspace key belongs to the project; cwd is the worktree. Pure parsing and validation only here, no storage touched.

export const WORKTREE_CWD_LOCAL_ONLY = "guard.worktreeCwdLocalOnly";

/** The first version supports local workspaces only; a remote identity gets a structured refusal, no remote-directory parsing attempted. */
export class WorktreeCwdLocalOnlyError extends Error {
  readonly reasonCode = WORKTREE_CWD_LOCAL_ONLY;

  constructor(workspaceKey: string) {
    super(`session cwd override only supports local workspaces: ${workspaceKey}`);
    this.name = "WorktreeCwdLocalOnlyError";
  }
}

/** The workspace identity (key) unchanged, the execution path swapped to cwd. Remote workspaces refused. */
export function workspaceRefWithCwd(workspace: SparkWorkspaceRef, cwd: string): SparkWorkspaceRef {
  if (workspace.workspaceIdentity?.trim() || workspace.workspaceKey.startsWith(REMOTE_WORKSPACE_ID_PREFIX)) {
    throw new WorktreeCwdLocalOnlyError(workspace.workspaceKey);
  }
  return { workspaceKey: workspace.workspaceKey, workspacePath: cwd };
}

/**
 * A cold-restored workspace: the local workspace carried by the Host request provides the identity (key). When the request path and the persisted
 * session directory point at the same directory, the request path is kept (preserving the current attachments path representation, such as a trailing `/`);
 * pointing at different directories, the execution path takes the persisted one (cwd immutable after creation, I2) - a worktree tasks Host workspace
 * is the project main directory, and keeping the request path would restore the session executing in the main directory. Remote workspaces keep the original behavior.
 */
export function resolveResumeWorkspaceRef(
  requested: SparkWorkspaceRef | undefined,
  stored: { workspaceID?: string; path?: string; directory: string },
): SparkWorkspaceRef {
  const storedPath = stored.path ?? stored.directory;
  if (!requested) {
    return buildWorkspaceRef({
      ...(stored.workspaceID ? { workspaceIdentity: stored.workspaceID } : {}),
      workspacePath: storedPath,
    });
  }
  if (requested.workspaceIdentity?.trim()) return requested;
  if (resolve(requested.workspacePath) === resolve(storedPath)) return requested;
  return { ...requested, workspacePath: storedPath };
}
