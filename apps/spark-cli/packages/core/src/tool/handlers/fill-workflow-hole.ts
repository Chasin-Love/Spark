// ============================================================
// FillWorkflowHole Tool Handler
// ============================================================
// docs/dynamic-workflow/launch.md 'The `FillWorkflowHole` tool'; engine side see
// apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md「Holes」。
//
// A running run that reaches a hole parks that branch and emits a hole notification; this tool is where the model returns the code. It **starts
// nothing**: the splice, compile, site stability check, engine release and draft rewrite all live port-side (`port.fillHole`); here
// are the four things a handler should do - write the inline function body into the fill file first (**before** the compile result is read back), call the port,
// anchor diagnostics to the file they landed in, and on success mint display from the effective script (CreateWorkflow's projection path).
// Everything before confirmation (run / hole / ownership / function-body bytes) lives in fill-workflow-hole-resolve.ts.

import path from "node:path";
import {
  FILL_WORKFLOW_HOLE_TOOL_NAME,
  FillWorkflowHoleInputJsonSchema,
  FillWorkflowHoleInputSchema,
  FillWorkflowHoleOutputJsonSchema,
  FillWorkflowHoleOutputSchema,
  SAVED_WORKFLOW_FILE_EXTENSION,
  type CreateWorkflowDiagnostic,
  type CreateWorkflowOutput,
  type DynamicWorkflowRunFillHoleDiagnostic,
  type DynamicWorkflowRunPort,
  type FillWorkflowHoleInput,
  type ModelMessageContent,
} from "@spark/contracts";
import type {
  ToolApprovalGate,
  ToolEntry,
  ToolExecutionContext,
  ToolHandler,
  ToolHandlerFailure,
} from "../types.js";
import { resolveTraceContext } from "./create-workflow.js";
import { FILL_WORKFLOW_HOLE_TOOL_DESCRIPTION } from "./fill-workflow-hole-description.js";
import {
  FILL_WORKFLOW_HOLE_ERROR_CODE,
  rememberRejectedFill,
  resolveFillWorkflowHoleInput,
  takeFillPreview,
  validateFillWorkflowHoleSource,
} from "./fill-workflow-hole-resolve.js";
import { boundGraphOfAnalysis, displayOfAnalysis } from "./workflow-analysis-display.js";
import { recordAuthoredWorkflowDraft } from "./workflow-draft-read-state.js";
import { workflowDraftSlug, writeWorkflowDraft } from "./workflow-drafts.js";
import { workflowRunNotFoundFailure } from "./workflow-run-introspection.js";
import { analyzeScript } from "./workflow-script-analysis.js";
import { allScriptModelsBound } from "./workflow-script-models.js";
import { describeWorkflowScriptPath } from "./workflow-script-path.js";
import { requireDynamicWorkflowSkill } from "./workflow-skill-gate.js";

export { FILL_WORKFLOW_HOLE_ERROR_CODE } from "./fill-workflow-hole-resolve.js";

const FILL_WORKFLOW_HOLE_TIMEOUT_MS = 15_000;
const FILL_WORKFLOW_HOLE_MODEL_BYTES = 24_000;

/**
 * 'This session cannot fill the hole'. Port absent (journal unavailable -> the run service is never constructed) and method absent (old hosts)
 * return the same failure: to the model it is one thing. Never silently succeed - that would strand a script at the hole forever.
 */
function fillUnavailableFailure(): ToolHandlerFailure {
  return {
    result: false,
    errorCode: FILL_WORKFLOW_HOLE_ERROR_CODE.FILL_UNAVAILABLE,
    message:
      "workflow_fill_unavailable: this session cannot fill workflow holes — workflow execution is not available here. This is a capability gap, not a bad hole id.",
  };
}

/** The port's non-diagnostic refusals -> each gets a stable error code; the message comes from the port verbatim (it already states the model's next step).*/
function fillRefusalFor(reason: string, message: string, runId: string): ToolHandlerFailure {
  switch (reason) {
    case "run_not_found":
      return workflowRunNotFoundFailure(runId);
    case "hole_not_waiting":
      return {
        result: false,
        errorCode: FILL_WORKFLOW_HOLE_ERROR_CODE.HOLE_NOT_WAITING,
        message: `hole_not_waiting: ${message}`,
      };
    case "fill_ids_unstable":
      // A host fault, not the model's: the hole keeps waiting and the function body needs no change.
      return {
        result: false,
        errorCode: FILL_WORKFLOW_HOLE_ERROR_CODE.IDS_UNSTABLE,
        message: `fill_ids_unstable: ${message} This is a host fault, not a problem with your body: the hole is still waiting. Report it to the user rather than rewriting the body.`,
      };
    default:
      return {
        result: false,
        errorCode: FILL_WORKFLOW_HOLE_ERROR_CODE.HOLE_NOT_WAITING,
        message: `workflow_fill_refused: ${message} (reason: ${reason})`,
      };
  }
}

/** The fill file's model-facing identity: freshly written for an inline submission ('saved at'), or given by the model itself ('The fill file is').*/
interface FillFileLocation {
  kind: "draft" | "path";
  described: string;
}

/**
 * An inline function body's fill file: `<slug>.<hole-slug>.dwf.ts` (docs/dynamic-workflow/launch.md 'The fill file').
 * `<slug>` is the run draft's stem (the draft filename minus extension), or the run name when the run recorded no draft; `<hole-slug>` is
 * the hole name through the same minting rule. Same-name suffixes `-2`, `-3`... are writeWorkflowDraft's job: one inline resubmission mints a new file,
 * never overwriting behind the model's back. An unwritable one returns `undefined` (best effort, same rule as drafts).
 */
async function writeFillFile(
  parsed: FillWorkflowHoleInput,
  body: string,
  port: DynamicWorkflowRunPort,
  cwd: string | undefined,
): Promise<string | undefined> {
  const draftPath = parsed.hole?.draft_path;
  let runSlug: string;
  if (draftPath !== undefined) {
    runSlug = path.basename(draftPath, SAVED_WORKFLOW_FILE_EXTENSION);
  } else {
    const snapshot = await port.getTask(parsed.run_id).catch(() => undefined);
    runSlug = workflowDraftSlug(snapshot?.name ?? snapshot?.description ?? "workflow");
  }
  const holeSlug = workflowDraftSlug(parsed.hole?.name ?? parsed.hole_id);
  const written = await writeWorkflowDraft({ cwd, name: `${runSlug}.${holeSlug}`, source: body });
  return written?.path;
}

/**
 * The diagnostic line: `{path}:L{line}:C{column} {message}`, anchored to **the file it landed in** - ones inside the function body (`inFill`) by the fill
 * file's lines, ones outside (e.g. 9005's other occurrence in the parent script) by the run draft's lines and path, because that is the code it points at.
 * With no anchorable file, falls back to `L:C`.
 */
function formatFillDiagnosticLines(
  diagnostics: readonly DynamicWorkflowRunFillHoleDiagnostic[],
  fillFile: string | undefined,
  draftFile: string | undefined,
): string[] {
  return diagnostics.map((diagnostic) => {
    const anchor = diagnostic.inFill ? fillFile : draftFile;
    const where = `L${diagnostic.line}:C${diagnostic.column}`;
    return `${anchor === undefined ? where : `${anchor}:${where}`} ${diagnostic.message}`;
  });
}

/**
 * The `fill` block in the output: the fill row's only source for naming itself (docs/dynamic-workflow/presentation.md 'The fill row').
 * The transcript stores only the model's own input, and resolveInput's backfilled `hole` never reaches the row, so the name must travel with the output;
 * with `hole` absent (a port stub, a caller bypassing normalization), it falls back to the site id, so the row at least has an id to write.
 */
function fillBlock(parsed: FillWorkflowHoleInput): NonNullable<CreateWorkflowOutput["fill"]> {
  const hole = parsed.hole;
  return {
    siteId: parsed.hole_id,
    name: hole?.name ?? parsed.hole_id,
    ...(hole?.draft_path === undefined ? {} : { draftPath: hole.draft_path }),
    ...(hole?.line === undefined ? {} : { line: hole.line }),
  };
}

function compileFailureResponse(
  parsed: FillWorkflowHoleInput,
  diagnostics: readonly DynamicWorkflowRunFillHoleDiagnostic[],
  fillFile: FillFileLocation | undefined,
  cwd: string | undefined,
): string {
  const lead =
    fillFile === undefined
      ? "The fill could not be saved to a file; fix the body below and resubmit it inline."
      : fillFile.kind === "draft"
        ? `The fill is saved at ${fillFile.described}. Edit that file in place and resubmit with \`path\`; do not paste it inline again.`
        : `The fill file is ${fillFile.described}. Edit that file in place and resubmit with \`path\`.`;
  const draftFile =
    parsed.hole?.draft_path === undefined
      ? undefined
      : describeWorkflowScriptPath(parsed.hole.draft_path, cwd ?? "");
  // A diagnostic landing outside the function body points at the run's **recorded** script: this tool cannot change it, and editing the draft on disk does not count
  // (first live observation 2026-09-28: the main agent fixed the draft and resubmitted, got a verbatim-identical diagnostic, and only then guessed AmendWorkflow).
  // So the way out is spelled out here, saving that round of guessing.
  const outsideFill = diagnostics.some((diagnostic) => diagnostic.inFill !== true);
  const recordedScriptNote = outsideFill
    ? `The lines outside the fill are in the run's recorded script${draftFile === undefined ? "" : ` (${draftFile} as the run launched it)`}: this tool cannot change them, and editing the draft on disk does not change what the fill is compiled into. Fix them with AmendWorkflow (pass the corrected script, or its \`path\`); the revised run will reach the hole and ask again.`
    : undefined;
  return [
    lead,
    "The effective script does not compile:",
    ...formatFillDiagnosticLines(diagnostics, fillFile?.described, draftFile),
    ...(recordedScriptNote === undefined ? [] : [recordedScriptNote]),
    "",
    `NOTE: Nothing was spliced or journaled — hole ${parsed.hole_id} of run ${parsed.run_id} is still waiting for its body.`,
  ].join("\n");
}

const fillWorkflowHoleHandler: ToolHandler = async (input, context: ToolExecutionContext) => {
  const parsed = FillWorkflowHoleInputSchema.parse(input) as FillWorkflowHoleInput;
  const port = context.dynamicWorkflowRunPort;
  if (port === undefined || typeof port.fillHole !== "function") return fillUnavailableFailure();
  // resolveInput always settles the function body into `script` (`path` read into bytes); still missing here can only mean a caller bypassing normalization.
  const body = parsed.script;
  if (body === undefined) {
    return {
      result: false,
      errorCode: FILL_WORKFLOW_HOLE_ERROR_CODE.BODY_UNAVAILABLE,
      message:
        "workflow_fill_body_unavailable: the call reached the handler without a resolved body. Pass `script` or `path`. Nothing was filled.",
    } satisfies ToolHandlerFailure;
  }
  const cwd = context.workingDirectory;

  // The inline function body persists **first**, then the compile result is read (docs/dynamic-workflow/launch.md 'The fill file'): an uncompilable
  // function body goes nowhere else, and here is its only certain passage. A `path` submission mints nothing - that file already is the working copy.
  let fillFile: FillFileLocation | undefined;
  if (parsed.path === undefined) {
    const written = await writeFillFile(parsed, body, port, cwd);
    if (written !== undefined) {
      fillFile = { kind: "draft", described: describeWorkflowScriptPath(written, cwd ?? "") };
      // These bytes are the model's `script` this time: recorded as a file it wrote, the next Edit needs no prior Read.
      await recordAuthoredWorkflowDraft(context, {
        path: written,
        source: body,
        toolName: "FillWorkflowHole",
      });
    }
  } else {
    fillFile = { kind: "path", described: describeWorkflowScriptPath(parsed.path, cwd ?? "") };
  }

  const result = await port.fillHole({
    runId: parsed.run_id,
    holeId: parsed.hole_id,
    body,
    parentSessionId: context.sessionId,
    toolCallId: context.toolCallId,
    trace: resolveTraceContext(context),
  });

  if (!result.ok) {
    if (result.reason !== "compile_failed") {
      return fillRefusalFor(result.reason, result.message, parsed.run_id);
    }
    // Record these rejected bytes: the same copy coming back via `path` means the user forgot to edit (`fill_unchanged`).
    rememberRejectedFill(context.sessionId, parsed.run_id, parsed.hole_id, body);
    const diagnostics = result.diagnostics ?? [];
    return {
      fill: fillBlock(parsed),
      diagnostics: diagnostics.map(
        (diagnostic): CreateWorkflowDiagnostic => ({
          code: diagnostic.code,
          column: diagnostic.column,
          line: diagnostic.line,
          message: diagnostic.message,
        }),
      ),
      ok: false,
      response: compileFailureResponse(parsed, diagnostics, fillFile, cwd),
    } satisfies CreateWorkflowOutput;
  }

  // Success: display is minted from the **effective script** the port handed back (the copy with the function body spliced in, already persisted), through CreateWorkflow's
  // projection path, and the run card takes the newest display under its run id (docs/dynamic-workflow/presentation.md 'Holes on the timeline').
  const analysis = analyzeScript(result.scriptText);
  const causalityGraph = boundGraphOfAnalysis(analysis);
  const holeName = parsed.hole?.name ?? parsed.hole_id;
  const phases =
    result.phasesAdded.length === 0
      ? "It added no phases."
      : `It added the phase${result.phasesAdded.length === 1 ? "" : "s"} ${result.phasesAdded.join(", ")}.`;
  const draft =
    result.scriptPath === undefined
      ? "The run has no draft file, so a later revision must pass the whole script to AmendWorkflow."
      : `The run's draft ${describeWorkflowScriptPath(result.scriptPath, cwd ?? "")} now holds the effective script: edit that file and pass \`path\` to AmendWorkflow for any later revision.`;
  return {
    fill: fillBlock(parsed),
    diagnostics: [],
    ok: true,
    response: `The fill joined run ${parsed.run_id} at hole "${holeName}" (${parsed.hole_id}); the branch parked there has resumed and the run keeps going in the background. ${phases} ${draft} Do not wait for the run or poll it with TaskOutput; you will be notified when it completes.`,
    ...(causalityGraph === undefined ? {} : { causalityGraph }),
  } satisfies CreateWorkflowOutput;
};

/**
 * The confirmation window preview: the effective script's graph (the copy resolveInput assembled and recorded in the slot). When it cannot be assembled, the window still opens, just without a graph;
 * when the effective script does not compile, or names a model outside the run's binding table, it passes through to the handler - the port returns diagnostics (9011 for the latter),
 * and a window doomed to be void is meaningless (same rule as AmendWorkflow and CreateWorkflow).
 */
function prepareFillWorkflowHoleApproval(input: unknown): ToolApprovalGate {
  const parsed = FillWorkflowHoleInputSchema.safeParse(input);
  if (!parsed.success || parsed.data.script === undefined) return { gate: "ask" };
  const preview = takeFillPreview(parsed.data.run_id, parsed.data.hole_id, parsed.data.script);
  if (preview === undefined) return { gate: "ask" };
  const analysis = analyzeScript(preview.effectiveScript);
  if (!analysis.ok || !allScriptModelsBound(analysis, preview.modelBindings)) {
    return { gate: "proceed" };
  }
  const display = displayOfAnalysis(analysis, FILL_WORKFLOW_HOLE_TOOL_NAME);
  return { gate: "ask", ...(display ? { display } : {}) };
}

export const fillWorkflowHoleToolEntry: ToolEntry = {
  capability:
    "Supply the body of a hole a running dynamic-workflow run is waiting at, so the parked branch resumes",
  metadata: {
    shouldDefer: true,
    name: FILL_WORKFLOW_HOLE_TOOL_NAME,
    description: FILL_WORKFLOW_HOLE_TOOL_DESCRIPTION,
    readOnly: false,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: FILL_WORKFLOW_HOLE_TIMEOUT_MS,
    maxOutputBytes: FILL_WORKFLOW_HOLE_MODEL_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: true,
  },
  handler: fillWorkflowHoleHandler,
  // Exactly one function-body source, binding only on model input (after normalization, `script` and `path` coexisting is a legal execution state).
  validateInput: (input) => validateFillWorkflowHoleSource(input),
  resolveInput: async (input, context) => {
    // The skill gate precedes run resolution: filling is always writing a script.
    const refused = requireDynamicWorkflowSkill(context, FILL_WORKFLOW_HOLE_TOOL_NAME);
    if (refused) return refused;
    return resolveFillWorkflowHoleInput(input, context);
  },
  prepareApproval: prepareFillWorkflowHoleApproval,
  inputSchema: FillWorkflowHoleInputJsonSchema,
  outputSchema: FillWorkflowHoleOutputJsonSchema,
  runtimeInputSchema: FillWorkflowHoleInputSchema,
  runtimeOutputSchema: FillWorkflowHoleOutputSchema,
  formatModelContent: formatFillWorkflowHoleModelContent,
  permission: {
    permission: "createWorkflow",
    reason:
      "fillWorkflowHole.runConfirmation: user must confirm the body that joins the running script",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: true,
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
    // The same gate as CreateWorkflow / AmendWorkflow (alwaysAsk); this session's own runs pass by the permission service's owner
    // rule in the always-ask branch (docs/dynamic-workflow/launch.md 'Approval').
    alwaysAsk: true,
    askOptions: { allowAlways: "session" },
  },
  resultBudget: {
    maxInlineBytes: FILL_WORKFLOW_HOLE_MODEL_BYTES,
    maxModelBytes: FILL_WORKFLOW_HOLE_MODEL_BYTES,
    strategy: "truncate",
    preview: { maxBytes: FILL_WORKFLOW_HOLE_MODEL_BYTES, direction: "head" },
  },
  timeout: {
    defaultMs: FILL_WORKFLOW_HOLE_TIMEOUT_MS,
    maxMs: FILL_WORKFLOW_HOLE_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: false,
    cleanup: "none",
    userVisibleMessage:
      "FillWorkflowHole compiles the effective script synchronously and cannot be cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

function formatFillWorkflowHoleModelContent(output: unknown): ModelMessageContent {
  const parsed = FillWorkflowHoleOutputSchema.safeParse(output);
  if (!parsed.success) return "FillWorkflowHole returned an invalid result.";
  return parsed.data.response;
}
