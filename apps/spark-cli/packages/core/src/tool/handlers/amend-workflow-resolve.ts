// ============================================================
// AmendWorkflow: everything before confirmation (resolveInput and its structured failures)
// ============================================================
//
// Split out of amend-workflow.ts: that side is the handler and tool declaration, this side is **the one port read in the whole flow** - normalizing the model's
// input into 'the execution fact about to happen'. Every omittable field follows one rule (omitted means inherit the predecessor), and three things settle here:
// the script (three sources, see amend-workflow-source.ts), the concurrency cap, and the subagent model. From then on, hooks, permissions,
// the confirmation window and the handler face only 'one script, one number or none, one canonical form or none'.

import {
  AmendWorkflowInputSchema,
  type AmendWorkflowInput,
  type ModelCatalogPort,
} from "@spark/contracts";
import type {
  ToolHandlerFailure,
  ToolInputResolutionContext,
  ToolInputResolutionResult,
} from "../types.js";
import { SUBAGENT_MODEL_UNAVAILABLE } from "./create-workflow-source.js";
import { resolveConcurrencyRetuneRoute } from "./amend-workflow-retune.js";
import {
  AMEND_WORKFLOW_ERROR_CODE,
  describePredecessor,
  refuseUnchangedScript,
  resolveAmendMaxConcurrency,
  resolveAmendScript,
} from "./amend-workflow-source.js";
import { newWorkflowRunCommands } from "./workflow-new-commands.js";
import { resolveModelReference } from "./model-reference.js";
import { withScriptModelBindings } from "./workflow-script-models.js";
import { workflowRunNotFoundFailure } from "./workflow-run-introspection.js";

export {
  AMEND_WORKFLOW_ERROR_CODE,
  resolveAmendMaxConcurrency,
  scriptUnavailableFailure,
  validateAmendWorkflowSource,
} from "./amend-workflow-source.js";

/** The separator between provider and model in a canonical string (`providerId/modelId[$level]`).*/
const CANONICAL_PROVIDER_SEPARATOR = "/";

/** The predecessor does not exist: reuses the introspection tool's `run_not_found`, adding one sentence naming `run_id`.*/
export function predecessorNotFoundFailure(runId: string): ToolHandlerFailure {
  const base = workflowRunNotFoundFailure(runId);
  return {
    ...base,
    message: `${base.message} Nothing was stopped or created: \`run_id\` pointed at a run that does not exist — pass an existing run's ID (see ListWorkflowRuns), or start a fresh run with CreateWorkflow.`,
  };
}

/** The predecessor runs in another process: this process cannot stop it, and amending cannot start. Amending from here is possible only after a terminal state.*/
function heldElsewhereFailure(runId: string): ToolHandlerFailure {
  return {
    result: false,
    errorCode: AMEND_WORKFLOW_ERROR_CODE.HELD_ELSEWHERE,
    message: `workflow_run_held_elsewhere: run ${runId} is running in another session's process, so this session cannot stop it to start a revision. Nothing was stopped or created. Amend it from the session that started it, or amend it from here once it has ended.`,
  };
}

/**
 * The one port read in the whole flow: resolves `run_id` into the `predecessor` fact block backfilled into the input.
 *
 * Both permission judgment (this session's runs need no confirmation, permission/service.ts) and the confirmation window ('still running, will be stopped')
 * read it, and both sit before the handler and must be synchronous, so it can only be computed here. It **unconditionally overwrites** any
 * `predecessor` the model gave: forging it is futile. A missing predecessor settles right here - no confirmation window doomed to fail is opened.
 *
 * The order cannot change: predecessor lookup (absent means `run_not_found`, script-independent) -> settle the script (read the file or the predecessor's
 * archive; an unreadable one names the reason) -> compare bytes (`script_unchanged`). Done in reverse, a call pointing at a nonexistent run
 * would first fail on the unreadable file, and the model would go fix something that was never the problem.
 *
 * When the port is absent (an unwired host), a given script (inline or file) passes through as-is: the handler takes the 'typecheck only,
 * no execution' path, same shape as CreateWorkflow; the permission side cannot read `predecessor` and asks as usual. With neither source given,
 * there is nothing to inherit, so it fails on the spot - it cannot degrade to 'typecheck only', because there is nothing to compile.
 */
export async function resolveAmendWorkflowInput(
  input: unknown,
  context: ToolInputResolutionContext,
): Promise<ToolInputResolutionResult> {
  const parsed = AmendWorkflowInputSchema.safeParse(input);
  if (!parsed.success) return { result: true, input };
  const cwd = context.workingDirectory ?? ".";
  const port = context.dynamicWorkflowRunPort;
  if (port === undefined) {
    const {
      predecessor: _forged,
      max_concurrency: requested,
      subagent_model: _model,
      script_line_offset: _offset,
      ...rest
    } = parsed.data;
    void _forged;
    void _model;
    void _offset;
    // With no port there is neither a predecessor nor a default concurrency: `null` (clear) and 'inherit' both collapse into absent, and the number passes as-is.
    // The normalized input from then on has only one shape: 'a number or none'.
    const subagentModel = resolveAmendSubagentModel(
      parsed.data.subagent_model,
      undefined,
      context.modelCatalogPort,
    );
    if (!subagentModel.result) return subagentModel;
    const script = await resolveAmendScript({
      model: parsed.data,
      cwd,
      port,
      predecessorScriptPath: undefined,
    });
    if (!script.result) return script;
    return {
      result: true,
      // With no port there is no predecessor to inherit: any model the script names is re-resolved against the catalog.
      input: withScriptModelBindings(
        {
          ...rest,
          ...script.fields,
          ...(typeof requested === "number" ? { max_concurrency: requested } : {}),
          ...subagentModel.field,
        },
        context.modelCatalogPort,
      ),
    };
  }
  const snapshot = await port.getTask(parsed.data.run_id);
  if (snapshot === undefined) return predecessorNotFoundFailure(parsed.data.run_id);
  const predecessor = describePredecessor(snapshot, context.sessionId);
  // Routing forks here, and only here: the predecessor was just read (so its liveness is known), and the input shape is in view
  // (so whether anything beyond concurrency changes is known). A hit retunes concurrency in place - no script read, no inheritance, no compile,
  // so the normalized input **has no script**, which is also how the handler and prepareApproval recognize this path.
  const retune = resolveConcurrencyRetuneRoute({
    model: parsed.data,
    port,
    predecessor,
    inherited: snapshot.maxConcurrency,
  });
  if (retune !== undefined) return retune;
  // This used to pass through: after user approval, the service cannot stop another process's run, and the import cache demands a settled predecessor, so only a host fault could be thrown.
  if (snapshot.status === "running" && snapshot.liveInThisProcess === false) {
    return heldElsewhereFailure(parsed.data.run_id);
  }
  const subagentModel = resolveAmendSubagentModel(
    parsed.data.subagent_model,
    snapshot.subagentModel,
    context.modelCatalogPort,
  );
  if (!subagentModel.result) return subagentModel;
  const script = await resolveAmendScript({
    model: parsed.data,
    cwd,
    port,
    predecessorScriptPath: snapshot.scriptPath,
  });
  if (!script.result) return script;
  const unchanged = await refuseUnchangedScript({
    port,
    model: parsed.data,
    resolvedScript: script.fields.script,
    described: script.described,
  });
  if (unchanged !== undefined) return unchanged;
  const {
    predecessor: _forged,
    max_concurrency: _tristate,
    subagent_model: _model,
    // Row offsets take the same posture as `predecessor`: resolution results; whatever the model gave is voided (recomputed by file below).
    script_line_offset: _offset,
    ...rest
  } = parsed.data;
  void _forged;
  void _model;
  void _offset;
  const resolved: AmendWorkflowInput = {
    ...rest,
    ...script.fields,
    ...resolveAmendMaxConcurrency(parsed.data.max_concurrency, snapshot.maxConcurrency),
    ...subagentModel.field,
    predecessor: {
      ...predecessor,
      ...(script.inherited ? { script_inherited: true as const } : {}),
    },
  };
  // A model the script names: a same name inherits the binding on the predecessor's run-launched (so a model the user swapped in the predecessor's confirmation window survives),
  // a new name is resolved against the catalog (docs/dynamic-workflow/launch.md 'The `AmendWorkflow` tool').
  const bound = withScriptModelBindings(resolved, context.modelCatalogPort, snapshot.modelBindings);
  // The last step, after the binding table settles: a new provider can only be read from the normalized models; reading the model's original text would miss script bindings.
  const introduced = introducedProviders(bound, snapshot, context.modelCatalogPort);
  // Spark decision 43: a new world.run command in an edited script is shown to the user (approval window).
  let addedCommands: string[] = [];
  if (
    !script.inherited &&
    typeof script.fields.script === "string" &&
    script.fields.script.includes("world.run") &&
    typeof port.getScript === "function"
  ) {
    try {
      addedCommands = newWorkflowRunCommands(await port.getScript(parsed.data.run_id), script.fields.script);
    } catch {
      addedCommands = [];
    }
  }
  if (introduced.length === 0 && addedCommands.length === 0) return { result: true, input: bound };
  return {
    result: true,
    input: {
      ...bound,
      predecessor: {
        ...resolved.predecessor,
        ...(introduced.length === 0 ? {} : { introduces_providers: introduced }),
        ...(addedCommands.length === 0 ? {} : { introduces_commands: addedCommands }),
      },
    },
  };
}

/**
 * The providers this amendment will give subagents that neither the session nor the predecessor used (deduplicated, alphabetical) -
 * the sole source of `predecessor.introduces_providers` (docs/dynamic-workflow/launch.md 'Amending this
 * session's runs」）。
 *
 *   - Used: the session's current model's provider, plus the providers of the predecessor `run-launched`'s subagent models and script bindings.
 *     The predecessor's choices were approved by the user in its own confirmation window; inheriting, or changing names under the same provider, is no new choice.
 *   - Will use: the normalized `subagent_model` (absent meaning the session model, never new) and the `model_bindings` values.
 *
 * With the catalog absent, the session's provider is unreadable, so only the predecessor is compared: then a model-given model name could never resolve anyway (the whole call fails),
 * and only inherited ones reach here, and inherited ones are all in 'used'.
 */
function introducedProviders(
  input: Record<string, unknown>,
  snapshot: { subagentModel?: string; modelBindings?: Record<string, string> },
  catalog: ModelCatalogPort | undefined,
): string[] {
  const used = new Set<string>();
  const sessionProvider = catalog?.listModels().find((entry) => entry.current)?.providerId;
  if (sessionProvider !== undefined) used.add(sessionProvider);
  for (const model of [snapshot.subagentModel, ...Object.values(snapshot.modelBindings ?? {})]) {
    const provider = providerOfCanonical(model);
    if (provider !== undefined) used.add(provider);
  }
  const bindings = input.model_bindings;
  const next = [
    input.subagent_model,
    ...(typeof bindings === "object" && bindings !== null ? Object.values(bindings) : []),
  ];
  const introduced = new Set<string>();
  for (const model of next) {
    const provider = providerOfCanonical(model);
    if (provider !== undefined && !used.has(provider)) introduced.add(provider);
  }
  return [...introduced].sort();
}

/** The provider segment of the canonical string `providerId/modelId[$level]`; absent when not a canonical string.*/
function providerOfCanonical(model: unknown): string | undefined {
  if (typeof model !== "string") return undefined;
  const separator = model.indexOf(CANONICAL_PROVIDER_SEPARATOR);
  return separator > 0 ? model.slice(0, separator) : undefined;
}

/**
 * The subagent model's tri-state normalization, sharing one shape convention with the concurrency
 * cap - the tri-state lives only up to here, and the confirmation window and handler afterward face only 'one canonical form or none':
 *
 *   - string -> resolve; an unresolvable one fails the whole call (nothing stopped, nothing created, no window opened).
 *   - `null` -> clear; the key disappears entirely (the new run returns to the session model).
 *   - omitted -> inherit the one in the predecessor snapshot, **re-resolved once**. The predecessor may have started days ago, and that model may since
 *     have been deleted or disabled; without re-resolution the failure would wait until the subagent first speaks, looking like a runtime fault then.
 *
 * With the catalog absent the two sources are handled separately: a model-given string is rejected the way `CreateWorkflow` does (nothing the host
 * cannot resolve passes silently), while the **inherited** one passes through as-is - it was already resolved in the predecessor's time, and failing
 * the whole amendment over a field this call never mentioned would charge a host wiring gap to the user.
 */
function resolveAmendSubagentModel(
  requested: string | null | undefined,
  inherited: string | undefined,
  catalog: ModelCatalogPort | undefined,
): { result: true; field: { subagent_model?: string } } | ToolHandlerFailure {
  const choice = resolveAmendSubagentModelChoice(requested, inherited, catalog);
  if (choice.ok) {
    return {
      result: true,
      field: choice.canonical === undefined ? {} : { subagent_model: choice.canonical },
    };
  }
  // When the inherited one fails, it must be said to be **inherited**: the model never mentioned a model name in this call, and handing it the resolution
  // diagnostic raw would make it think it passed a wrong parameter and retry as-is.
  return subagentModelFailure(
    choice.inherited
      ? `This amend inherited the predecessor run's subagent model (\`${choice.text}\`), which is no longer usable. ${choice.message}\n\nPass \`subagent_model: null\` to run the revision on the session model instead.`
      : choice.message,
  );
}

/**
 * The **judgment body** of the subagent model tri-state, shared by the tool and the GUI 'settings' (the runtime's amendWorkflowRunSettings)
 * (shared resolution code, not copied). The two differ only in how failure is **told**
 * - the tool tells the model (with a `subagent_model: null` suggestion), the GUI tells a person (the diagnosis goes into the ACK's message).
 *
 * Result: `canonical` absent means 'session model'; failures carry `inherited` (the inherited one failed) and the resolution diagnosis.
 */
export function resolveAmendSubagentModelChoice(
  requested: string | null | undefined,
  inherited: string | undefined,
  catalog: ModelCatalogPort | undefined,
):
  | { ok: true; canonical?: string }
  | { ok: false; inherited: boolean; text: string; message: string } {
  if (requested === null) return { ok: true };
  const text = requested ?? inherited;
  if (text === undefined) return { ok: true };
  if (catalog === undefined) {
    return requested === undefined
      ? { ok: true, canonical: text }
      : { ok: false, inherited: false, text, message: SUBAGENT_MODEL_UNAVAILABLE };
  }
  const resolution = resolveModelReference(text, catalog.listModels());
  if (!resolution.ok) {
    return { ok: false, inherited: requested === undefined, text, message: resolution.message };
  }
  return { ok: true, canonical: resolution.canonical };
}

/** A resolution failure -> a structured business failure. The discriminating key is the message prefix (same as the other codes in this file).*/
function subagentModelFailure(message: string): ToolHandlerFailure {
  return {
    result: false,
    errorCode: AMEND_WORKFLOW_ERROR_CODE.SUBAGENT_MODEL,
    message: `workflow_subagent_model_unresolved: ${message} Nothing was stopped or created.`,
  };
}
