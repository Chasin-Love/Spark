// ============================================================
// The `path` source: reading an on-disk script file into execution facts.
// ============================================================
//
// Four tools share this section (`CreateWorkflow.path`, `AmendWorkflow.path`, `SaveWorkflow.script_path`,
// `EvalWorkflowSnippet.path`). The reason for sharing is not saving lines: they must give one same answer to "what is this file",
// or the same draft would be "a saved definition with a metadata block" in Create yet "a script whose body's first line is
// a comment" in Save - and that fork would surface only the one time the user saves the draft as a definition.
//
// Read once, only once: the bytes read travel onward to the hook, the confirmation window and the handler (`resolveInput`'s contract);
// changing the file after approval cannot change what will execute.

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SavedWorkflowMeta } from "@spark/contracts";
import { SAVED_WORKFLOW_SENTINEL, parseSavedWorkflow } from "./saved-workflows/index.js";
import { describeWorkflowScriptPath } from "./workflow-script-path.js";

/** A successfully read script file. */
export interface WorkflowScriptFile {
  /** The absolute path (journal and model surface each take what they need: the former stores it, the latter shows {@link described}). */
  path: string;
  /** The form the model surface should see: a relative path under the workspace, otherwise absolute. */
  described: string;
  /** The file's original text, byte for byte. */
  source: string;
  /** The segment to execute / to save: the body when a metadata block exists, the whole file otherwise. */
  script: string;
  /** The declarations parsed from the metadata block; absent when the file has none. */
  meta?: SavedWorkflowMeta;
  /** The line count before the body (0 with no block); added when diagnostics report file lines. */
  bodyLineOffset: number;
}

export type WorkflowScriptFileResult =
  | { ok: true; file: WorkflowScriptFile }
  | { ok: false; message: string };

/**
 * A relative path resolves against the session working directory, an absolute path normalizes as-is - the same rule as `Read` accepting a path
 * (core/src/tool/path-policy.ts's `resolveWorkspacePath`).
 *
 * That helper is not used here: it requires a `workspaceRoot`, while `resolveInput`'s context
 * (`ToolInputResolutionContext`) is deliberately narrowed to only `workingDirectory`. The two behave identically on
 * `operation: "read"` anyway - that function currently does not hard-block paths outside the workspace, only does the same resolve/normalize.
 */
export function resolveWorkflowScriptFilePath(cwd: string, inputPath: string): string {
  return path.isAbsolute(inputPath) ? path.normalize(inputPath) : path.resolve(cwd, inputPath);
}

/**
 * Reads a script file. Unreadable, or a broken metadata block: both return structured failure copy **naming the file** - unnamed,
 * the model would assume it had just written something wrong and retry as-is.
 *
 * `parseFrontmatter: false` serves `EvalWorkflowSnippet`: a snippet carries none of a saved definition's semantics; the whole file
 * is code, and a snippet happening to start with `/* forge-workflow` must not be swallowed as a declaration block.
 */
export async function readWorkflowScriptFile(options: {
  cwd: string;
  inputPath: string;
  parseFrontmatter?: boolean;
}): Promise<WorkflowScriptFileResult> {
  const absolute = resolveWorkflowScriptFilePath(options.cwd, options.inputPath);
  const described = describeWorkflowScriptPath(absolute, options.cwd);

  let source: string;
  try {
    source = await readFile(absolute, "utf8");
  } catch (error) {
    return {
      ok: false,
      message: `The workflow script file ${described} could not be read: ${describeError(error)}. Pass \`path\` for a file that exists, or submit the script inline.`,
    };
  }

  const base = { path: absolute, described, source };
  if (options.parseFrontmatter === false || !startsWithSentinel(source)) {
    return { ok: true, file: { ...base, script: source, bodyLineOffset: 0 } };
  }

  const parsed = parseSavedWorkflow(source);
  if (!parsed.ok) {
    return {
      ok: false,
      message: `The workflow script file ${described} starts with a \`${SAVED_WORKFLOW_SENTINEL}\` metadata block that could not be read (${parsed.reason}): ${parsed.detail}. Fix the block in that file, or remove it and pass the script alone.`,
    };
  }
  return {
    ok: true,
    file: {
      ...base,
      script: parsed.script,
      meta: parsed.meta,
      bodyLineOffset: parsed.bodyLineOffset,
    },
  };
}

/**
 * Whether the first non-empty line is the start marker. The criterion is verbatim-consistent with {@link parseSavedWorkflow}'s own entry - two places giving
 * different answers to "is this a saved definition" produce the dead corner "the tool says no block, the parser says the block is broken".
 */
function startsWithSentinel(source: string): boolean {
  for (const line of source.split("\n")) {
    if (line.trim() === "") continue;
    return line.trim() === SAVED_WORKFLOW_SENTINEL;
  }
  return false;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
