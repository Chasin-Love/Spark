// ============================================================
// The two run settings adjusted in the confirmation window (shared by CreateWorkflow / AmendWorkflow).
// ============================================================
// docs/dynamic-workflow/launch.md「Adjusting the settings in the window」。
//
// Three things, one implementation:
//   1. The `adjustable_settings` block `resolveInput` backfills (telling the confirmation window this agent will apply the values changed there);
//   2. Landing the response's changes into the input after approval (the executor calls here via `ToolEntry.applyInputAdjustments`);
//   3. The result-copy sentence "before approving, the user adjusted settings in the confirmation window".
//
// The shape after landing in the input is exactly `resolveInput`'s product - "a canonical form or none" "a number or none" - so
// handler, run port and journal need never know an adjustment happened; only that model-surface sentence does.

import {
  parseWorkflowSettingsAdjustment,
  type WorkflowAdjustableSettings,
  type WorkflowSettingsAdjustment,
} from "@spark/contracts";
import type {
  ToolHandlerFailure,
  ToolInputAdjustmentResult,
  ToolInputResolutionContext,
  ToolInputResolutionResult,
} from "../types.js";
import { normalizeWorkflowMaxConcurrency } from "./create-workflow-source.js";
import { resolveModelReference } from "./model-reference.js";

/** A runtime schema safeParse suffices (both tools' strict input schemas). */
interface WorkflowInputSchemaLike {
  safeParse(value: unknown): { success: boolean };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The backfill block: written only when the port is present - with no run port there will be no run, and nothing adjusted in the window could take effect. The model cell looks at the catalog port:
 * when the host cannot resolve model names, the window only offers the ceiling (failing after approval with "no model selectable here" would book a wiring gap to the user's account).
 */
export function workflowAdjustableSettings(
  context: ToolInputResolutionContext,
): WorkflowAdjustableSettings | undefined {
  const port = context.dynamicWorkflowRunPort;
  if (port === undefined) return undefined;
  // The wire key `concurrency_ceiling` predates the concept "default concurrency" and is kept for old-end compatibility; what it now carries is the default
  // concurrency D - the stepper's hint and the "equal to default = no own limit" criterion, not a maximum.
  const defaultConcurrency = port.defaultConcurrency?.();
  return {
    subagent_model: context.modelCatalogPort !== undefined,
    ...(defaultConcurrency === undefined ? {} : { concurrency_ceiling: defaultConcurrency }),
  };
}

/**
 * Adds the backfill block to a successful normalization result (unconditionally overwriting the model-given value: forging it is futile). `includeWhen` lets the caller
 * exclude shapes that open no window - AmendWorkflow's in-place concurrency adjustment normalizes to no script, hence no confirmation window.
 */
export function withWorkflowAdjustableSettings(
  resolution: ToolInputResolutionResult,
  context: ToolInputResolutionContext,
  includeWhen: (input: Record<string, unknown>) => boolean = () => true,
): ToolInputResolutionResult {
  if (!resolution.result || !isPlainRecord(resolution.input)) return resolution;
  const { adjustable_settings: _forged, ...rest } = resolution.input;
  void _forged;
  const block = includeWhen(rest) ? workflowAdjustableSettings(context) : undefined;
  return {
    result: true,
    input: block === undefined ? rest : { ...rest, adjustable_settings: block },
  };
}

/** The model picked in the window no longer resolves now (deleted, disabled, or the host has no catalog): the whole call fails, nothing starts. */
function adjustedModelFailure(errorCode: number, detail: string): ToolHandlerFailure {
  return {
    result: false,
    errorCode,
    message: `workflow_subagent_model_unresolved: the subagent model the user chose in the confirmation window cannot be used now. ${detail} Nothing was started; ask the user which model to use.`,
  };
}

/** A model picked in the window with no catalog: the backfill block already said `subagent_model: false` on such a host; this only guards clients bypassing it. */
const ADJUSTED_MODEL_WITHOUT_CATALOG = "This host cannot choose a subagent model.";

/**
 * Lands the response's changes into an already-normalized input. Three states, same rules as `AmendWorkflow`'s model surface: string -> resolved through the catalog into
 * canonical form (what the window sends is already canonical, first-tier hit); `null` -> delete the key (session model / default concurrency); number -> floored
 * to at least 1, no ceiling. A change identical to the input's original value does not count as applied (absent from `applied`), so the result copy says no empty sentence.
 */
export function applyWorkflowSettingsAdjustments(
  input: unknown,
  adjustments: Readonly<Record<string, unknown>>,
  context: ToolInputResolutionContext,
  options: { errorCode: number; schema: WorkflowInputSchemaLike },
): ToolInputAdjustmentResult {
  const adjustment = parseWorkflowSettingsAdjustment(adjustments);
  if (adjustment === undefined || !isPlainRecord(input)) return { result: true, input };
  const next: Record<string, unknown> = { ...input };
  const applied: WorkflowSettingsAdjustment = {};

  if (adjustment.subagent_model === null) {
    if (next.subagent_model !== undefined) applied.subagent_model = null;
    delete next.subagent_model;
  } else if (adjustment.subagent_model !== undefined) {
    const catalog = context.modelCatalogPort;
    if (catalog === undefined) {
      return adjustedModelFailure(options.errorCode, ADJUSTED_MODEL_WITHOUT_CATALOG);
    }
    const resolution = resolveModelReference(adjustment.subagent_model, catalog.listModels());
    if (!resolution.ok) return adjustedModelFailure(options.errorCode, resolution.message);
    if (next.subagent_model !== resolution.canonical) applied.subagent_model = resolution.canonical;
    next.subagent_model = resolution.canonical;
  }

  if (adjustment.max_concurrency === null) {
    if (next.max_concurrency !== undefined) applied.max_concurrency = null;
    delete next.max_concurrency;
  } else if (adjustment.max_concurrency !== undefined) {
    const bound = normalizeWorkflowMaxConcurrency(adjustment.max_concurrency);
    if (next.max_concurrency !== bound) applied.max_concurrency = bound;
    next.max_concurrency = bound;
  }

  // The settled input must still pass the tool's runtime schema: the handler recognizes only that one shape; adjustments get no side door.
  if (!options.schema.safeParse(next).success) {
    return {
      result: false,
      errorCode: options.errorCode,
      message:
        "workflow_settings_adjustment_invalid: the settings adjusted in the confirmation window did not produce a valid call. Nothing was started.",
    };
  }
  return Object.keys(applied).length === 0
    ? { result: true, input: next }
    : { result: true, input: next, applied };
}

/** The handler reads `context.inputAdjustments`: what the executor hands over is the `applied` above; here the shape is only re-collected once. */
export function readAppliedWorkflowSettings(
  inputAdjustments: Readonly<Record<string, unknown>> | undefined,
): WorkflowSettingsAdjustment {
  return parseWorkflowSettingsAdjustment(inputAdjustments) ?? {};
}

/**
 * The sentence in the result copy (docs/dynamic-workflow/launch.md "Adjusting the settings in the window"). The model's
 * `tool_use` block keeps the arguments it itself passed; unsaid, it would believe its requested values are in effect, and even go "correct" a run
 * running exactly as the user meant. Only the changed half is said; each of the two `null`s has its own sentence. Starts with a space, appended right after the previous sentence.
 */
export function describeWorkflowSettingsAdjustment(
  applied: WorkflowSettingsAdjustment,
  defaultConcurrency: number | undefined,
): string {
  const halves: string[] = [];
  if (applied.subagent_model === null) {
    halves.push("subagents are back on the session model");
  } else if (applied.subagent_model !== undefined) {
    halves.push(
      `subagents run on ${applied.subagent_model} (the main agent stays on the session model)`,
    );
  }
  if (applied.max_concurrency === null) {
    halves.push("the limit on subagents at once is back to the default");
  } else if (applied.max_concurrency !== undefined) {
    const subject =
      applied.max_concurrency === 1
        ? "1 subagent runs"
        : `${applied.max_concurrency} subagents run`;
    halves.push(
      `at most ${subject} at once${defaultConcurrency === undefined ? "" : ` (the default is ${defaultConcurrency})`}`,
    );
  }
  if (halves.length === 0) return "";
  return ` Before approving, the user adjusted the settings in the confirmation window: ${halves.join("; ")}.`;
}

/**
 * The three settings sentences in the result copy: the adjustment sentence first; the unadjusted item keeps its own sentence as usual (the item the adjustment sentence
 * already spoke for is not repeated). Shared by both tools, so the same fact reads as the same sentence in both results.
 */
export function describeWorkflowRunSettings(options: {
  applied: WorkflowSettingsAdjustment;
  defaultConcurrency: number | undefined;
  describeLimit: () => string;
  describeModel: () => string;
  /**
   * The sentence about the models the script names (listing all bindings): the window cannot change them, so it always appears, letting the model's next call
   * paste every canonical string back verbatim.
   */
  describeScriptModels?: () => string;
}): string {
  const { applied, defaultConcurrency } = options;
  return [
    describeWorkflowSettingsAdjustment(applied, defaultConcurrency),
    applied.max_concurrency === undefined ? options.describeLimit() : "",
    applied.subagent_model === undefined ? options.describeModel() : "",
    options.describeScriptModels?.() ?? "",
  ].join("");
}
