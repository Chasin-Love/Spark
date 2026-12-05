// ============================================================
// AmendWorkflow Tool Handler
// ============================================================
//
// Only two differences from CreateWorkflow: resolveInput resolves the **predecessor run** instead of a saved file (the omitted
// script, concurrency cap and subagent model all inherit from the predecessor, see amend-workflow-resolve.ts; the script's three sources are in
// amend-workflow-source.ts), and the handler calls
// `port.amend` (the service stops the in-flight predecessor, awaits settlement, imports, starts). Compile, diagnostic paths, the display payload and
// the backgrounded contract are shared verbatim with CreateWorkflow - the model-facing response follows its shape too, with one extra sentence
// 'which run was replaced', and one more 'the script is unchanged' when inheriting.

import {
  AMEND_WORKFLOW_TOOL_NAME,
  AmendWorkflowInputJsonSchema,
  AmendWorkflowInputSchema,
  CreateWorkflowOutputJsonSchema,
  CreateWorkflowOutputSchema,
  type AmendWorkflowInput,
  type CreateWorkflowOutput,
  type ModelMessageContent,
  createWorkflowPhaseAlongside,
  createWorkflowPhaseNames,
} from "@spark/contracts";
import type {
  ToolApprovalGate,
  ToolEntry,
  ToolExecutionContext,
  ToolHandler,
  ToolHandlerFailure,
} from "../types.js";
import { AMEND_WORKFLOW_TOOL_DESCRIPTION } from "./amend-workflow-description.js";
import {
  AMEND_WORKFLOW_ERROR_CODE,
  predecessorNotFoundFailure,
  resolveAmendWorkflowInput,
  scriptUnavailableFailure,
  validateAmendWorkflowSource,
} from "./amend-workflow-resolve.js";
import {
  isConcurrencyOnlyAmend,
  resolveRetuneFallbackAmend,
  runConcurrencyRetune,
} from "./amend-workflow-retune.js";
import {
  DIAGNOSTICS_NOT_EXECUTED_NOTE,
  EXECUTION_UNAVAILABLE_NOTE,
  describeWorkflowConcurrencyLimit,
  resolveTraceContext,
} from "./create-workflow.js";
import { describeWorkflowSubagentModel, parseWorkflowSubagentModel } from "./model-reference.js";
import { boundGraphOfAnalysis, displayOfAnalysis } from "./workflow-analysis-display.js";
import { recordAuthoredWorkflowDraft } from "./workflow-draft-read-state.js";
import { resolveWorkflowDraftName, writeWorkflowDraft } from "./workflow-drafts.js";
import {
  formatWorkflowDiagnosticLines,
  workflowAmendedScriptSentence,
  workflowScriptFileNote,
  type WorkflowScriptLocation,
} from "./workflow-script-notes.js";
import { analyzeScript } from "./workflow-script-analysis.js";
import {
  allScriptModelsBound,
  describeScriptModelBindings,
  readScriptModelBindings,
  scriptModelSelections,
  unresolvedScriptModelDiagnostics,
} from "./workflow-script-models.js";
import { describeWorkflowScriptPath } from "./workflow-script-path.js";
import { amendWorkflowNeedsSkill, requireDynamicWorkflowSkill } from "./workflow-skill-gate.js";
import {
  applyWorkflowSettingsAdjustments,
  describeWorkflowRunSettings,
  readAppliedWorkflowSettings,
  withWorkflowAdjustableSettings,
} from "./workflow-settings-adjustment.js";

const AMEND_WORKFLOW_TIMEOUT_MS = 15_000;
const AMEND_WORKFLOW_MODEL_BYTES = 24_000;

function amendUnavailableFailure(): ToolHandlerFailure {
  return {
    result: false,
    errorCode: AMEND_WORKFLOW_ERROR_CODE.AMEND_UNAVAILABLE,
    message:
      "workflow_amend_unavailable: this session cannot amend workflow runs — workflow execution is not available here. This is a capability gap, not a status problem.",
  };
}

/** The port's two refusal reasons -> structured failures with actionable copy each (discriminating key in the message prefix).*/
function amendRefusalFor(reason: string, runId: string): ToolHandlerFailure {
  switch (reason) {
    case "run_not_found":
      return predecessorNotFoundFailure(runId);
    case "missing_boundaries":
      return {
        result: false,
        errorCode: AMEND_WORKFLOW_ERROR_CODE.MISSING_BOUNDARIES,
        message: `workflow_amend_missing_boundaries: run ${runId}'s journal predates transcript-boundary bookkeeping (or its boundaries were never recorded), so its finished asks cannot seed an amended run — there is no fallback. Submit this script as a fresh CreateWorkflow instead. Nothing was stopped or created.`,
      };
    default:
      // A reason outside the port contract: still a structured failure (throw is the channel for wiring faults), with the original word kept in the copy for log triage.
      return {
        result: false,
        errorCode: AMEND_WORKFLOW_ERROR_CODE.MISSING_BOUNDARIES,
        message: `workflow_amend_refused: the workflow runtime refused to amend run ${runId} (reason: ${reason}). Nothing was stopped or created.`,
      };
  }
}

/**
 * The copy handed back to the model when compilation fails. Diagnostic lines and NOTEs are written as file coordinates per 'Script files' (when the script has a file). An inherited
 * script must first be said to be **inherited**:
 * the model wrote none of these lines in this call, and a bare diagnostic would make it think it passed a wrong parameter - the same reason as 'the inherited subagent model is no
 * longer available'. Both cases add one sentence that the predecessor is untouched: otherwise the model would think it just stopped a running run.
 */
function compileFailureResponse(
  input: AmendWorkflowInput,
  diagnostics: CreateWorkflowOutput["diagnostics"],
  location: WorkflowScriptLocation | undefined,
): string {
  const inherited = input.predecessor?.script_inherited === true;
  const note =
    location !== undefined
      ? workflowScriptFileNote(location)
      : inherited
        ? "NOTE: Nothing ran — pass a rewritten `script` that compiles."
        : DIAGNOSTICS_NOT_EXECUTED_NOTE;
  return [
    inherited
      ? `This amend kept run ${input.run_id}'s script, inherited because you omitted both \`script\` and \`path\`, and that script no longer compiles against the current workflow facade:`
      : "The revised workflow script has errors:",
    ...formatWorkflowDiagnosticLines(diagnostics, location),
    "",
    `${note} Run ${input.run_id} was not touched.`,
  ].join("\n");
}

const amendWorkflowHandler: ToolHandler = async (input, context) => {
  const parsed = AmendWorkflowInputSchema.parse(input) as AmendWorkflowInput;
  // The in-place concurrency retune (docs/dynamic-workflow/launch.md 'Changing only the parallelism of a live run'):
  // the route resolveInput judged leaves only one trace here - no script, just a concurrency value. When the port answers `not_live`
  // (the run settled between the two steps), it falls back to a real amendment, with script and compile deferred to that moment.
  if (isConcurrencyOnlyAmend(parsed)) {
    const retuned = await runConcurrencyRetune(parsed, context);
    if (retuned !== undefined) return retuned;
    const fallback = await resolveRetuneFallbackAmend(parsed, context);
    if (!fallback.result) return fallback;
    return await amendResolvedWorkflow(fallback.input, context);
  }
  return await amendResolvedWorkflow(parsed, context);
};

/** The amendment body: the input necessarily carries the script about to run now (both the tool routing and the fallback route settled it).*/
async function amendResolvedWorkflow(
  parsed: AmendWorkflowInput,
  context: ToolExecutionContext,
): Promise<CreateWorkflowOutput | ToolHandlerFailure> {
  // resolveInput always settles the script in (`path` read into `script`, omitted backfilled from the predecessor, or failed on the spot); reaching here still
  // a missing script can only mean a caller bypassing normalization - the same structured failure comes back, rather than handing undefined to the compiler.
  const script = parsed.script;
  if (script === undefined) return scriptUnavailableFailure(parsed.run_id, "host");
  const cwd = context.workingDirectory;

  const analysis = analyzeScript(script);
  // A model the script names: the same path as CreateWorkflow (an unbound name reports 9011). The copy must distinguish 'the model inherited
  // from the predecessor is gone' from 'this name does not resolve', so the predecessor's binding table is re-read only when an unbound name truly exists.
  const modelBindings = readScriptModelBindings(parsed);
  const modelDiagnostics =
    analysis.ok && !allScriptModelsBound(analysis, modelBindings)
      ? unresolvedScriptModelDiagnostics(
          analysis,
          modelBindings,
          context.modelCatalogPort,
          (await context.dynamicWorkflowRunPort?.getTask(parsed.run_id))?.modelBindings,
        )
      : [];
  const diagnostics = [...analysis.diagnostics, ...modelDiagnostics];
  const ok = analysis.ok && modelDiagnostics.length === 0;
  const causalityGraph = boundGraphOfAnalysis(analysis);

  // An inline amendment follows `CreateWorkflow`'s discipline: the working copy **persists whatever the compile outcome**, so an uncompilable
  // amendment still has a file to edit; the analysis runs first only for naming (no `name`, no predecessor name -> the first stage name). With `path` present,
  // nothing is written - that file already is the working copy. An inherited script can go either way: when the predecessor's script file still holds these bytes,
  // resolveInput already filled it into `path` (the new run keeps recording it); otherwise a fresh one is written here by the 'script not from a file' rules.
  const inlineDraft =
    parsed.path === undefined
      ? await writeWorkflowDraft({
          cwd,
          name: resolveWorkflowDraftName(parsed.name ?? parsed.predecessor?.name, causalityGraph),
          source: script,
        })
      : undefined;
  // Only a script the model wrote with its own hand this time is recorded as a file it wrote; a fresh draft inheriting the predecessor's script is not - those bytes may come from another
  // session or from before a compression, and vouching to the model for content it never saw is exactly what read-before-edit guards against.
  if (inlineDraft !== undefined && parsed.predecessor?.script_inherited !== true) {
    await recordAuthoredWorkflowDraft(context, {
      path: inlineDraft.path,
      source: script,
      toolName: "AmendWorkflow",
    });
  }
  // The run always records the file **holding this run's script**. With the script changed, the predecessor's path is never inherited: that file holds the old
  // script, and recording it on the new run would send the model next time to edit code no longer running. With an inherited script the predecessor's file may keep
  // being recorded, but only while its bytes right now are still this script (resolveKeptScriptFile already checked).
  const scriptPath = parsed.path ?? inlineDraft?.path;
  const location: WorkflowScriptLocation | undefined =
    scriptPath === undefined
      ? undefined
      : {
          kind: parsed.path === undefined ? "draft" : "path",
          described: describeWorkflowScriptPath(scriptPath, cwd),
          lineOffset: parsed.script_line_offset ?? 0,
        };

  if (!ok) {
    // Uncompilable: nothing stopped, nothing created.
    return {
      diagnostics,
      ok,
      response: compileFailureResponse(parsed, diagnostics, location),
      ...(causalityGraph === undefined ? {} : { causalityGraph }),
    } satisfies CreateWorkflowOutput;
  }

  const port = context.dynamicWorkflowRunPort;
  if (port === undefined) {
    return {
      diagnostics,
      ok,
      response: `The revised workflow script compiled cleanly.\n\n${EXECUTION_UNAVAILABLE_NOTE}`,
      ...(causalityGraph === undefined ? {} : { causalityGraph }),
    } satisfies CreateWorkflowOutput;
  }
  if (typeof port.amend !== "function") return amendUnavailableFailure();

  const amended = await port.amend(
    {
      scriptText: script,
      cwd: context.workingDirectory,
      predecessorRunId: parsed.run_id,
      ...(parsed.name === undefined ? {} : { name: parsed.name }),
      parentSessionId: context.sessionId,
      toolCallId: context.toolCallId,
      // The new script's declared-stage table: an amendment inherits the predecessor's inputId, yet the sidebar track must draw the new script's sites. The 'also running' table's subscript
      // points at exactly this new table, so both must be taken from the same map together.
      ...(() => {
        const phaseNames = createWorkflowPhaseNames(causalityGraph);
        if (phaseNames === undefined) return {};
        const phaseAlongside = createWorkflowPhaseAlongside(causalityGraph);
        return { phaseNames, ...(phaseAlongside === undefined ? {} : { phaseAlongside }) };
      })(),
      // The tri-state was already normalized in resolveInput to 'a number or none'; `null` reaching here can only come from a caller
      // bypassing normalization (the port does not accept it), and reads as absent the same way.
      ...(typeof parsed.max_concurrency === "number"
        ? { maxConcurrency: parsed.max_concurrency }
        : {}),
      // Same as above: the tri-state was already normalized in resolveInput to 'one canonical form or none'; `null` here can only come from a caller
      // bypassing normalization, synonymous with absent (the port does not accept it).
      ...(() => {
        const subagentModel = parseWorkflowSubagentModel(parsed.subagent_model ?? undefined);
        return subagentModel === undefined ? {} : { subagentModel };
      })(),
      // The models the new script names: resolveInput already normalized them into one table by 'same name inherits the predecessor'; the port inherits no bindings.
      ...(() => {
        const selections = scriptModelSelections(modelBindings);
        return selections === undefined ? {} : { modelBindings: selections };
      })(),
      // This amendment's script file. Absent means the draft cannot be
      // written, and the model side falls back to the old copy.
      ...(scriptPath === undefined ? {} : { scriptPath }),
      trace: resolveTraceContext(context),
    },
    { signal: context.abortSignal },
  );
  if (!amended.ok) return amendRefusalFor(amended.reason, parsed.run_id);

  const superseded =
    amended.supersededRunId === undefined
      ? `Run ${parsed.run_id} had already settled; its finished work is imported as cache.`
      : `Run ${amended.supersededRunId} was still running: it has been stopped and superseded, and everything it finished before the stop is imported as cache. It will not send a notification of its own.`;
  // With an inherited script, say outright 'the script is unchanged': from this the model knows only settings changed this time, instead of digging through a new script it never wrote.
  const started =
    parsed.predecessor?.script_inherited === true
      ? `The script of run ${parsed.run_id} started unchanged in the background as run ${amended.runId}.`
      : `The revised script started in the background as run ${amended.runId}.`;
  const defaultConcurrency = port.defaultConcurrency?.();
  // Adjustments in the confirmation window: the same sentence, same position as CreateWorkflow (workflow-settings-adjustment.ts).
  const settingsSentences = describeWorkflowRunSettings({
    applied: readAppliedWorkflowSettings(context.inputAdjustments),
    defaultConcurrency,
    describeLimit: () =>
      describeWorkflowConcurrencyLimit(parsed.max_concurrency ?? undefined, defaultConcurrency),
    describeModel: () => describeWorkflowSubagentModel(parsed.subagent_model ?? undefined),
    describeScriptModels: () => describeScriptModelBindings(modelBindings),
  });
  return {
    diagnostics,
    ok,
    // The copy follows CreateWorkflow's backgrounded guidance: give the id, say it is still running, the result comes back as a notification,
    // and explicitly discourage default polling.
    response: `${superseded} ${started} It is still running — you will be notified with the final output when it completes. Do not wait for it or poll it with TaskOutput; continue with other work unless the user asked you to wait.${settingsSentences}${location === undefined ? "" : workflowAmendedScriptSentence(location)}`,
    status: "backgrounded",
    backgroundTaskId: amended.runId,
    ...(causalityGraph === undefined ? {} : { causalityGraph }),
  } satisfies CreateWorkflowOutput;
}

/**
 * The confirmation window preview: the same code as CreateWorkflow (an uncompilable one passes through to the handler for diagnostics). display's kind
 * stays `create_workflow` - the graph, the draft pen and the diagnostic card have only one UI implementation; 'this is an amendment' is said by the tool name and the input's
 * `run_id` / `predecessor`.
 */
function prepareAmendWorkflowApproval(input: unknown): ToolApprovalGate {
  const parsed = AmendWorkflowInputSchema.safeParse(input);
  // With no script there is nothing to approve, and both cases share this pass-through:
  //   - the in-place concurrency retune (docs/dynamic-workflow/launch.md 'No window, for any owner'): the window's use is
  //     putting the script about to run in front of a person, and this path runs no script, only nudging one number up or down;
  //     **owner-independent** - someone else's run opens no window either, or a 'nothing was approved' would be taken as approving a new run.
  //   - someone bypassed normalization: passed through to the handler, which returns a structured failure; an opened window would have nothing to approve.
  if (!parsed.success || parsed.data.script === undefined) return { gate: "proceed" };
  const analysis = analyzeScript(parsed.data.script);
  if (!analysis.ok) return { gate: "proceed" };
  // With an unbound model name: same as CreateWorkflow - no window, let the handler report 9011.
  if (!allScriptModelsBound(analysis, readScriptModelBindings(parsed.data))) {
    return { gate: "proceed" };
  }
  const display = displayOfAnalysis(analysis, AMEND_WORKFLOW_TOOL_NAME);
  return { gate: "ask", ...(display ? { display } : {}) };
}

export const amendWorkflowToolEntry: ToolEntry = {
  capability:
    "Revise an existing dynamic-workflow run with a new script: stop it if it is still running, import its finished work, and start the revision in the background",
  metadata: {
    shouldDefer: true,
    name: AMEND_WORKFLOW_TOOL_NAME,
    description: AMEND_WORKFLOW_TOOL_DESCRIPTION,
    readOnly: false,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: AMEND_WORKFLOW_TIMEOUT_MS,
    maxOutputBytes: AMEND_WORKFLOW_MODEL_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: true,
  },
  handler: amendWorkflowHandler,
  // At most one amendment script source, binding only on model input (after normalization, `script` and `path` coexisting is a legal execution state).
  validateInput: (input) => validateAmendWorkflowSource(input),
  resolveInput: async (input, context) => {
    // The skill gate precedes predecessor resolution: an amendment carrying `path` / `script` is writing a script; a settings-only call inherits the predecessor's script and passes.
    if (amendWorkflowNeedsSkill(input)) {
      const refused = requireDynamicWorkflowSkill(context, AMEND_WORKFLOW_TOOL_NAME);
      if (refused) return refused;
    }
    // The backfill block goes only to shapes that will open a window: the in-place retune's normalized result has no script, hence no confirmation window.
    return withWorkflowAdjustableSettings(
      await resolveAmendWorkflowInput(input, context),
      context,
      (resolved) => resolved.script !== undefined,
    );
  },
  applyInputAdjustments: (input, adjustments, context) =>
    applyWorkflowSettingsAdjustments(input, adjustments, context, {
      errorCode: AMEND_WORKFLOW_ERROR_CODE.SUBAGENT_MODEL,
      schema: AmendWorkflowInputSchema,
    }),
  prepareApproval: prepareAmendWorkflowApproval,
  inputSchema: AmendWorkflowInputJsonSchema,
  outputSchema: CreateWorkflowOutputJsonSchema,
  runtimeInputSchema: AmendWorkflowInputSchema,
  runtimeOutputSchema: CreateWorkflowOutputSchema,
  formatModelContent: formatAmendWorkflowModelContent,
  permission: {
    permission: "createWorkflow",
    reason: "amendWorkflow.runConfirmation: user must confirm running the revised script",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: true,
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
    // The same gate as CreateWorkflow (alwaysAsk); this session's own runs are passed by the permission service's owner rule in
    // the always-ask branch.
    alwaysAsk: true,
    askOptions: { allowAlways: "session" },
  },
  resultBudget: {
    maxInlineBytes: AMEND_WORKFLOW_MODEL_BYTES,
    maxModelBytes: AMEND_WORKFLOW_MODEL_BYTES,
    strategy: "truncate",
    preview: { maxBytes: AMEND_WORKFLOW_MODEL_BYTES, direction: "head" },
  },
  timeout: {
    defaultMs: AMEND_WORKFLOW_TIMEOUT_MS,
    maxMs: AMEND_WORKFLOW_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: false,
    cleanup: "none",
    userVisibleMessage: "AmendWorkflow typechecks synchronously and cannot be cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

function formatAmendWorkflowModelContent(output: unknown): ModelMessageContent {
  const parsed = CreateWorkflowOutputSchema.safeParse(output);
  if (!parsed.success) return "AmendWorkflow returned an invalid result.";
  return parsed.data.response;
}
