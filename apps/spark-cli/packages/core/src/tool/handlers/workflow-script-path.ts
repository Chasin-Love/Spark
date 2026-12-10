// ============================================================
// The model-surface form of a workflow script file.
// ============================================================
// The journal always stores the **absolute path**: it is part of the run's identity, and a session's working directory changes (`cd`,
// another session reading the same run); a stored relative path would point at a different file elsewhere.
//
// But the model should see the workspace-relative form: its next act is to `Edit` this file, and a workspace-relative path
// is exactly the kind it uses to read and write files elsewhere. The two differ by this one pure function - minted once, shared by three model surfaces
// (terminal notification, `GetWorkflowRun`, tool response), so it cannot fork among the three.

import path from "node:path";

/**
 * Writes a script file's absolute path the way the model surface should see it: workspace-relative under the session working directory,
 * otherwise the absolute path as-is.
 *
 * The "under the working directory" criterion: `path.relative`'s result neither starts with `..` nor is absolute -
 * this one rule blocks both unrelativizable cases: a sibling path outside the directory (`../other/x.dwf.ts`, whose relative form
 * reads as if such a thing existed in the workspace), and cross-drive-letter on Windows (`C:` -> `D:`, where `path.relative`
 * hands back the absolute path directly). An empty result (the path exactly equals the working directory) likewise falls back to absolute: an empty string is not a
 * filename `Edit` can take.
 *
 * An absent `cwd` means the host has no working-directory concept (some port stubs / no session context); nothing to relativize against then.
 */
export function describeWorkflowScriptPath(absolutePath: string, cwd: string | undefined): string {
  if (cwd === undefined || cwd === "") return absolutePath;
  const relative = path.relative(cwd, absolutePath);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    return absolutePath;
  }
  return relative;
}
