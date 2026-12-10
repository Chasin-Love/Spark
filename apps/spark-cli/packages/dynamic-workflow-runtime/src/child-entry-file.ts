/**
 * The persistence of the sandbox entry file.
 *
 * Why this file exists: the Windows command-line ceiling is 32,767 chars, so the payload can no longer travel argv. The harness writes
 * the ESM rendered by {@link import("./child-source.js").renderChildEntry} to
 * `<cwd>/.spark/workflow-runs/<runId>.mjs`, and the spawn command line holds only this path.
 *
 * The rulings:
 *   - location `.spark/workflow-runs/`, sibling to but not mixed with the project-level saved workflow `.spark/workflows/`;
 *   - files are **kept**, never deleted (overwritten in place per runId), the directory doubling as the archive of each run actual execution body;
 *   - this module writes one `.gitignore` (`*`) in the directory, once, only when absent, never touching the project own `.gitignore`;
 *   - the project directory unwritable (read-only checkout, cwd missing, `.spark` being a plain file, etc.) -> falls back to
 *     `os.tmpdir()/zcode-workflow-runs/` with a notice through `onWarning`, and the run starts as usual. If the fallback also fails, throw,
 *     and the harness normalizes it to a failed settlement.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A non-fatal condition the harness reports to the caller; bootstrap records it as a warn log. */
export interface HarnessWarning {
  kind: "entry_file_fallback";
  /** The project directory it meant to write (`<cwd>/.spark/workflow-runs`). */
  projectDir: string;
  /** The directory actually fallen back to. */
  fallbackDir: string;
  /** The error text of the project directory write failure. */
  error: string;
}

export interface WriteChildEntryFileInput {
  cwd: string;
  runId: string;
  /** The rendered entry file source. */
  source: string;
  onWarning?: (warning: HarnessWarning) => void;
}

export interface ChildEntryFile {
  path: string;
  location: "project" | "tmpdir";
}

/** The in-project entry file directory. */
export function workflowRunsDir(cwd: string): string {
  return join(cwd, ".spark", "workflow-runs");
}

/** The fallback directory (under the OS temp dir, shared across projects). */
export function fallbackWorkflowRunsDir(): string {
  return join(tmpdir(), "zcode-workflow-runs");
}

/** Everything outside the runId safe character set becomes `_`, keeping path separators and the like out of the filename. */
export function childEntryFileName(runId: string): string {
  return `${runId.replace(/[^A-Za-z0-9._-]/g, "_")}.mjs`;
}

export function writeChildEntryFile(input: WriteChildEntryFileInput): ChildEntryFile {
  const projectDir = workflowRunsDir(input.cwd);
  const fileName = childEntryFileName(input.runId);
  try {
    return { path: writeInto(projectDir, fileName, input.source), location: "project" };
  } catch (error) {
    const fallbackDir = fallbackWorkflowRunsDir();
    input.onWarning?.({
      kind: "entry_file_fallback",
      projectDir,
      fallbackDir,
      error: error instanceof Error ? error.message : String(error),
    });
    return { path: writeInto(fallbackDir, fileName, input.source), location: "tmpdir" };
  }
}

function writeInto(dir: string, fileName: string, source: string): string {
  mkdirSync(dir, { recursive: true });
  try {
    // `wx`: created only when absent; once the user has edited this .gitignore, it is never touched again.
    writeFileSync(join(dir, ".gitignore"), "*\n", { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as { code?: string }).code !== "EEXIST") throw error;
  }
  const path = join(dir, fileName);
  writeFileSync(path, source, "utf8");
  return path;
}
