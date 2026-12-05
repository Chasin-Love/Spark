import { getGenUiOutputDirectory } from "@spark/shared/node";
import type { AgentRuntimeInternal } from "../internal.js";

/**
 * The session's Gen UI output directory; on fork the child session id is passed and the child's own directory is taken.
 * When forking to another cwd (a managed worktree), the child session's workspace path is passed too: a worktree child session's workspace path
 * is its cwd, and the directory is computed by [workspace, sessionId], so it must match what the child session's own runtime computes.
 */
export function resolveGenUiOutputDirectory(
  runtime: AgentRuntimeInternal,
  sessionId: string = runtime.sessionId,
  workspacePath: string = runtime.config.workspacePath ?? runtime.workspaceRoot,
): string | undefined {
  if (runtime.config.presentationSurface !== "zcode_desktop" || !runtime.config.genUiOutputRoot)
    return undefined;
  return getGenUiOutputDirectory(runtime.config.genUiOutputRoot, {
    workspacePath,
    workspaceIdentity: runtime.config.workspaceIdentity,
    sessionId,
  });
}

export async function ensureGenUiOutputDirectory(runtime: AgentRuntimeInternal): Promise<void> {
  const path = resolveGenUiOutputDirectory(runtime);
  if (!path) return;
  if (!runtime.fileSystemPort) throw new Error("Gen UI output requires FileSystemPort");
  // The writable directory is declared to the model only after a successful creation; a failure must not silently fall back to the Git workspace.
  await runtime.fileSystemPort.createDirectory({ path, trace: runtime.rootTraceContext });
}
