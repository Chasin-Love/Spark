// ============================================================
// FillWorkflowHole: everything before confirmation (resolveInput and its structured failures)
// ============================================================
// docs/dynamic-workflow/launch.md「The `FillWorkflowHole` tool」→「Input and output」「Approval」。
//
// Split out of fill-workflow-hole.ts (the same division as amend-workflow-resolve.ts): that side is the handler and tool
// declaration, this side is **the one port read in the whole flow** - normalizing the model's input into 'the execution fact about to happen': the function body's bytes
// (inline or read from file), whether the hole is what this run is waiting for, whether it belongs to this session, where the draft is. From then on, permissions, the confirmation window and
// the handler face only one function body and one `hole` fact block.

import { readFile } from "node:fs/promises";
import {
  FILL_WORKFLOW_HOLE_SOURCE_ERROR,
  FillWorkflowHoleInputSchema,
  type DynamicWorkflowRunHole,
  type DynamicWorkflowRunPort,
  type DynamicWorkflowRunSnapshot,
  type FillWorkflowHoleHole,
  type FillWorkflowHoleInput,
} from "@spark/contracts";
import type {
  ToolHandlerFailure,
  ToolInputResolutionContext,
  ToolInputResolutionResult,
} from "../types.js";
import { spliceHoleBodyPreview } from "./fill-workflow-hole-splice.js";
import { resolveWorkflowScriptFilePath } from "./workflow-path-source.js";
import { workflowRunNotFoundFailure } from "./workflow-run-introspection.js";
import { describeWorkflowScriptPath } from "./workflow-script-path.js";

/**
 * The local failure-code table. The numbers are only log positions (the executor projects them as `code: "N"`); the discriminating key is the message prefix;
 * `run_not_found` reuses the introspection table's key and code. Numbering from 31 only avoids visual collision with the introspection table (1/2), ResumeWorkflowRun (11-15),
 * ResolveWorkflowQuestion (21-24) and AmendWorkflow (21-29) - each table's number space is independent.
 */
export const FILL_WORKFLOW_HOLE_ERROR_CODE = {
  FILL_UNAVAILABLE: 31,
  HOLE_NOT_WAITING: 32,
  FILL_UNCHANGED: 33,
  FILL_FILE: 34,
  IDS_UNSTABLE: 35,
  BODY_UNAVAILABLE: 36,
} as const;

/** The code for an input-level violation (sources not exactly one), the same 400 as CreateWorkflow / AmendWorkflow.*/
const FILL_WORKFLOW_HOLE_INPUT_FAILURE_CODE = 400;

/**
 * **Exactly one** function-body source, binding only on model-sent input (after normalization, `script` and `path` coexisting is a legal
 * execution state: `path`'s bytes were read into `script`). Giving neither is a violation too - there is no function body to inherit.
 */
export function validateFillWorkflowHoleSource(
  input: unknown,
): { result: true } | ToolHandlerFailure {
  const parsed = FillWorkflowHoleInputSchema.safeParse(input);
  if (!parsed.success) return { result: true };
  const sources = [parsed.data.script, parsed.data.path].filter((value) => value !== undefined);
  if (sources.length === 1) return { result: true };
  return {
    result: false,
    errorCode: FILL_WORKFLOW_HOLE_INPUT_FAILURE_CODE,
    message: FILL_WORKFLOW_HOLE_SOURCE_ERROR,
  };
}

// ------------------------------------------------------------
// The last rejected attempt (docs/dynamic-workflow/launch.md's `fill_unchanged`)
// ------------------------------------------------------------
// 'A `path`'s bytes equal this hole's last rejected copy' means the user forgot to edit, and must be caught before the window opens. One table per session,
// keyed by (session, run, hole): the handler records the bytes when the port reports `compile_failed`, and resolveInput compares
// `path` submissions against them. Binding only on `path` - re-pasting inline mints a new fill file, a different mistake the diagnostic describes.

const rejectedFills = new Map<string, string>();

function rejectionKey(sessionId: string | undefined, runId: string, holeId: string): string {
  return `${sessionId ?? ""}\u0000${runId}\u0000${holeId}`;
}

export function rememberRejectedFill(
  sessionId: string | undefined,
  runId: string,
  holeId: string,
  body: string,
): void {
  rejectedFills.set(rejectionKey(sessionId, runId, holeId), body);
}

/** For tests: clears the 'last rejected' table so cases cannot see each other.*/
export function resetFillWorkflowHoleRejectionsForTests(): void {
  rejectedFills.clear();
  preview = undefined;
}

// ------------------------------------------------------------
// The confirmation window's preview (docs/dynamic-workflow/launch.md 'Approval')
// ------------------------------------------------------------
// prepareApproval is synchronous and gets only the input, while the effective script needs a port read (the run's script) to assemble. So
// resolveInput records the assembled copy in a **single slot**, and prepareApproval claims it by (run, hole, body) - the same
// posture as workflow-script-analysis.ts's single-slot memory: the only repetition worth converging is this adjacent pair of calls.

/** One preview in the slot: the effective script, plus the run's model binding table (prepareApproval judges the models the function body names from it).*/
export interface FillPreview {
  effectiveScript: string;
  modelBindings: Record<string, string>;
}

let preview: ({ runId: string; holeId: string; body: string } & FillPreview) | undefined;

/** prepareApproval takes the preview: matching input gets the effective script and binding table, otherwise `undefined` (the window still opens, just without a graph).*/
export function takeFillPreview(
  runId: string,
  holeId: string,
  body: string,
): FillPreview | undefined {
  if (preview === undefined) return undefined;
  if (preview.runId !== runId || preview.holeId !== holeId || preview.body !== body)
    return undefined;
  return { effectiveScript: preview.effectiveScript, modelBindings: preview.modelBindings };
}

// ------------------------------------------------------------
// resolveInput
// ------------------------------------------------------------

/**
 * The one port read in the whole flow: resolves `run_id` + `hole_id` into the `hole` fact block backfilled into the input.
 *
 * The order cannot change: run lookup (absent means `run_not_found`, body-independent) -> is the hole waiting (terminal runs,
 * unknown ids and already-filled all settle here - no confirmation window doomed to fail is opened) -> settle the function body (read the file; an unreadable one names the file)
 * -> compare bytes (`fill_unchanged`) -> backfill the fact block, assemble the preview. **Unconditionally overwrites** any `hole` the model gave: forging is futile.
 *
 * When the port is absent (an unwired host), the function body settles as usual and passes through as-is: the handler returns the 'this session cannot fill' structured failure,
 * and the permission side, unable to read `hole`, asks as usual.
 */
export async function resolveFillWorkflowHoleInput(
  input: unknown,
  context: ToolInputResolutionContext,
): Promise<ToolInputResolutionResult> {
  const parsed = FillWorkflowHoleInputSchema.safeParse(input);
  if (!parsed.success) return { result: true, input };
  const cwd = context.workingDirectory ?? ".";
  const { hole: _forged, ...model } = parsed.data;
  void _forged;
  const port = context.dynamicWorkflowRunPort;
  if (port === undefined) {
    const body = await resolveFillBody(model, cwd);
    if (!body.result) return body;
    return { result: true, input: { ...model, ...body.fields } satisfies FillWorkflowHoleInput };
  }

  const snapshot = await port.getTask(model.run_id);
  if (snapshot === undefined) return runNotFoundFailure(model.run_id);
  const waiting = findWaitingHole(snapshot, model.run_id, model.hole_id);
  if (waiting !== undefined && "result" in waiting) return waiting;

  const body = await resolveFillBody(model, cwd);
  if (!body.result) return body;
  if (model.path !== undefined) {
    const rejected = rejectedFills.get(
      rejectionKey(context.sessionId, model.run_id, model.hole_id),
    );
    if (rejected !== undefined && rejected === body.fields.script) {
      return unchangedFillFailure(body.described ?? model.path, model.run_id, model.hole_id);
    }
  }

  const hole =
    waiting === undefined ? undefined : describeHole(snapshot, waiting, context.sessionId);
  await rememberFillPreview(port, model.run_id, model.hole_id, body.fields.script, snapshot);
  return {
    result: true,
    input: {
      ...model,
      ...body.fields,
      ...(hole === undefined ? {} : { hole }),
    } satisfies FillWorkflowHoleInput,
  };
}

function runNotFoundFailure(runId: string): ToolHandlerFailure {
  const base = workflowRunNotFoundFailure(runId);
  return {
    ...base,
    message: `${base.message} Nothing was filled: \`run_id\` pointed at a run that does not exist — take it from the hole notification or from ListWorkflowRuns.`,
  };
}

/**
 * Whether this hole is what the run is waiting for. All three 'no's return `hole_not_waiting`, the message saying which
 * (docs/dynamic-workflow/launch.md's refusal table): the run is not in flight (stopped points to ResumeWorkflowRun - after resuming,
 * the hole asks again), the id is unknown or not yet reached, or it was already filled. When the snapshot has no `holes` table (old hosts), returns `undefined`:
 * undecidable, handed to the port.
 */
function findWaitingHole(
  snapshot: DynamicWorkflowRunSnapshot,
  runId: string,
  holeId: string,
): DynamicWorkflowRunHole | ToolHandlerFailure | undefined {
  const status = snapshot.runStatus;
  if (status === "stopped") {
    return notWaitingFailure(
      `run ${runId} is stopped (${snapshot.stopReason ?? "unknown reason"}), so nothing is waiting at ${holeId}. Continue it with ResumeWorkflowRun first; the hole will ask again once the script reaches it.`,
    );
  }
  if (status === "completed" || status === "errored") {
    return notWaitingFailure(
      `run ${runId} has already ${status}, so nothing is waiting at ${holeId}.`,
    );
  }
  // This used to pass through to the port: the window opened as usual (`holes` absent, only bare site ids in the window), and the port refused after user approval.
  if (snapshot.liveInThisProcess === false) {
    return notWaitingFailure(
      `run ${runId} is not running in this session's process, so this session cannot reach its engine. Only the session that started it can fill ${holeId}: ask the user to do it there. If that session has exited, the run is interrupted; ResumeWorkflowRun brings the hole back.`,
    );
  }
  const holes = snapshot.holes;
  if (holes === undefined) return undefined;
  const entry = holes.find((hole) => hole.siteId === holeId);
  if (entry === undefined) {
    return notWaitingFailure(
      `run ${runId} is not waiting at ${holeId}: no hole with that id has been reached (unknown id, or the script has not got there yet). GetWorkflowRun lists the holes it is waiting at.`,
    );
  }
  if (entry.state !== "waiting") {
    return notWaitingFailure(
      `hole ${holeId} ("${entry.name}") of run ${runId} is already filled; the branch has resumed with that body. To change what it does, edit the run's draft and use AmendWorkflow.`,
    );
  }
  return entry;
}

function notWaitingFailure(detail: string): ToolHandlerFailure {
  return {
    result: false,
    errorCode: FILL_WORKFLOW_HOLE_ERROR_CODE.HOLE_NOT_WAITING,
    message: `hole_not_waiting: ${detail} Nothing was filled.`,
  };
}

function unchangedFillFailure(
  described: string,
  runId: string,
  holeId: string,
): ToolHandlerFailure {
  return {
    result: false,
    errorCode: FILL_WORKFLOW_HOLE_ERROR_CODE.FILL_UNCHANGED,
    message: `fill_unchanged: ${described} is byte-for-byte the body that was just rejected for hole ${holeId} of run ${runId}, so resubmitting it would fail the same way. Edit the file first (the diagnostics name the lines), then call FillWorkflowHole again with the same \`path\`. Nothing was filled.`,
  };
}

/**
 * The `hole` fact block. `owned_by_this_session` folds into the amend rule's two conditions (started by this session, and not stopped
 * by the user's own hand) - the permission service reads only this bit (docs/dynamic-workflow/launch.md 'Approval').
 */
function describeHole(
  snapshot: DynamicWorkflowRunSnapshot,
  entry: DynamicWorkflowRunHole,
  sessionId: string | undefined,
): FillWorkflowHoleHole {
  const owned =
    sessionId !== undefined &&
    snapshot.parentSessionId !== undefined &&
    snapshot.parentSessionId === sessionId &&
    snapshot.stopReason !== "user";
  return {
    name: entry.name,
    type: entry.type,
    ...(snapshot.scriptPath === undefined ? {} : { draft_path: snapshot.scriptPath }),
    ...(entry.line === undefined ? {} : { line: entry.line }),
    owned_by_this_session: owned,
  };
}

/** The normalized function-body fields (same shape across both sources), plus the file spelling the model side should see.*/
type FillBodyResolution =
  | { result: true; fields: { script: string; path?: string }; described?: string }
  | ToolHandlerFailure;

/**
 * The two sources normalize into the same field set. `path` is read byte for byte (no metadata block stripped: a fill file holds the statements themselves),
 * read in resolveInput, not the handler - the confirmation window must draw the bytes about to be spliced in, and hooks and project rules must match against them.
 */
async function resolveFillBody(
  model: FillWorkflowHoleInput,
  cwd: string,
): Promise<FillBodyResolution> {
  if (model.path !== undefined) {
    const absolute = resolveWorkflowScriptFilePath(cwd, model.path);
    const described = describeWorkflowScriptPath(absolute, cwd);
    try {
      const script = await readFile(absolute, "utf8");
      if (script.length === 0) return fillFileFailure(`${described} is empty`);
      return { result: true, described, fields: { script, path: absolute } };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return fillFileFailure(`${described} could not be read: ${reason}`);
    }
  }
  if (model.script !== undefined) return { result: true, fields: { script: model.script } };
  return {
    result: false,
    errorCode: FILL_WORKFLOW_HOLE_ERROR_CODE.BODY_UNAVAILABLE,
    message: `workflow_fill_body_unavailable: ${FILL_WORKFLOW_HOLE_SOURCE_ERROR}`,
  };
}

function fillFileFailure(detail: string): ToolHandlerFailure {
  return {
    result: false,
    errorCode: FILL_WORKFLOW_HOLE_ERROR_CODE.FILL_FILE,
    message: `workflow_fill_file_unreadable: ${detail}. Pass \`path\` for the fill file a previous result named, or submit the body inline as \`script\`. Nothing was filled.`,
  };
}

/** Assembles the effective script once into the slot (an unreadable run script or an impossible splice only means no preview, never a failure).*/
async function rememberFillPreview(
  port: DynamicWorkflowRunPort,
  runId: string,
  holeId: string,
  body: string,
  snapshot: DynamicWorkflowRunSnapshot,
): Promise<void> {
  preview = undefined;
  if (typeof port.getScript !== "function") return;
  let stored: string | undefined;
  try {
    stored = await port.getScript(runId);
  } catch {
    return;
  }
  if (stored === undefined || stored.length === 0) return;
  const effectiveScript = spliceHoleBodyPreview(stored, holeId, body);
  if (effectiveScript === undefined) return;
  // A missing binding table means the run never named a model (the snapshot's `modelBindings` is present only when one was named).
  preview = { runId, holeId, body, effectiveScript, modelBindings: snapshot.modelBindings ?? {} };
}
