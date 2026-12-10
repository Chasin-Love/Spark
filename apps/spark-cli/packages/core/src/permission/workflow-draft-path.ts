// ============================================================
// Workflow draft path - a pure judgment of "does this write target fall inside the draft directory"
// ============================================================
//
// There are two reasons for a separate module: PermissionService needs only a boolean and need not know how paths are compared;
// and this judgment is the **only** gate for confirmation-free, so it must be testable case by case apart from the service (including Windows semantics).
// It never touches the file system: no realpath, no stat. A permission decision must be a pure function - the same input
// gives the same answer on any machine, and one failed disk read cannot misjudge "do not allow" as "allow".

import nodePath from "node:path";

import { WORKFLOW_DRAFTS_DIR } from "@spark/contracts";

/**
 * The subset of `node:path` the judgment needs. Made a parameter so that tests can inject `path.win32` / `path.posix`:
 * Windows semantics such as drive letters, backslashes and case count as verified only after running them through the win32 implementation.
 */
export interface WorkflowDraftPathModule {
  isAbsolute: (path: string) => boolean;
  relative: (from: string, to: string) => string;
  resolve: (...paths: string[]) => string;
}

export interface WorkflowDraftPathInput {
  /** The write target in the tool input; a relative path is resolved against workingDirectory, and an absolute path is kept as-is.*/
  filePath: string;
  /** The session working directory; absent (empty string) means the rule does not hold, see below.*/
  workingDirectory: string;
  /** The platform path implementation, defaulting to the current platform's `node:path`.*/
  pathModule?: WorkflowDraftPathModule;
}

/**
 * The built-in file-writing tools that hit draft confirmation-free. These two share the `edit` permission name, and both point to the
 * target with a single `file_path` - so judging "is the target inside the draft directory" makes sense. ApplyPatch, also `edit`, is not on the list: its input is
 * the `patch_text` patch body, which can change several files at once and has no single path to judge.
 */
const WORKFLOW_DRAFT_PREAPPROVED_TOOL_NAMES = new Set(["Edit", "Write"]);

export interface WorkflowDraftWriteInput {
  toolName: string;
  /** Tool input (not yet parsed by a specific tool's schema); only `file_path` is taken from it.*/
  input: unknown;
  /** The session working directory; the caller may leave it absent when it cannot get it, and absent means no confirmation-free.*/
  workingDirectory?: string;
  pathModule?: WorkflowDraftPathModule;
}

/**
 * Whether this tool call is "writing into the draft directory", that is, whether the confirmation window can be skipped.
 *
 * Why it is safe: that directory is machine-owned - the files in it are written by the tools themselves, and the directory carries its own `*` .gitignore
 * and stays out of version control, so the user does not put anything there that needs protecting, and changing a draft affects nothing in the project. And
 * "making the script run" has a separate gate: CreateWorkflow declares alwaysAsk, and the confirmation window looks at the script that is submitted,
 * whatever the file was edited into. So allowing a write here is not the same as allowing any execution.
 *
 * With no workingDirectory (the caller did not pass it) the rule never holds: the premise of confirmation-free is being able to work out where the target lands,
 * and when that cannot be worked out, the window that should pop up still pops up.
 */
export function isPreapprovedWorkflowDraftWrite(input: WorkflowDraftWriteInput): boolean {
  if (!WORKFLOW_DRAFT_PREAPPROVED_TOOL_NAMES.has(input.toolName)) return false;
  if (typeof input.workingDirectory !== "string") return false;
  if (!input.input || typeof input.input !== "object") return false;
  const filePath = (input.input as Record<string, unknown>).file_path;
  if (typeof filePath !== "string") return false;
  return isWorkflowDraftPath({
    filePath,
    pathModule: input.pathModule,
    workingDirectory: input.workingDirectory,
  });
}

/** Whether `filePath` falls inside `<workingDirectory>/.spark/workflow-drafts/`.*/
export function isWorkflowDraftPath(input: WorkflowDraftPathInput): boolean {
  const path = input.pathModule ?? nodePath;
  // With no working directory there is no "which project's draft directory" to speak of, and we would rather not allow: the premise of confirmation-free is that the target can be located.
  if (input.workingDirectory.length === 0 || input.filePath.length === 0) return false;

  const draftsDir = path.resolve(input.workingDirectory, WORKFLOW_DRAFTS_DIR);
  const resolved = path.resolve(input.workingDirectory, input.filePath);
  const relativePath = path.relative(draftsDir, resolved);

  // All three conditions are needed: non-empty rules out "the target is the directory itself", non-absolute rules out crossing drive letters (on Windows
  // `relative("C:\\a", "D:\\b")` returns an absolute path rather than `..`), and not starting with `..` rules out traversal.
  // Only the path string is looked at, not the file system: so `.spark/workflow-drafts-other/x.ts` is not misjudged as inside the directory
  // because the prefix is the same - `relative` gives `../workflow-drafts-other/x.ts`.
  return (
    relativePath.length > 0 && !path.isAbsolute(relativePath) && !relativePath.startsWith("..")
  );
}
