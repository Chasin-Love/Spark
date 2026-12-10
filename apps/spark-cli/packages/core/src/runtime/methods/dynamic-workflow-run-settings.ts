import { randomUUID } from "node:crypto";
import {
  AMEND_WORKFLOW_TOOL_NAME,
  boundWorkflowLaunchMeta,
  createWorkflowPhaseAlongside,
  createWorkflowPhaseNames,
  type DynamicWorkflowRunRetuneResult,
  type TraceContext,
  type WorkflowSettingsAmendMeta,
} from "@spark/contracts";
import {
  resolveAmendMaxConcurrency,
  resolveAmendSubagentModelChoice,
} from "../../tool/handlers/amend-workflow-resolve.js";
import { resolveKeptScriptFile } from "../../tool/handlers/amend-workflow-source.js";
import { parseWorkflowSubagentModel } from "../../tool/handlers/model-reference.js";
import {
  boundGraphOfAnalysis,
  displayOfAnalysis,
} from "../../tool/handlers/workflow-analysis-display.js";
import {
  resolveWorkflowDraftName,
  writeWorkflowDraft,
} from "../../tool/handlers/workflow-drafts.js";
import { analyzeScript } from "../../tool/handlers/workflow-script-analysis.js";
import { bindScriptModels } from "../../tool/handlers/workflow-script-models.js";
import type { ExecutableToolCall } from "../../tool/types.js";
import { traceContextToLogContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { boundedCompileDiagnostics } from "./dynamic-workflow-run-start.js";
import { activateDynamicWorkflowTools } from "./dynamic-workflow-activation.js";
import {
  buildSettingsMessageText,
  enqueueSettingsTurn,
  fromTo,
  runSettingsOfSnapshot,
  type RunSettings,
} from "./dynamic-workflow-run-settings-turn.js";

export { buildSettingsMessageText } from "./dynamic-workflow-run-settings-turn.js";

/**
 * The GUI 'configure' request (docs/dynamic-workflow/launch.md 'The command'). The two settings keep the tool's tri-state:
 * omitted = inherit, `null` = back to default (session model / default concurrency), a value = set.
 */
export interface AmendWorkflowRunSettingsInput {
  runId: string;
  subagentModel?: string | null;
  maxConcurrency?: number | null;
  traceContext?: TraceContext;
}

/** The rejection wording is verbatim-identical to shared's `workflowRunSettingsRejectionReasonSchema`.*/
export type AmendWorkflowRunSettingsRejection =
  | "not_found"
  | "not_configurable"
  | "unchanged"
  | "script_missing"
  | "model_unavailable"
  | "compile_failed"
  | "missing_boundaries"
  | "start_failed";

export type AmendWorkflowRunSettingsResult =
  | { ok: true; runId: string; toolCallId: string; supersededRunId?: string }
  | { ok: false; reason: AmendWorkflowRunSettingsRejection; message?: string };

/**
 * GUI 'configure': revise a run with the same script and new settings.
 *
 * It is the **second caller** of `port.amend` and `port.retuneConcurrency`, isomorphic to the `AmendWorkflow` tool:
 * the same tri-state normalization (`resolveAmendSubagentModelChoice` / `resolveAmendMaxConcurrency`, not copied), the same
 * route, the same compilation, the same background tracker (one synthesized AmendWorkflow descriptor). The only differences: no model turn, no
 * confirmation window (the user clicking 'apply' in the popover is consent, and the script is the one he already approved), args inherited from the predecessor
 * (`inheritArgs`), and one queued controlOnly 'settings turn' records the act into the session.
 *
 * When only concurrency changes and the run is still in flight, it **takes effect in place** at the fork below: same runId, no stop, no successor minted.
 *
 * Fixed order: every step up to `port.amend` / `port.retuneConcurrency` fails with zero side effects - the old run
 * keeps running, no new row, no message.
 */
export async function amendWorkflowRunSettings(
  this: AgentRuntimeInternal,
  input: AmendWorkflowRunSettingsInput,
): Promise<AmendWorkflowRunSettingsResult> {
  const traceContext = input.traceContext ?? this.rootTraceContext;
  const port = this.dynamicWorkflowRunPort;
  if (port === undefined || typeof port.amend !== "function") {
    // The capability registers only when the port carries amend and getScript; still missing here is a wiring fault, not user input.
    return { ok: false, reason: "start_failed", message: "dynamic workflow amend unavailable" };
  }

  // (1) The run must exist and belong to this session - whichever session the command is sent to, only that session's own runs can change.
  const snapshot = await port.getTask(input.runId);
  if (snapshot === undefined || snapshot.parentSessionId !== this.sessionId) {
    return { ok: false, reason: "not_found" };
  }
  // (2) A completed run replays from cache on every ask, so new settings have nowhere to take effect; a superseded run lives on as its successor.
  if (snapshot.runStatus === "completed" || snapshot.supersededBy !== undefined) {
    return { ok: false, reason: "not_configurable" };
  }
  // (3)(4) The two settings' tri-state normalization, the same code as the tool.
  const current = runSettingsOfSnapshot(snapshot);
  const model = resolveAmendSubagentModelChoice(
    input.subagentModel,
    current.subagentModel,
    this.modelCatalogPort,
  );
  if (!model.ok) {
    // The sentence for a missing catalog is written for the model ('omit subagent_model'); the GUI only needs the reason code; the with-catalog
    // resolution diagnostics (candidate names etc.) are equally useful to a person and ride along in message.
    return {
      ok: false,
      reason: "model_unavailable",
      ...(this.modelCatalogPort === undefined ? {} : { message: model.message }),
    };
  }
  const defaultConcurrency = port.defaultConcurrency?.();
  const bound = resolveAmendMaxConcurrency(input.maxConcurrency, current.maxConcurrency);
  // A bound equal to the default concurrency is 'no bound of its own': the snapshot carries maxConcurrency only when it differs from default, both sides read it the same way,
  // and only then does the 'unchanged' comparison hold (the popover sends null even when the stepper sits on the default; this catches callers that pass the number directly). A bound above the default
  // is this run's own bound just as much as one below it.
  const nextBound =
    bound.max_concurrency === undefined || bound.max_concurrency === defaultConcurrency
      ? undefined
      : bound.max_concurrency;
  const next: RunSettings = {
    ...(model.canonical === undefined ? {} : { subagentModel: model.canonical }),
    ...(nextBound === undefined ? {} : { maxConcurrency: nextBound }),
  };
  // (5) Nothing changed, so no new run: a revision stops the in-flight run, and there is no reason to pay that for zero change.
  const modelChanged = next.subagentModel !== current.subagentModel;
  const boundChanged = next.maxConcurrency !== current.maxConcurrency;
  if (!modelChanged && !boundChanged) return { ok: false, reason: "unchanged" };

  // (6) The fork (docs/dynamic-workflow/launch.md 'On the agent'): only when concurrency changed and the run is in flight does it take effect
  // in place - same runId, no stop, no successor, no cache import. When the port answers not_live (already settled, or pending but not yet built by the engine),
  // the table continues downward and lands as today's revision.
  if (boundChanged && !modelChanged && typeof port.retuneConcurrency === "function") {
    // The popover's `null` reaches the port as-is: only the port knows the default concurrency number, and it is not guessed a second time here. Absent can only come from
    // 'the given number equals the default' (folded into absent above), and what is wanted then is exactly a return to default.
    const answer = await port.retuneConcurrency({
      runId: input.runId,
      maxConcurrency: input.maxConcurrency ?? null,
    });
    if (answer.ok) {
      // An in-place concurrency change also counts as 'this session is using a workflow' (launch.md 'On demand: activation'): after the settings turn the run's
      // notifications make the model call GetWorkflowRun. retunedSettings is the synchronous wrap-up, and activation goes before it.
      await activateDynamicWorkflowTools.call(this, { source: "run_control", traceContext });
      return retunedSettings.call(this, {
        answer,
        name: displayNameOfSnapshot(snapshot),
        runId: input.runId,
        traceContext,
      });
    }
    if (answer.reason === "unchanged") return { ok: false, reason: "unchanged" };
  }

  // (7) The inherited script (the same reading path as 'Keeping the predecessor's script'). Read **after** the fork: an in-place concurrency
  // change still runs the same script, so a run with no archived script, or whose script no longer compiles, can still have its ceiling adjusted.
  const script =
    typeof port.getScript === "function" ? await port.getScript(input.runId) : undefined;
  if (script === undefined || script.length === 0) {
    return { ok: false, reason: "script_missing" };
  }

  // (8) Compilation. The stored script may have been written against an earlier facade; if it does not compile, stop here and leave the old run untouched.
  const analysis = analyzeScript(script);
  if (!analysis.ok || analysis.diagnostics.length > 0) {
    return {
      ok: false,
      reason: "compile_failed",
      message: boundedCompileDiagnostics(
        `The stored script of run ${input.runId} has errors:`,
        analysis.diagnostics,
      ),
    };
  }
  // (8b) The models the script names: the rerun is this run's own script, every name was bound at launch, so the same table is reused
  // and re-resolved against the catalog (docs/dynamic-workflow/launch.md 'On the agent'). When an inherited model is gone, stop
  // here - the same reason code as 'the popover-chosen model does not resolve' - and the old run is untouched.
  const models = bindScriptModels(analysis, this.modelCatalogPort, snapshot.modelBindings);
  if (models.unbound.length > 0) {
    return {
      ok: false,
      reason: "model_unavailable",
      message: boundedCompileDiagnostics(
        `The models named in the script of run ${input.runId} cannot be used now:`,
        models.unbound,
      ),
    };
  }
  const modelSelections = models.selections;

  // -- Zero side effects up to this point. --

  // The new run's script file, by the same rule and the same code as when the tool inherits a script:
  // if the predecessor's script file still holds these exact bytes, keep recording it; otherwise write a fresh draft as 'a script not from a file'.
  // Without a record, the model's only way to revise this run later would be inlining and copying the whole script. The draft is best-effort: unwritable
  // means absent, and the run starts anyway. It is the only persist before amend, leaving at most a draft file nobody references.
  const graph = boundGraphOfAnalysis(analysis);
  const keptFile = await resolveKeptScriptFile({
    cwd: this.workingDirectory,
    scriptPath: snapshot.scriptPath,
    script,
  });
  const scriptPath =
    keptFile?.path ??
    (
      await writeWorkflowDraft({
        cwd: this.workingDirectory,
        name: resolveWorkflowDraftName(snapshot.name, graph),
        source: script,
      })
    )?.path;

  // (8) The revision. The `settings-` prefix lets logs and cards tell it apart from model tool calls (`tool_*`) and hub launches (`launch-`).
  const toolCallId = `settings-${randomUUID()}`;
  const phaseNames = createWorkflowPhaseNames(graph);
  const phaseAlongside = phaseNames === undefined ? undefined : createWorkflowPhaseAlongside(graph);
  const subagentModel = parseWorkflowSubagentModel(next.subagentModel);
  let amended: Awaited<ReturnType<NonNullable<typeof port.amend>>>;
  try {
    amended = await port.amend({
      scriptText: script,
      cwd: this.workingDirectory,
      predecessorRunId: input.runId,
      parentSessionId: this.sessionId,
      toolCallId,
      ...(phaseNames === undefined ? {} : { phaseNames }),
      ...(phaseAlongside === undefined ? {} : { phaseAlongside }),
      ...(next.maxConcurrency === undefined ? {} : { maxConcurrency: next.maxConcurrency }),
      ...(subagentModel === undefined ? {} : { subagentModel }),
      ...(modelSelections === undefined ? {} : { modelBindings: modelSelections }),
      ...(scriptPath === undefined ? {} : { scriptPath }),
      // The rerun is the predecessor's own script, which reads exactly the args the predecessor launched with.
      inheritArgs: true,
      trace: traceContext,
    });
  } catch (error) {
    return {
      ok: false,
      reason: "start_failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  if (!amended.ok) {
    return {
      ok: false,
      reason: amended.reason === "run_not_found" ? "not_found" : "missing_boundaries",
    };
  }

  // The name comes only from the run itself: a run never named carries none, and the card, side panel and notifications use the fallback wording by the rules for any unnamed run.
  // This once fell back to `run <id>`, turning the settings turn's card and side-panel titles into strings of run ids,
  // and the fake name would travel down the whole revision chain.
  const name = displayNameOfSnapshot(snapshot);
  const amend: WorkflowSettingsAmendMeta = {
    predecessorRunId: input.runId,
    ...(modelChanged ? { subagentModel: fromTo(current.subagentModel, next.subagentModel) } : {}),
    ...(boundChanged
      ? { maxConcurrency: fromTo(current.maxConcurrency, next.maxConcurrency) }
      : {}),
    // The wire key `ceiling` predates the concept 'default concurrency'; kept for compatibility with old ends, it carries the default concurrency D.
    ...(defaultConcurrency === undefined ? {} : { ceiling: defaultConcurrency }),
  };

  // Failures after (9)(10) are logged, not rolled back: the new run is already in flight and can be stopped in the side panel; retracting it would only create an orphan.
  try {
    // Background tracking: synthesize an AmendWorkflow descriptor and take the executor's same registration (registry, terminal-state waiter,
    // settlement notification). `input.name` feeds the notification subject, and the tool name files dispatch under "workflow".
    const toolCall: ExecutableToolCall = {
      id: toolCallId,
      name: AMEND_WORKFLOW_TOOL_NAME,
      input: { run_id: input.runId, ...(name === undefined ? {} : { name }) },
    };
    await this.executor.trackExternalBackgroundTask(
      toolCall,
      { backgroundTaskId: amended.runId, status: "backgrounded" },
      traceContext,
      undefined,
    );
    // A successful configure activates the tool surface (launch.md 'On demand: activation'): the new run's notifications make the model call GetWorkflowRun.
    await activateDynamicWorkflowTools.call(this, { source: "run_control", traceContext });
    enqueueSettingsTurn.call(this, {
      text: buildSettingsMessageText({
        ...(name === undefined ? {} : { name }),
        previous: input.runId,
        runId: amended.runId,
        superseded: amended.supersededRunId !== undefined,
        amend,
      }),
      meta: boundWorkflowLaunchMeta({
        runId: amended.runId,
        toolCallId,
        ...(name === undefined ? {} : { name }),
        ...(() => {
          const display = displayOfAnalysis(analysis);
          return display?.kind === "create_workflow" ? { display } : {};
        })(),
        amend,
      }),
      // The session must already be persisted here (it owns a run), so the title seed will not be used; any honest value does.
      titleInput: name ?? input.runId,
      traceContext,
    });
  } catch (error) {
    this.logger?.error(
      "Workflow settings amended but post-amend bookkeeping failed",
      error instanceof Error ? error : new Error(String(error)),
      {
        ...traceContextToLogContext(traceContext),
        event: "dynamic_workflow.settings.post_amend_failed",
        module: "core.runtime",
        runId: amended.runId,
        toolCallId,
      },
    );
  }

  return {
    ok: true,
    runId: amended.runId,
    toolCallId,
    ...(amended.supersededRunId === undefined ? {} : { supersededRunId: amended.supersededRunId }),
  };
}

/**
 * Wrap-up of took-effect-in-place (the fork row of docs/dynamic-workflow/launch.md 'On the agent'): same runId, no
 * `supersededRunId`, and **no second background task registered** - this run is already in the tracker, and registering again would,
 * by AmendWorkflow's rearm rule, wipe the settlement surface of a run that never stopped.
 *
 * The settings turn is still recorded, but the `amend` block carries no `predecessorRunId`: absent means 'took effect in place', and the renderer draws one row from that,
 * not another run card (two cards for one run would read as two runs). There is also no `display` - this path does not compile.
 */
function retunedSettings(
  this: AgentRuntimeInternal,
  options: {
    answer: Extract<DynamicWorkflowRunRetuneResult, { ok: true }>;
    name: string | undefined;
    runId: string;
    traceContext: TraceContext;
  },
): AmendWorkflowRunSettingsResult {
  const { answer, name, runId, traceContext } = options;
  const toolCallId = `settings-${randomUUID()}`;
  // The end equal to the default concurrency is 'default', so the whole end is absent - the same reading as the revision path (the popover sends
  // `null` when the stepper sits on the default, but the port always answers an absolute value, so the conversion can only happen here). The wire key `ceiling` carries D.
  const amend: WorkflowSettingsAmendMeta = {
    maxConcurrency: fromTo(
      answer.previous === answer.defaultConcurrency ? undefined : answer.previous,
      answer.maxConcurrency === answer.defaultConcurrency ? undefined : answer.maxConcurrency,
    ),
    ceiling: answer.defaultConcurrency,
  };
  try {
    enqueueSettingsTurn.call(this, {
      text: buildSettingsMessageText({
        ...(name === undefined ? {} : { name }),
        previous: runId,
        runId,
        superseded: false,
        amend,
      }),
      meta: boundWorkflowLaunchMeta({
        runId,
        toolCallId,
        ...(name === undefined ? {} : { name }),
        amend,
      }),
      titleInput: name ?? runId,
      traceContext,
    });
  } catch (error) {
    // Log and leave: the ceiling has **already** taken effect; rolling back a record cannot undo it, and undoing the adjustment is not what the user wants.
    this.logger?.error(
      "Workflow run retuned but the settings turn could not be queued",
      error instanceof Error ? error : new Error(String(error)),
      {
        ...traceContextToLogContext(traceContext),
        event: "dynamic_workflow.settings.post_retune_failed",
        module: "core.runtime",
        runId,
        toolCallId,
      },
    );
  }
  return { ok: true, runId, toolCallId };
}

/** The run's own name (absent when unnamed): both the settings turn and the synthesized tracking follow this, and a run id never serves as a title.*/
function displayNameOfSnapshot(snapshot: { name?: string }): string | undefined {
  const trimmed = snapshot.name?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}
