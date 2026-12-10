// ============================================================
// The workflow-actor model face (run selection / journal pin -> the AgentRuntime model config)
// ============================================================
//
// The persona model tier (`model?: "main" | "lite"`) has retired. The host has had no lite-model source since the provider rework,
// and "lite" and "main" have long walked the same road - inheriting the parent-session current model.
//
// So this module answers exactly one question: **which model should this actor session run on**. Four sources, in priority order:
// the model the persona names (the script `agent(…, { model })`, resolved through the run-launched binding table;
// docs/dynamic-workflow/authoring.md "Choosing a model per subagent") > this-run `subagentModel`
// (the `subagent_model` of `CreateWorkflow` / `AmendWorkflow`, docs/dynamic-workflow/launch.md) >
// the resume pin (the model actually run last time, from the journal) > the parent-session current model.
//
// Addendum 2026-09-26: the persona model is back, but not as the retired tier - the script writes a concrete model name, resolved at launch
// against the model catalog into a binding table, and here we only look the table up ({@link resolveActorPersonaModel}).
// A sibling module of workflow-actor-tools.ts on the same seam: one gives the tool face, one gives the model face,
// both unfolded by the driver-side runtime factory when building the AgentRuntime.

import type { ModelSelection } from "@spark/shared/model-selection";
import { parseModelPickerValue } from "@spark/shared/model-selection";
import { parseProviderQualifiedModelSelection } from "./provider-registry-selection.js";

/** The host-side facts the model-face resolution needs. */
interface WorkflowActorModelHost {
  /**
   * The parent-session **current** model selection (`runtime.getSessionModelSelection()`). Useful only when there is no run-level selection:
   * compared with the pin (judging "is the pinned model exactly the current main model", deciding whether the pin branch should really
   * override). Absent while the parent session has no selection yet.
   */
  parentSelection?: ModelSelection | undefined;
  /**
   * This-run own sub-agent model (the `subagent_model` of `CreateWorkflow` / `AmendWorkflow`, read back from the journal
   * `run-launched` event). **A whole selection**, reasoning
   * tier included - when the user says "sub-agents run GLM-5.3-Flash$high", that tier is part of the selection and must not be dropped here.
   *
   * Position: **highest**. It is the user explicit statement about this particular run; when present, the pin and the parent model are only the defaults it meant to replace
   * (see the function comment below). The main agent is unaffected - it describes sub-agents only.
   */
  runSelection?: ModelSelection | undefined;
  /**
   * The model this actor persona names, already resolved through this-run binding table into a whole selection (reasoning tier included;
   * {@link resolveActorPersonaModel}). Position: **highest** - it is the choice written down for this one sub-agent, with bindings the user approved
   * in the confirmation window, more specific than "the run-wide sub-agent default model".
   */
  actorSelection?: ModelSelection | undefined;
}

/** The model-face slice of AgentRuntimeConfig. */
interface WorkflowActorModelPolicy {
  /**
   * The overrides unfolded into AgentRuntimeConfig. **An empty object means "no override"**: the child-runtime baseline is already
   * the parent-session model selection (script-workflow-child-runtime.ts), so with neither a run selection nor a pin, writing nothing
   * is exactly inheriting the parent model.
   */
  configOverrides: {
    modelSelection?: ModelSelection;
  };
}

/**
 * Thrown when the pinned model cannot be constructed. Carries the pin itself: whoever investigates needs to know which model the journal pinned,
 * not to guess from a generic "invalid model reference" message.
 */
export class WorkflowActorPinnedModelError extends Error {
  readonly pinnedModel: string;

  constructor(pinnedModel: string, cause?: unknown) {
    super(`Cannot construct the model pinned for this subagent: ${pinnedModel}`);
    this.name = "WorkflowActorPinnedModelError";
    this.pinnedModel = pinnedModel;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/**
 * The persona named a model this-run binding table does not have. Only a type assertion bypassing the compiler 9010 rule can reach here
 * (compile time guarantees the name set is closed, and the whole table was resolved at launch); carrying the name and the names the table has tells the investigator which script
 * line and what is missing. Rather fail loudly - quietly falling back to the run sub-agent model would run a model the user never approved.
 */
export class WorkflowActorModelUnboundError extends Error {
  readonly modelName: string;

  constructor(modelName: string, bound: readonly string[]) {
    super(
      `This subagent's persona names the model "${modelName}", which the run did not resolve at launch` +
        (bound.length === 0
          ? " (the script named no models)."
          : ` (it resolved: ${bound.map((name) => `"${name}"`).join(", ")}).`),
    );
    this.name = "WorkflowActorModelUnboundError";
    this.modelName = modelName;
  }
}

/**
 * The persona model name -> a whole selection (docs/dynamic-workflow/launch.md "Models the script names"). Pure function.
 *
 * Names look the table up **verbatim**: lowering flattens `model("x")` into `"x"`, what the persona carries is exactly the string the script wrote,
 * and the table key is that too. When the persona names no model, return undefined (handed to the run selection / pin / parent model).
 */
export function resolveActorPersonaModel(
  personaModel: string | undefined,
  bindings: Readonly<Record<string, string>> | undefined,
): ModelSelection | undefined {
  if (personaModel === undefined) return undefined;
  const canonical = bindings?.[personaModel];
  if (canonical === undefined) {
    throw new WorkflowActorModelUnboundError(personaModel, Object.keys(bindings ?? {}));
  }
  return parseModelPickerValue(canonical);
}

/**
 * Map the persona model, the run selection, and the journal pin into the AgentRuntime model config. Pure function.
 *
 * `pinnedModel` is the `resolvedModel` (`providerId/modelId`) this actor recorded in the journal;
 * only a resume (including the seed an amend-resume inherits from the predecessor) carries it.
 *
 * Priority: **the persona-named model > this-run `subagentModel` > the resume pin > the parent-session current model**.
 *
 * | run selection | pin | resolution result |
 * |---|---|---|
 * | present | any (including malformed, unparsed) | override with the run selection (whole, reasoning tier included) |
 * | absent | absent | no override (the parent-session current model) |
 * | absent | = parent-session current model | no override (what is pinned is the current main model) |
 * | absent | != parent-session current model | override with the selection resolved from the pin |
 * | absent | malformed (missing the provider segment) | {@link WorkflowActorPinnedModelError} |
 *
 * **Omitted means inherit; an explicit value means replace.** The resume / amend `resolveInput` already applies this rule to `subagentModel` and
 * `max_concurrency`; the pin is the same rule applied to the **implicit default**: for a run without a `subagentModel`,
 * a sub-agent default is not "the parent-session current model" but "the model this sub-agent actually ran last time". Once a run has
 * a `subagentModel`, there is no default to inherit, and the pin has nothing to say. So the pin ranks below the run selection - it guards against
 * silent drift, while `AmendWorkflow` with `subagent_model` is exactly the explicit, user-visible decision (both the confirmation window and
 * the tool output say "Subagents run on …"). Previously the pin ranked above the run selection, and every
 * continuation sub-agent with live work ran on the predecessor model, while `run-launched` and the confirmation window said another.
 * That model-switch history is not lost: the new run own `dwf_actor` rows record the new selection, the predecessor rows still hold the old model, and lineage
 * thereby preserves "at which run it was switched".
 *
 * Why the pin exists - it is **the persisted half of the persona freeze invariant**: the persona freezes at `agent()` time,
 * and resume rebuilds actors from the journal. Without the pin, a parent session switching its main model between two runs would,
 * mid-transcript, **silently change an already-frozen identity**: the first-half asks produced by model X, the post-resume ones
 * by model Y, with nothing anywhere recording that the identity changed.
 *
 * **The v1 pin-miss policy (the path without a run selection): rather fail than silently switch models.** When the pin points at a model the host
 * can no longer construct (the provider is gone, the model retired), this function does **not fall back** to the parent-session model - that fallback is exactly
 * the silent identity change the pin exists to prevent. A malformed pin fails right here with {@link WorkflowActorPinnedModelError};
 * while a "well-formed but no longer on the host" model cannot be detected at session-build time (detecting it would take touching the host Registry, machinery
 * this pure function deliberately does not import), and it surfaces as a node-level error at the **first ask** model call - an accepted
 * trade: a slightly later loud failure beats quietly switching to another model and running on. To switch models at resume, there is exactly one road:
 * `AmendWorkflow` with `subagent_model`, which is exactly the run-selection branch.
 *
 * This function does **not produce** the fact "which model it finally ran on": that fact must land in the journal, and the authority is the built child
 * runtime itself (`runtime.getSessionModelSelection()`). Letting the runtime speak avoids skews like "the policy thought
 * it picked A while the runtime actually ran B" - the kind only two places each computing once can produce. Persistence: see
 * `journalActorResolvedModel` in dynamic-workflow-run-launch.ts.
 */
export function workflowActorModelPolicy(
  host: WorkflowActorModelHost,
  pinnedModel?: string,
): WorkflowActorModelPolicy {
  // The persona named a model: it is this sub-agent explicit selection, and the run selection and the pin are only the defaults it replaces.
  if (host.actorSelection !== undefined) {
    return { configOverrides: { modelSelection: host.actorSelection } };
  }
  // A run selection present: override wholesale; the pin is not even parsed - it is only the default this run replaces.
  if (host.runSelection !== undefined) {
    return { configOverrides: { modelSelection: host.runSelection } };
  }
  if (pinnedModel === undefined) return { configOverrides: {} };
  const pinned = parsePinnedModel(pinnedModel);
  // What is pinned is exactly the parent-session current model: let the child-runtime baseline express it. "No override" is the **stronger**
  // expression - the baseline inherits the reasoning options along, while an identity override would swap them for an equivalent missing the options.
  if (host.parentSelection !== undefined && sameModelIdentity(pinned, host.parentSelection)) {
    return { configOverrides: {} };
  }
  // The parent session switched its main model between two runs. Still hold the pin - a silent model switch is exactly what the pin prevents; to switch,
  // walk the AmendWorkflow subagent_model road (the branch above).
  // The reasoning options are not recomputed on this path: the pin guards the **model identity** (providerId/modelId), and the journal records only those two segments.
  return { configOverrides: { modelSelection: pinned } };
}

/** The pin comparison looks only at the two identity segments: the journal records only `providerId/modelId`, and options are not part of identity. */
function sameModelIdentity(a: ModelSelection, b: ModelSelection): boolean {
  return a.providerId === b.providerId && a.modelId === b.modelId;
}

/**
 * Resolve the pin in the journal. **No default provider**: the pin is a `providerId/modelId` this machine wrote;
 * a missing provider segment means this record was not written in that format (or was modified), and filling it with the parent-session provider
 * would guess a new identity - exactly what the pin prevents. Rather fail loudly.
 */
function parsePinnedModel(pinnedModel: string): ModelSelection {
  const parsed = parseProviderQualifiedModelSelection(pinnedModel);
  if (parsed === undefined) throw new WorkflowActorPinnedModelError(pinnedModel);
  return parsed;
}
