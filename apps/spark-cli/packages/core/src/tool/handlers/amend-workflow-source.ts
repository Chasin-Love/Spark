// ============================================================
// AmendWorkflow - which script this amendment runs
// ============================================================
//
// The script has three sources, normalized into the same field set: `path` (the norm: a script file edited in place), `script` (a full inline copy),
// or neither (inherit the predecessor's archived copy). The reason for splitting from the resolveInput body (amend-workflow-resolve.ts)
// is the same as `create-workflow-source.ts`: this side is where the world is **read** (script files, the predecessor's archived script),
// and the handler is where the world is **changed**. Mixing the two, the next person would naturally read the disk again in the handler, and what the confirmation window
// shows would no longer be the bytes about to execute.

import {
  AMEND_WORKFLOW_SOURCE_ERROR,
  AmendWorkflowInputSchema,
  type AmendWorkflowInput,
  type AmendWorkflowPredecessor,
  type DynamicWorkflowRunPort,
  type DynamicWorkflowRunSnapshot,
} from "@spark/contracts";
import type { ToolHandlerFailure } from "../types.js";
import { normalizeWorkflowMaxConcurrency } from "./create-workflow-source.js";
import { readWorkflowScriptFile } from "./workflow-path-source.js";

/**
 * The local failure-code table. The numbers are only log positions (the executor projects them as `code: "N"`); the discriminating key is the message prefix;
 * `run_not_found` reuses the introspection table's key and code ('the referenced run does not exist' is one thing across the three tools).
 * Numbering from 21 only avoids visual collision with the introspection table (1/2) and ResumeWorkflowRun (11-15).
 */
export const AMEND_WORKFLOW_ERROR_CODE = {
  AMEND_UNAVAILABLE: 21,
  MISSING_BOUNDARIES: 22,
  SUBAGENT_MODEL: 23,
  SCRIPT_UNCHANGED: 24,
  SCRIPT_FILE: 25,
  SCRIPT_UNAVAILABLE: 26,
  // The only-concurrency route's own three refusals (docs/dynamic-workflow/launch.md 'Changing only the
  // parallelism of a live run'); all three leave the run untouched.
  RETUNE_UNCHANGED: 27,
  RUN_SETTLED: 28,
  NOT_RETUNABLE: 29,
  HELD_ELSEWHERE: 30,
} as const;

/** The code for an input-level violation (both sources given), the same 400 as `CreateWorkflow`'s.*/
const AMEND_WORKFLOW_INPUT_FAILURE_CODE = 400;

/**
 * **At most one** amendment script source, binding only on model-sent input (same reason as `validateCreateWorkflowSource`: after normalization,
 * `script` and `path` coexisting is a legal execution state). Giving neither is no violation - that is 'inherit the predecessor's script'.
 */
export function validateAmendWorkflowSource(input: unknown): { result: true } | ToolHandlerFailure {
  const parsed = AmendWorkflowInputSchema.safeParse(input);
  if (!parsed.success) return { result: true };
  if (parsed.data.script !== undefined && parsed.data.path !== undefined) {
    return {
      result: false,
      errorCode: AMEND_WORKFLOW_INPUT_FAILURE_CODE,
      message: AMEND_WORKFLOW_SOURCE_ERROR,
    };
  }
  return { result: true };
}

/**
 * Both sources omitted, yet no script to inherit. Two causes, one discriminating key: the model's next step is the same - hand the script over.
 *
 *   - `record`: the predecessor's record holds no script (an old run from before scripts were persisted);
 *   - `host`: this session has no run port, or the port lacks `getScript` (old hosts).
 */
export function scriptUnavailableFailure(
  runId: string,
  cause: "record" | "host",
): ToolHandlerFailure {
  const why =
    cause === "record"
      ? `run ${runId} has no stored script to keep (it predates script persistence)`
      : `this host cannot read run ${runId}'s stored script`;
  return {
    result: false,
    errorCode: AMEND_WORKFLOW_ERROR_CODE.SCRIPT_UNAVAILABLE,
    message: `workflow_amend_script_unavailable: ${why}, so the script cannot be omitted here — pass the whole script as \`script\`, or its file as \`path\`. Nothing was stopped or created.`,
  };
}

/**
 * The concurrency cap's tri-state normalization (docs/dynamic-workflow/concurrency.md 'Two bounds on a run'):
 *
 *   - number -> floored to at least 1, no upper limit (above the default concurrency counts the same as below);
 *   - `null` -> clear; the key disappears entirely (the new run runs at the default concurrency);
 *   - omitted -> inherit the predecessor's bound, **as-is**. The snapshot carries `maxConcurrency` **only when it differs from the default**, so 'the predecessor
 *     never set one' and 'the predecessor ran at the default' are the same thing here: the key disappears too; a predecessor whose cap was raised
 *     passes its number down.
 *
 * The tri-state lives only up to here: the confirmation window and handler afterward face only 'a number or none'. **The sole exception is the in-place retune**
 * route (amend-workflow-retune.ts): `retuneConcurrency` itself accepts `number | null`, and only the port knows
 * the default-concurrency number; the tool must not guess it a second time.
 */
export function resolveAmendMaxConcurrency(
  requested: number | null | undefined,
  inherited: number | undefined,
): { max_concurrency?: number } {
  if (requested === null) return {};
  const resolved = requested ?? inherited;
  if (resolved === undefined) return {};
  return { max_concurrency: normalizeWorkflowMaxConcurrency(resolved) };
}

/**
 * The predecessor fact block (docs/dynamic-workflow/launch.md 'From call to run', step 2). resolveInput and the in-place
 * retune's fallback route (re-reading the snapshot once in the settlement race) share this one derivation, so the two never give different answers
 * to 'what state is this run in now'.
 */
export function describePredecessor(
  snapshot: DynamicWorkflowRunSnapshot,
  sessionId: string | undefined,
): AmendWorkflowPredecessor {
  // The snapshot's `status` is the tracker's generic word (stopped folds into cancelled ...); the true word is in `runStatus`, present only in
  // terminal states - every non-terminal state reads as running (pending is indistinguishable from running here: both are stopped by an amend).
  const status = snapshot.runStatus ?? "running";
  return {
    ...(snapshot.name === undefined ? {} : { name: snapshot.name }),
    status,
    ...(snapshot.stopReason === undefined ? {} : { stop_reason: snapshot.stopReason }),
    owned_by_this_session:
      sessionId !== undefined &&
      snapshot.parentSessionId !== undefined &&
      snapshot.parentSessionId === sessionId,
  };
}

/** The normalized script fields (same shape across the three sources), plus the file spelling and 'inherited or not' the model side should see.*/
export type AmendScriptResolution =
  | {
      result: true;
      fields: { script: string; path?: string; script_line_offset?: number };
      described?: string;
      inherited: boolean;
    }
  | ToolHandlerFailure;

/**
 * The three sources normalize into the same field set.
 *
 *   - `path`: read the file. With a metadata block, the block is stripped and its **declarations ignored** - an amendment carries no arguments (arguments are
 *     the predecessor run's facts and travel with the journal), so there is nothing to validate here; the block must still be stripped, or it would be fed
 *     to the compiler as part of the script.
 *   - `script`: as-is.
 *   - both omitted: read the predecessor's archived copy through the port (the same bytes resume replays). The read happens in resolveInput, not the
 *     handler: the confirmation window must draw the script about to run, and hooks and project rules must match against it, and both sit before the
 *     handler. An empty string is synonymous with absent - the runtime schema's `.min(1)` does not accept an empty script. An inherited script is also
 *     re-homed once ({@link resolveKeptScriptFile}): if the predecessor's script file still holds these bytes, the new run keeps
 *     recording it; otherwise `path` is absent and the handler writes a fresh draft by the 'script not from a file' rules.
 *
 * With `port` absent (an unwired host), the first two proceed as usual and the third has nothing to inherit - it fails on the spot.
 */
export async function resolveAmendScript(options: {
  model: AmendWorkflowInput;
  cwd: string;
  port: DynamicWorkflowRunPort | undefined;
  /** The script file on the predecessor snapshot (absolute path); used to re-home an inherited script.*/
  predecessorScriptPath: string | undefined;
}): Promise<AmendScriptResolution> {
  const { model, cwd, port } = options;
  if (model.path !== undefined) {
    const read = await readWorkflowScriptFile({ cwd, inputPath: model.path });
    if (!read.ok) {
      return {
        result: false,
        errorCode: AMEND_WORKFLOW_ERROR_CODE.SCRIPT_FILE,
        message: `workflow_script_file_unreadable: ${read.message} Nothing was stopped or created.`,
      };
    }
    return {
      result: true,
      inherited: false,
      described: read.file.described,
      fields: {
        script: read.file.script,
        path: read.file.path,
        ...(read.file.bodyLineOffset === 0 ? {} : { script_line_offset: read.file.bodyLineOffset }),
      },
    };
  }
  if (model.script !== undefined) {
    return { result: true, inherited: false, fields: { script: model.script } };
  }
  if (port === undefined || typeof port.getScript !== "function") {
    return scriptUnavailableFailure(model.run_id, "host");
  }
  const stored = await port.getScript(model.run_id);
  if (stored === undefined || stored.length === 0) {
    return scriptUnavailableFailure(model.run_id, "record");
  }
  const kept = await resolveKeptScriptFile({
    cwd,
    scriptPath: options.predecessorScriptPath,
    script: stored,
  });
  return {
    result: true,
    inherited: true,
    ...(kept === undefined ? {} : { described: kept.described }),
    fields: {
      script: stored,
      ...(kept === undefined
        ? {}
        : {
            path: kept.path,
            ...(kept.lineOffset === 0 ? {} : { script_line_offset: kept.lineOffset }),
          }),
    },
  };
}

/**
 * Re-homing an inherited script: if the script file the predecessor recorded, read **right now**,
 * still holds the inherited bytes, the new run keeps recording this file - the script is unchanged, the file is unchanged, it is the new run's
 * script file, and the model's next amendment still edits it. The tool's inheritance and the GUI 'settings' share this rule.
 *
 * Any mismatch (the predecessor recorded no file, the file is gone, unreadable, or already modified) returns `undefined`: the caller writes a fresh draft by the
 * 'script not from a file' rules. A file whose content is no longer this script is never recorded on the new run - that would point
 * diagnostic line numbers and 'go edit that file' at different code.
 */
export async function resolveKeptScriptFile(options: {
  cwd: string;
  scriptPath: string | undefined;
  script: string;
}): Promise<{ path: string; described: string; lineOffset: number } | undefined> {
  if (options.scriptPath === undefined) return undefined;
  const read = await readWorkflowScriptFile({ cwd: options.cwd, inputPath: options.scriptPath });
  if (!read.ok || read.file.script !== options.script) return undefined;
  return {
    path: read.file.path,
    described: read.file.described,
    lineOffset: read.file.bodyLineOffset,
  };
}

/**
 * The pre-check for 'the file was not edited'.
 *
 * Binding only on a **model-given** `path`: this net catches **forgetting to edit** - pasting the script over again, or saying outright 'the script is unchanged'
 * (both sources omitted), is not that mistake. It also binds only when this call changed nothing - an amendment that also sets `max_concurrency`
 * or `subagent_model` has its own meaning, and an untouched script is legitimate (`null` counts as 'passed': it is an
 * explicit clearing).
 *
 * `getScript` is an optional port member; when absent, this pre-check is skipped: it is a convenience, not a correctness gate.
 */
export async function refuseUnchangedScript(options: {
  port: DynamicWorkflowRunPort;
  /** The model-sent input (before normalization): a `path` backfilled by inheritance does not count as 'model-given'.*/
  model: AmendWorkflowInput;
  resolvedScript: string;
  described: string | undefined;
}): Promise<ToolHandlerFailure | undefined> {
  const { port, model, resolvedScript, described } = options;
  if (model.path === undefined) return undefined;
  if (model.max_concurrency !== undefined || model.subagent_model !== undefined) return undefined;
  if (typeof port.getScript !== "function") return undefined;

  const previous = await port.getScript(model.run_id);
  if (previous === undefined || previous !== resolvedScript) return undefined;
  return {
    result: false,
    errorCode: AMEND_WORKFLOW_ERROR_CODE.SCRIPT_UNCHANGED,
    message: `workflow_script_unchanged: ${described ?? model.path} is byte-for-byte the script run ${model.run_id} was started with, so amending it would repeat that run exactly. Edit the file first, then call AmendWorkflow again with the same \`path\`; to change only the settings, pass them and omit \`path\`; to continue a stopped run under the same script, use ResumeWorkflowRun. Nothing was stopped or created.`,
  };
}
