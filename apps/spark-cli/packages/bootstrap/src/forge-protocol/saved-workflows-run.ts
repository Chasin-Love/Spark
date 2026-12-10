// The two methods starting from one run (docs/dynamic-workflow/transcript-and-notifications.md
// "Saving the run, and running it again"): save the script this run executed as a definition, and answer
// "which saved workflow this run corresponds to".
//
// Same discipline as saved-workflows.ts (parser, serializer, name rules and type checker all come from @spark/core only,
// invariant 3); split into files only to hold the 400-line gate.
//
// Why saving takes **no script**, only a runId: the text to be written down is the one this run actually executed, and it lives in the journal
// (`scriptText`). Routed through the caller, two things break: an amended run should store the one that **settled it**, and in an old conversation
// whose tool-call arguments were snapshot-cropped into previews, the caller has no complete script at all.
import {
  SavedWorkflowMetaSchema,
  isValidSavedWorkflowName,
  type SavedWorkflowScope,
} from "@spark/contracts";
import {
  analyzeScript,
  findSavedWorkflowShadowing,
  listSavedWorkflows,
  resolveSavedWorkflow,
  saveSavedWorkflow,
  savedWorkflowExists,
  savedWorkflowPath,
  savedWorkflowRoot,
  type ResolvedSavedWorkflow,
} from "@spark/core";
import {
  sparkWorkflowsForRunParamsSchema,
  sparkWorkflowsSaveParamsSchema,
  type SparkSavedWorkflowEntry,
  type SparkWorkflowsForRunResult,
  type SparkWorkflowsSaveResult,
} from "@spark/shared";
import type { RunRecord } from "@spark/dynamic-workflow";
import { resolveDynamicWorkflowJournalStore } from "../app/dynamic-workflow-run-service.js";
import { parseParams, type ForgeProtocolAgentServerContext } from "./server-types.js";

/** The bound on diagnostics handed back to the GUI: the popover only fits the first few; the full diagnostics belong to the model path. */
const SAVE_DIAGNOSTICS_MAX_LINES = 5;
const SAVE_DIAGNOSTICS_MAX_CHARS = 1_000;

/**
 * The bound on files scanned for script comparison. A project has single-to-double-digit definitions; a constant only keeps an abnormal directory
 * (someone pouring thousands of files into `.spark/workflows/`) from turning one query into a whole-disk read.
 */
const SCRIPT_MATCH_SCAN_LIMIT = 50;

function scopeOf(params: { scope?: SavedWorkflowScope }): SavedWorkflowScope {
  return params.scope ?? "project";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function boundedDiagnostics(
  diagnostics: readonly { line: number; column: number; message: string }[],
): string {
  const text = diagnostics
    .slice(0, SAVE_DIAGNOSTICS_MAX_LINES)
    .map((diagnostic) => `L${diagnostic.line}:C${diagnostic.column} ${diagnostic.message}`)
    .join("\n");
  return text.length > SAVE_DIAGNOSTICS_MAX_CHARS
    ? `${text.slice(0, SAVE_DIAGNOSTICS_MAX_CHARS)}…`
    : text;
}

/** Parse result -> protocol entry (same shape as a `workflows/list` row, without the script body). */
function entryOf(resolved: ResolvedSavedWorkflow): SparkSavedWorkflowEntry {
  return {
    name: resolved.name,
    description: resolved.meta.description,
    ...(resolved.meta.whenToUse === undefined ? {} : { whenToUse: resolved.meta.whenToUse }),
    ...(resolved.meta.args === undefined ? {} : { args: resolved.meta.args }),
    scope: resolved.scope,
    path: resolved.path,
  };
}

function runRecordOf(
  context: ForgeProtocolAgentServerContext,
  runId: string,
): RunRecord | undefined {
  const journal = resolveDynamicWorkflowJournalStore(context.deps.sessionStore);
  return journal?.getRun(runId);
}

/**
 * The completion card "Save directly": fetch the script by runId, persist by the same rules as SaveWorkflow.
 *
 * The order matches the tool on purpose: name legality -> script available -> overwrite judgment -> type check -> write. Overwrite comes before type checking
 * because "a same-named one exists" is the question the caller must answer first, and a compile failure writes not a byte anyway.
 */
export async function saveSavedWorkflowFromRunOp(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkWorkflowsSaveResult> {
  const params = parseParams(sparkWorkflowsSaveParamsSchema, rawParams);
  const cwd = params.workspace.workspacePath;
  const scope = scopeOf(params);
  // Name validated before the path is assembled: this order is itself the path-traversal defense (the same argument in store.ts).
  if (!isValidSavedWorkflowName(params.name)) return { ok: false, reason: "invalid_name" };
  // The shared and contracts meta schemas align verbatim, but the serializer recognizes the contracts one; run it through once more,
  // letting "the two drifted" blow up here, instead of writing a file it cannot read back (the same rule as updateMeta).
  const meta = SavedWorkflowMetaSchema.parse(params.meta);

  const record = runRecordOf(context, params.runId);
  if (record === undefined) return { ok: false, reason: "run_not_found" };
  const script = record.scriptText;
  // scriptText persistence began with workflow-live-run; earlier records have no saveable script text.
  if (script === undefined) return { ok: false, reason: "script_missing" };

  const path = savedWorkflowPath(savedWorkflowRoot(cwd, scope), params.name);
  // Overwriting is the users decision, not a side effect of a save: refuse unless told to overwrite, and let the caller show the warning and come back.
  if (params.overwrite !== true && savedWorkflowExists({ cwd, name: params.name, scope })) {
    return { ok: false, reason: "target_exists", path };
  }

  const analysis = analyzeScript(script);
  if (!analysis.ok) {
    return {
      ok: false,
      reason: "compile_failed",
      path,
      detail: boundedDiagnostics(analysis.diagnostics),
    };
  }

  const shadowing = findSavedWorkflowShadowing({ cwd, name: params.name, scope });
  try {
    const written = saveSavedWorkflow({ cwd, name: params.name, meta, script, scope });
    return {
      ok: true,
      name: params.name,
      scope: written.scope,
      path: written.path,
      // Re-judge at the moment of writing, never copy the input (the same reason as the SaveWorkflow handler).
      overwritten: written.overwritten,
      ...(shadowing === undefined ? {} : { shadowing }),
    };
  } catch (error) {
    // A write failure (read-only mount, permissions) is a business branch, not a protocol error: the GUI paints it in the popover.
    return { ok: false, reason: "write_error", path, detail: describeError(error) };
  }
}

/**
 * "Which saved workflow does this run correspond to". Three rules hit in order and return (the same order as the spec):
 *
 * 1. **What the conversation said**: the model saved with SaveWorkflow and claimed this run (input `run_id`), and the caller
 *    transcribed the name as a candidate. It is still re-parsed here - if the user deleted it later, it is no longer a fact.
 * 2. **What the run ran**: some definitions text is byte-identical to the script this run stored. The GUI "Save directly" lands
 *    on this rule by construction, and holds even after the conversation is gone.
 * 3. **What the run is called**: some definitions name equals the run name - the hub attributes run history to workflows by exactly this rule,
 *    so a run started from the hub is naturally "already saved".
 *
 * When the run record cannot be found, only rules 2 and 3 are skipped (the candidate still counts): an unfindable run must not fail the whole query.
 */
export async function findSavedWorkflowForRunOp(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkWorkflowsForRunResult> {
  const params = parseParams(sparkWorkflowsForRunParamsSchema, rawParams);
  const cwd = params.workspace.workspacePath;
  const record = runRecordOf(context, params.runId);
  // The arguments are unrelated to hitting: they serve the argument-window prefill of "run again", given whenever the run exists.
  const runArgs = record?.args === undefined ? {} : { runArgs: record.args };

  for (const candidate of params.candidates ?? []) {
    if (!isValidSavedWorkflowName(candidate.name)) continue;
    const resolved = resolveSavedWorkflow({
      cwd,
      name: candidate.name,
      ...(candidate.scope === undefined ? {} : { scope: candidate.scope }),
    });
    if (resolved.ok) return { entry: entryOf(resolved), match: "candidate", ...runArgs };
  }

  const script = record?.scriptText;
  if (script !== undefined) {
    // Project files before global files: that is the shadowing direction, and with identical content the project copy should be reported.
    for (const scope of ["project", "global"] as const) {
      const listed = listSavedWorkflows({ cwd, scope });
      for (const entry of listed.entries.slice(0, SCRIPT_MATCH_SCAN_LIMIT)) {
        const resolved = resolveSavedWorkflow({ cwd, name: entry.name, scope });
        if (resolved.ok && resolved.script === script) {
          return { entry: entryOf(resolved), match: "script", ...runArgs };
        }
      }
    }
  }

  const name = record?.name;
  if (name !== undefined && isValidSavedWorkflowName(name)) {
    // Undirected: project files first-wins, same rule as every by-name lookup outside the hub.
    const resolved = resolveSavedWorkflow({ cwd, name });
    if (resolved.ok) return { entry: entryOf(resolved), match: "name", ...runArgs };
  }

  return { ...runArgs };
}
