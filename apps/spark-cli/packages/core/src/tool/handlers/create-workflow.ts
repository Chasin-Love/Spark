// ============================================================
// CreateWorkflow Tool Handler
// ============================================================
// Typechecks a dynamic-workflow script against the facade, and — once the user has
// confirmed at the gate — starts the run in the background through
// `DynamicWorkflowRunPort`.
//
// Two paths, decided by whether the port is injected:
//   1. Port present (production wiring): clean compile + Allow -> port.submit -> output
//      {status:"backgrounded", backgroundTaskId: runId}, the result returning to the main agent through the background notification pipeline.
//   2. Port absent (unwired host, unit tests): the pre-wiring placeholder behavior holds - only diagnostics and the causal graph come back, nothing executes.
//
// The bad-script path is port-independent and wholly unchanged: `prepareApproval` trims the popup, the handler returns diagnostics directly,
// starting nothing, creating no run (having the user approve uncompilable code would only interrupt the agent's own
// fix-and-retry loop with a decision that has no effect).

import {
  CreateWorkflowInputJsonSchema,
  CreateWorkflowInputSchema,
  CreateWorkflowOutputJsonSchema,
  CreateWorkflowOutputSchema,
  type CreateWorkflowInput,
  type CreateWorkflowOutput,
  type ModelMessageContent,
  type TraceContext,
  createWorkflowPhaseAlongside,
  createWorkflowPhaseNames,
} from "@spark/contracts";
import type {
  ToolApprovalGate,
  ToolEntry,
  ToolExecutionContext,
  ToolHandler,
} from "../types.js";
import { CREATE_WORKFLOW_TOOL_DESCRIPTION } from "./create-workflow-description.js";
import {
  CREATE_WORKFLOW_FAILURE_CODE,
  resolveCreateWorkflowInput,
  validateCreateWorkflowSource,
} from "./create-workflow-source.js";
import {
  describeWorkflowSubagentModel,
  parseWorkflowSubagentModel,
} from "./model-reference.js";
import { boundGraphOfAnalysis, displayOfAnalysis } from "./workflow-analysis-display.js";
import { recordAuthoredWorkflowDraft } from "./workflow-draft-read-state.js";
import { resolveWorkflowDraftName, writeWorkflowDraft } from "./workflow-drafts.js";
import {
  formatWorkflowDiagnosticLines,
  workflowLaunchedScriptSentence,
  workflowSavedDraftNote,
  workflowScriptFileNote,
  type WorkflowScriptLocation,
} from "./workflow-script-notes.js";
import { analyzeScript } from "./workflow-script-analysis.js";
import { describeWorkflowScriptPath } from "./workflow-script-path.js";
import { createWorkflowNeedsSkill, requireDynamicWorkflowSkill } from "./workflow-skill-gate.js";
import {
  allScriptModelsBound,
  describeScriptModelBindings,
  readScriptModelBindings,
  scriptModelSelections,
  unresolvedScriptModelDiagnostics,
  withScriptModelBindingsResolved,
} from "./workflow-script-models.js";
import {
  applyWorkflowSettingsAdjustments,
  describeWorkflowRunSettings,
  readAppliedWorkflowSettings,
  withWorkflowAdjustableSettings,
} from "./workflow-settings-adjustment.js";

const CREATE_WORKFLOW_TOOL_NAME = "CreateWorkflow";
const CREATE_WORKFLOW_TIMEOUT_MS = 15_000;
const CREATE_WORKFLOW_MODEL_BYTES = 24_000;

// The 'not executed' NOTE splits by path into two sentences, each saying only what is true for its path. The old single-constant wording
// (PLACEHOLDER_HINT) made both assertions lies once the engine was wired: it said the execution model was still in development and that this tool only
// typechecks, while a clean script + port present had long started a real background run. The copy's only reader is the model, and the price of lying is
// from it, the model abandons the submission or submits twice.
export const DIAGNOSTICS_NOT_EXECUTED_NOTE =
  "NOTE: The workflow was NOT executed — fix the errors above and resubmit.";
export const EXECUTION_UNAVAILABLE_NOTE =
  "NOTE: The workflow was NOT executed — workflow execution is not available in this session, so the script was only typechecked.";

const createWorkflowHandler: ToolHandler = async (input, context) => {
  // Reaching here, the input has passed resolveInput's normalization: `script` is necessarily present, and both sources are fully congruent here.
  // `saved` is only provenance (the run label fallback and argument persistence read it); execution reads not one byte of it - so
  // a hook rewriting `saved` after normalization is **deliberately inert**: it cannot change what will run.
  const parsed = CreateWorkflowInputSchema.parse(input) as CreateWorkflowInput;
  const script = parsed.script;
  if (script === undefined) {
    // Unreachable: validateInput already blocked 'neither given', and resolveInput fills saved into script.
    // If it truly happens, someone bypassed the executor's lifecycle; saying so beats silently running an empty script.
    throw new Error("CreateWorkflow handler received input without a resolved script");
  }
  const saved = parsed.saved;
  const cwd = context.workingDirectory;

  const analysis = analyzeScript(script);
  // The models the script names (docs/dynamic-workflow/launch.md 'Models the script names'): `resolveInput` already wrote the
  // resolvable ones into `model_bindings`; an unbound name reports here as 9011 - the same path as a compile error, and what changes is the script.
  const modelBindings = readScriptModelBindings(parsed);
  const modelDiagnostics = analysis.ok
    ? unresolvedScriptModelDiagnostics(analysis, modelBindings, context.modelCatalogPort)
    : [];
  const diagnostics = [...analysis.diagnostics, ...modelDiagnostics];
  const ok = analysis.ok && modelDiagnostics.length === 0;
  // The confirmation window and the persisted output read the same static analysis: no model call in between rewrites names.
  const causalityGraph = boundGraphOfAnalysis(analysis);

  // An inline script's working copy **persists whatever the compile outcome**:
  // an uncompilable script never reaches the confirmation window, the handler is its only certain passage, and not writing would mean 'the one script
  // that needs editing has no file'. The analysis runs first only for naming: with no `name`, the filename takes the first stage name, and stage names
  // live on the graph. The saved source's copy was already written in resolveInput; the `path` source writes nothing.
  const inlineDraft =
    saved === undefined && parsed.path === undefined
      ? await writeWorkflowDraft({
          cwd,
          name: resolveWorkflowDraftName(parsed.name, causalityGraph),
          source: script,
        })
      : undefined;
  // This draft's bytes are the model's `script` this time: recorded as a file it wrote, the next Edit needs no prior Read.
  if (inlineDraft !== undefined) {
    await recordAuthoredWorkflowDraft(context, {
      path: inlineDraft.path,
      source: script,
      toolName: "CreateWorkflow",
    });
  }
  const location = describeScriptLocation(parsed, inlineDraft?.path, cwd);

  if (!ok) {
    return {
      diagnostics,
      ok,
      response: [
        // A saved definition failing to compile is **its** problem, not this call's input problem; without naming the file, the model
        // would think it just wrote something wrong and retry as-is.
        saved === undefined
          ? "The workflow script has errors:"
          : `The saved workflow '${saved.name}'${saved.path === undefined ? "" : ` (${saved.path})`} has errors:`,
        // With a file, report by **file lines** (line numbers must paste straight into an `Edit`); the `diagnostics` array in the output
        // keeps body lines unchanged - the transcript surface draws the body.
        ...formatWorkflowDiagnosticLines(diagnostics, location),
        "",
        diagnosticsNote(parsed, location, cwd),
      ].join("\n"),
      ...(causalityGraph === undefined ? {} : { causalityGraph }),
    } satisfies CreateWorkflowOutput;
  }

  const port = context.dynamicWorkflowRunPort;
  if (port === undefined) {
    // An unwired host: keep the placeholder semantics. Deliberately not degraded into 'pretend it started' - the model would then wait for a notification that never comes.
    return {
      diagnostics,
      ok,
      response: `The workflow script compiled cleanly.\n\n${EXECUTION_UNAVAILABLE_NOTE}`,
      ...(causalityGraph === undefined ? {} : { causalityGraph }),
    } satisfies CreateWorkflowOutput;
  }

  // What the run records is always the **absolute path**: it is part of the run identity, while the session's working directory changes. The model-facing spelling
  // is `location.described`'s job (another spelling of the same absolute path, not another source).
  const scriptPath = resolveSubmittedScriptPath(parsed, inlineDraft?.path);

  // A submission failure (corrupted compile artifact, journal unavailable) bubbles up into a tool-call failure: never swallowed into a success output carrying
  // backgroundTaskId - that would send the background tracker polling a nonexistent run.
  const submitted = await port.submit(
    {
      scriptText: script,
      cwd: context.workingDirectory,
      // The optional display name lands all the way in dwf_run.name (submit -> EngineConfig -> createRun); it cannot stay only on the
      // tool-line and task-title fallback chain - or runs enumerated across sessions would be bare runIds.
      ...(parsed.name === undefined ? {} : { name: parsed.name }),
      // Arguments travel the exact same metadata path as name / scriptText / cwd: submit -> EngineConfig ->
      // createRun writes dwf_run.args_json -> sandbox injection. An inline run has no arguments; the field is absent wholesale,
      // and the sandbox reads absence as `{}` (invariant 7: `args` is always defined).
      // The two sources land in different places: `saved`'s in `saved.args`, `path`'s in the top-level `args` (that is how the model
      // writes it), and the two can never coexist (`validateInput` binds `args` to `path`).
      ...(() => {
        const args = parsed.args ?? saved?.args;
        return args === undefined ? {} : { args };
      })(),
      parentSessionId: context.sessionId,
      toolCallId: context.toolCallId,
      // The declared-stage table travels with the submission into run-launched, and the sidebar mini-track draws sites from it. The 'also running' table shares its
      // source and row: subscripts point at the same table, and computing them separately would misalign.
      ...(() => {
        const phaseNames = createWorkflowPhaseNames(causalityGraph);
        if (phaseNames === undefined) return {};
        const phaseAlongside = createWorkflowPhaseAlongside(causalityGraph);
        return { phaseNames, ...(phaseAlongside === undefined ? {} : { phaseAlongside }) };
      })(),
      // The concurrency cap was already floored to at least 1 in resolveInput (the confirmation window shows the value about to take effect), with no upper limit;
      // absent means the default concurrency, so no hollow key is made.
      ...(parsed.max_concurrency === undefined ? {} : { maxConcurrency: parsed.max_concurrency }),
      // The subagent model was likewise already resolved into canonical form in resolveInput (an unresolvable call never reaches here),
      // so this only splits that string back into a structured selection. Absent means inheriting the session model, no hollow key - the port reads
      // 'field present = this run explicitly chose a model' from it.
      ...(() => {
        const subagentModel = parseWorkflowSubagentModel(parsed.subagent_model);
        return subagentModel === undefined ? {} : { subagentModel };
      })(),
      // The models the script names take the same path as the subagent model: already resolved into canonical form, here only split back into structured choices. With no model
      // named, the whole key is absent.
      ...(() => {
        const selections = scriptModelSelections(modelBindings);
        return selections === undefined ? {} : { modelBindings: selections };
      })(),
      // The script's home travels with the submission into `run-launched`, and the terminal notification and `GetWorkflowRun` read it back from there. When the draft cannot be written, the field is absent wholesale:
      // the port reads 'field present = this run has an editable file' from it, and an undefined would turn that sentence into a lie.
      ...(scriptPath === undefined ? {} : { scriptPath }),
      trace: resolveTraceContext(context),
    },
    { signal: context.abortSignal },
  );

  const { runId } = submitted;
  const defaultConcurrency = port.defaultConcurrency?.();
  // Adjustments in the confirmation window (docs/dynamic-workflow/launch.md 'Adjusting the settings in the window'): the input by now
  // holds the adjusted values, but the model's tool_use block still keeps the copy it passed, so the result must state the adjustment first.
  const settingsSentences = describeWorkflowRunSettings({
    applied: readAppliedWorkflowSettings(context.inputAdjustments),
    defaultConcurrency,
    describeLimit: () =>
      describeWorkflowConcurrencyLimit(parsed.max_concurrency, defaultConcurrency),
    describeModel: () => describeWorkflowSubagentModel(parsed.subagent_model),
    describeScriptModels: () => describeScriptModelBindings(modelBindings),
  });

  return {
    diagnostics,
    ok,
    // The copy follows backgrounded Bash (bash-model-content.ts): give the id, say it is still running,
    // state clearly that the result comes back as a notification. The placeholder hint must disappear on this path.
    // Having received the backgrounded output, the model would immediately block on TaskOutput,
    // turning an async run into a synchronous wait - the copy must explicitly discourage default polling (when the user explicitly asks to wait,
    // TaskOutput remains usable; only the default guidance changes here, not tool semantics).
    response: `The workflow script compiled cleanly and the run started in the background with ID: ${runId}. It is still running — you will be notified with the final output when it completes. Do not wait for it or poll it with TaskOutput; continue with other work unless the user asked you to wait.${settingsSentences}${location === undefined ? "" : workflowLaunchedScriptSentence(location)}`,
    status: "backgrounded",
    backgroundTaskId: runId,
    ...(causalityGraph === undefined ? {} : { causalityGraph }),
  } satisfies CreateWorkflowOutput;
};

/**
 * Which file this run's script is (absolute path, entering the journal with the submission): the `path` source is that very file,
 * the `saved` source is the freshly written copy, and inline is the freshly written draft. All three may be absent (draft unwritable).
 */
function resolveSubmittedScriptPath(
  parsed: CreateWorkflowInput,
  inlineDraft: string | undefined,
): string | undefined {
  if (parsed.path !== undefined) return parsed.path;
  if (parsed.saved !== undefined) return parsed.saved.draft;
  return inlineDraft;
}

/** The script file's model-facing identity; absent when there is no file (draft unwritable), the copy falling back to the old set.*/
function describeScriptLocation(
  parsed: CreateWorkflowInput,
  inlineDraft: string | undefined,
  cwd: string,
): WorkflowScriptLocation | undefined {
  const absolute = resolveSubmittedScriptPath(parsed, inlineDraft);
  if (absolute === undefined) return undefined;
  return {
    // The `path` source's file was given by the model itself, not just written by the tool - hence the different verb.
    kind: parsed.path === undefined ? "draft" : "path",
    described: describeWorkflowScriptPath(absolute, cwd),
    lineOffset: parsed.script_line_offset ?? 0,
  };
}

/**
 * The NOTE when compilation fails. Three cases: the saved source names the definition it was copied from, the rest with a file name that file,
 * and file-less keeps the pre-change old wording (on that path the model truly can only submit inline once more).
 */
function diagnosticsNote(
  parsed: CreateWorkflowInput,
  location: WorkflowScriptLocation | undefined,
  cwd: string,
): string {
  const saved = parsed.saved;
  if (location === undefined) {
    return saved === undefined
      ? DIAGNOSTICS_NOT_EXECUTED_NOTE
      : "NOTE: The workflow was NOT executed — the saved file needs fixing (edit it, or save a corrected version).";
  }
  if (saved !== undefined) {
    return workflowSavedDraftNote({
      savedName: saved.name,
      // The definition itself is also given in the model-facing spelling: should it edit the definition next, it goes through `SaveWorkflow`, but reading an
      // absolute path while every other path is workspace-relative would make it look like something on another machine.
      savedPath:
        saved.path === undefined
          ? location.described
          : describeWorkflowScriptPath(saved.path, cwd),
      draft: location.described,
    });
  }
  return workflowScriptFileNote(location);
}

/**
 * One sentence in the result copy about the effective concurrency cap (shared by `AmendWorkflow`). **Appears only when a cap was set**: a run at the
 * default concurrency has nothing to say, and an extra 'at most N' would only make the model think it set something.
 *
 * When exactly equal to the default concurrency, note '(default)': the number the model asked for happens to equal the default, and only spelled out does it learn this run is the same as unset
 * and not a self-chosen bound to later restate or 'correct'.
 */
export function describeWorkflowConcurrencyLimit(
  limit: number | undefined,
  defaultConcurrency: number | undefined,
): string {
  if (limit === undefined) return "";
  const subject = limit === 1 ? "1 subagent runs" : `${limit} subagents run`;
  return ` At most ${subject} at once${limit === defaultConcurrency ? " (the default)" : ""}.`;
}

/**
 * The port contract requires `trace` non-optional, while `context.traceContext` is optional, so it is synthesized from discrete fields.
 */
export function resolveTraceContext(context: ToolExecutionContext): TraceContext {
  return (
    context.traceContext ??
    ({
      traceId: context.traceId,
      spanId: context.spanId,
      parentSpanId: context.parentSpanId,
      sessionId: context.sessionId,
      turnId: context.turnId,
    } as TraceContext)
  );
}

/**
 * Judges whether 'running this script' is worth interrupting the user for, and builds the preview the confirmation window renders.
 *
 * **One piece of code for both sources**: by here the input was normalized by `resolveInput`, and `script` is necessarily present,
 * so this neither knows nor needs to know whether the script was written inline or read from disk. A saved run's confirmation window is therefore byte-for-byte
 * congruent with an inline one's - exactly what the test 'the same script through both paths produces identical display' pins down.
 *
 * Two failure shapes pass straight to the handler with no window: input violating the schema, and uncompilable. Having the user approve
 * uncompilable code would only interrupt the agent's own fix-and-retry loop with a decision that produces no effect. (A resolution failure
 * settled even earlier in `resolveInput` and never reaches here.)
 */
function prepareCreateWorkflowApproval(input: unknown): ToolApprovalGate {
  const parsed = CreateWorkflowInputSchema.safeParse(input);
  if (!parsed.success || parsed.data.script === undefined) return { gate: "proceed" };

  const analysis = analyzeScript(parsed.data.script);
  if (!analysis.ok) return { gate: "proceed" };
  // A script-named model has no binding (not in the catalog): same posture as uncompilable - no window, let the handler report 9011.
  if (!allScriptModelsBound(analysis, readScriptModelBindings(parsed.data))) {
    return { gate: "proceed" };
  }

  // The popup carries its own title with the graph as the body; display and a direct launch's start-turn metadata share one constructor.
  const display = displayOfAnalysis(analysis);
  return { gate: "ask", ...(display ? { display } : {}) };
}

export const createWorkflowToolEntry: ToolEntry = {
  capability:
    "Typecheck a dynamic-workflow TypeScript script against the facade and, once confirmed, start the run in the background",
  metadata: {
    shouldDefer: true,
    name: CREATE_WORKFLOW_TOOL_NAME,
    description: CREATE_WORKFLOW_TOOL_DESCRIPTION,
    // Once the engine is wired, this call starts an execution child process and several actor sessions; the read-only declaration flips with the execution semantics.
    readOnly: false,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: CREATE_WORKFLOW_TIMEOUT_MS,
    maxOutputBytes: CREATE_WORKFLOW_MODEL_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: true,
  },
  handler: createWorkflowHandler,
  // The source XOR binds only on model input (after normalization, both coexisting is a legal execution state), so it lives here and
  // not on the schema - see CreateWorkflowInputSchema's comment.
  validateInput: (input) => validateCreateWorkflowSource(input),
  // The whole flow's only disk read. From then on, hooks, permission rules, the confirmation window and the handler all see the same bytes.
  // The concurrency cap is floored here too: normalization must happen before the confirmation window, or the user approves a number that will not take effect.
  // The model catalog is read here too: `subagent_model` must resolve into canonical form before the confirmation window, or the user approves a
  // not-yet-recognized name, and an unresolvable call would fail only after approval.
  resolveInput: async (input, context) => {
    // The skill gate precedes all resolution: without having read dynamic-workflows, script submission is refused (the saved source excepted; see the gate module).
    if (createWorkflowNeedsSkill(input)) {
      const refused = requireDynamicWorkflowSkill(context, CREATE_WORKFLOW_TOOL_NAME);
      if (refused) return refused;
    }
    const resolved = await resolveCreateWorkflowInput(
      input,
      context.workingDirectory ?? ".",
      context.modelCatalogPort,
    );
    // The models the script names resolve after script normalization (all three sources have `script` by now); the confirmation window draws the bindings about to take effect.
    const resolution = withScriptModelBindingsResolved(resolved, context.modelCatalogPort);
    // The two window-adjustable settings backfill together with normalization (docs/dynamic-workflow/launch.md 'Adjusting the settings
    // in the window'): they go through the input, not display, because display's field set is frozen.
    return withWorkflowAdjustableSettings(resolution, context);
  },
  applyInputAdjustments: (input, adjustments, context) =>
    applyWorkflowSettingsAdjustments(input, adjustments, context, {
      errorCode: CREATE_WORKFLOW_FAILURE_CODE,
      schema: CreateWorkflowInputSchema,
    }),
  prepareApproval: prepareCreateWorkflowApproval,
  inputSchema: CreateWorkflowInputJsonSchema,
  outputSchema: CreateWorkflowOutputJsonSchema,
  runtimeInputSchema: CreateWorkflowInputSchema,
  runtimeOutputSchema: CreateWorkflowOutputSchema,
  formatModelContent: formatCreateWorkflowModelContent,
  permission: {
    permission: "createWorkflow",
    // Diagnostic, not user-facing: the confirmation window renders its own localized title, and the UI filters reasons reading like internal information.
    reason: "createWorkflow.runConfirmation: user must confirm running the analyzed script",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: true,
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
    // A workflow is one whole block of execution + model calls; every permission mode (including yolo / plan) must ask first.
    alwaysAsk: true,
    // 'Every call is a different script' no longer holds for saved workflows: called by name,
    // the same name is 'the same' workflow every time. But even 'the same' workflow does not support confirmation-free runs -
    // confirmation is still required every time, for two harder reasons: one run
    // costs money and has real side effects; and the saved file may change at any time after approval (a hand edit, a git pull, someone else's commit),
    // so 'this name was approved last time' can never imply 'the code running this time is still that code'. **Persistent** confirmation is never waived.
    //
    // What is opened up is **session scope**: after the user has seen and approved this session's first script,
    // they may choose 'Always allow in this session' to exempt this session's later CreateWorkflow calls from confirmation. The grant lives only
    // in the PermissionService instance's memory; restart / cold recovery / `/new` all start from zero.
    askOptions: { allowAlways: "session" },
  },
  resultBudget: {
    maxInlineBytes: CREATE_WORKFLOW_MODEL_BYTES,
    maxModelBytes: CREATE_WORKFLOW_MODEL_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: CREATE_WORKFLOW_MODEL_BYTES,
      direction: "head",
    },
  },
  timeout: {
    defaultMs: CREATE_WORKFLOW_TIMEOUT_MS,
    maxMs: CREATE_WORKFLOW_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: false,
    cleanup: "none",
    userVisibleMessage: "CreateWorkflow typechecks synchronously and cannot be cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

function formatCreateWorkflowModelContent(output: unknown): ModelMessageContent {
  const parsed = CreateWorkflowOutputSchema.safeParse(output);
  if (!parsed.success) return "CreateWorkflow returned an invalid result.";
  return parsed.data.response;
}
