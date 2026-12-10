// ============================================================
// The three model-surface sentences about a script file.
// ============================================================
//
// The tool response is one of three readers (the other two: the terminal notification and `GetWorkflowRun`), and all three must push the model toward the same
// next step: **go edit that file**. So only one thing lives here - once the script's file is known, how diagnostic lines and the NOTE
// should be written. `CreateWorkflow` and `AmendWorkflow` share it, because "fix it and resubmit via `path`" is the same sentence
// on both tools; written separately it would fork into two.
//
// When the file is unknown (a project where the draft could not be written), not a sentence comes out of here: the caller keeps the pre-change old copy, and what the model reads stays
// "fix the script and submit once more".

import type { CreateWorkflowDiagnostic } from "@spark/contracts";

/**
 * The script file's model-surface identity. `kind` affects one verb: `draft` is a copy **the tool just wrote** ("saved at"),
 * `path` is the file the model itself gave ("The script file is") - saying "saved to" about a pre-existing file
 * reads as if the tool had just touched it.
 */
export interface WorkflowScriptLocation {
  kind: "draft" | "path";
  /** The model-surface form (workspace-relative or absolute), computed by `describeWorkflowScriptPath`. */
  described: string;
  /** The body-line -> file-line offset; 0 with no metadata block. */
  lineOffset: number;
}

/**
 * A diagnostic's model-surface line. With a file it is written `{path}:L{line}:C{column} {message}`, the line counted by **file** -
 * the number must paste directly into an `Edit` of that file. With no file it falls back to the old `L:C` form (body line).
 *
 * The `diagnostics` array in the output and the display payload do **not** follow: the transcript surface draws the body, and body lines are its coordinates.
 */
export function formatWorkflowDiagnosticLines(
  diagnostics: readonly CreateWorkflowDiagnostic[],
  location: WorkflowScriptLocation | undefined,
): string[] {
  if (location === undefined) {
    return diagnostics.map(
      (diagnostic) => `L${diagnostic.line}:C${diagnostic.column} ${diagnostic.message}`,
    );
  }
  return diagnostics.map(
    (diagnostic) =>
      `${location.described}:L${diagnostic.line + location.lineOffset}:C${diagnostic.column} ${diagnostic.message}`,
  );
}

/**
 * The NOTE for a compile failure when the script has a file (both the inline and the `path` sources). The last half-sentence is the entire point of this feature:
 * **stop pasting the script over again**.
 */
export function workflowScriptFileNote(location: WorkflowScriptLocation): string {
  const where =
    location.kind === "draft"
      ? `The script is saved at ${location.described}.`
      : `The script file is ${location.described}.`;
  return `NOTE: The workflow was NOT executed. ${where} Edit that file in place and resubmit with \`path: "${location.described}"\` — do not paste the script inline again.`;
}

/**
 * The NOTE for a compile failure from a saved definition. It adds two things: **which definition** this copy was taken from (so the model knows
 * it is editing a copy, not the definition), and that changing the definition itself goes through `SaveWorkflow`. The arguments must be passed again - the copy carries the metadata block,
 * the declarations survive, so a `path` submission validates them all the same.
 */
export function workflowSavedDraftNote(options: {
  savedName: string;
  savedPath: string;
  draft: string;
}): string {
  return `NOTE: The workflow was NOT executed. A working copy of the saved workflow '${options.savedName}' (${options.savedPath}) was written to ${options.draft}. Edit that copy in place and resubmit with \`path: "${options.draft}"\` (pass its \`args\` again); to change the saved definition itself, use SaveWorkflow.`;
}

/** The sentence appended after a successful launch: the next revision starts by editing this file. */
export function workflowLaunchedScriptSentence(location: WorkflowScriptLocation): string {
  const where =
    location.kind === "draft"
      ? `The script is saved at ${location.described}`
      : `The script file is ${location.described}`;
  return ` ${where}; to revise it later, edit that file and pass \`path\` to AmendWorkflow.`;
}

/** The sentence appended after a successful revision launch (revising again is still the same act). */
export function workflowAmendedScriptSentence(location: WorkflowScriptLocation): string {
  return ` The revision's script is at ${location.described}; edit it there for a further revision.`;
}
