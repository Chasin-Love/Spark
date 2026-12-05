// ============================================================
// Models the script names: resolved into a binding table, unresolvable ones reported as 9011 (shared by CreateWorkflow / AmendWorkflow / direct launch / GUI config).
// ============================================================
// See docs/dynamic-workflow/launch.md "Models the script names" and the compiler's guarantee that the model names a script can hand to subagents form a closed set (9010);
// docs/dynamic-workflow/authoring.md「Choosing a model per subagent」。
//
// the analysis hands them out as `modelReferences`.
// Here is the half the compiler cannot do - resolving each name against **this machine's** model catalog:
//
//   - `resolveInput` writes the resolved ones into the input's `model_bindings` (verbatim name -> canonical string);
//   - `prepareApproval` opens no window when a name has no binding;
//   - the handler reports unbound names as 9011 diagnostics, down the "won't compile" path (file lines, edit the file, resubmit via `path`).
//
// An unresolvable name is **not** the call's business failure (unlike an unresolvable `subagent_model`): it lives in the script, and what changes is the
// script file, so it must look exactly like a compile error, not a line telling the model to change its arguments.

import {
  MODEL_UNRESOLVED_CODE,
  type AnalyzeResult,
  type ModelReference,
} from "@spark/dynamic-workflow";
import type { CreateWorkflowDiagnostic, ModelCatalogPort, ModelSelection } from "@spark/contracts";
import { parseModelPickerValue } from "@spark/shared/model-selection";
import type { ToolInputResolutionResult } from "../types.js";
import { analyzeScript } from "./workflow-script-analysis.js";
import { resolveModelReference } from "./model-reference.js";

/** Name -> canonical string `providerId/modelId[$level]`. */
export type ScriptModelBindings = Record<string, string>;

/** Each name's 9011 copy when the host has no model catalog (the script-side fix, not the argument-side one). */
export const SCRIPT_MODELS_UNAVAILABLE =
  "This host cannot choose models; remove `model` from the personas (the subagents then run on the run's subagent model).";

/**
 * The result of resolving one name. `inherited` present means the binding was carried over from a predecessor (`AmendWorkflow` / GUI config):
 * that branch resolves the canonical string the predecessor recorded, and its failure copy must say "the carried-over model is gone", or the model will go fix a
 * name it never wrote wrong.
 */
type NameResolution = { ok: true; canonical: string } | { ok: false; message: string };

function resolveName(
  name: string,
  catalog: ModelCatalogPort | undefined,
  inherited: ScriptModelBindings | undefined,
): NameResolution {
  if (catalog === undefined) return { ok: false, message: SCRIPT_MODELS_UNAVAILABLE };
  const entries = catalog.listModels();
  const previous = inherited?.[name];
  if (previous !== undefined) {
    // A binding carried over from a predecessor: what is resolved is the canonical string it recorded (first tier hit), not the name itself - if the user swapped the model
    // for this name in the predecessor's confirmation window, re-resolving the name would silently undo that choice.
    const resolution = resolveModelReference(previous, entries);
    if (resolution.ok) return { ok: true, canonical: resolution.canonical };
    return {
      ok: false,
      message: `"${name}" keeps the model the amended run bound it to, ${previous}, which cannot be used now. ${resolution.message}`,
    };
  }
  const resolution = resolveModelReference(name, entries);
  if (resolution.ok) return { ok: true, canonical: resolution.canonical };
  return {
    ok: false,
    message: `The model "${name}" named in the script cannot be used: ${resolution.message}`,
  };
}

/** The deduplicated names, in first-appearance order (the confirmation window's rows and the result copy's name list both use this order). */
export function distinctModelNames(references: readonly ModelReference[]): string[] {
  return [...new Set(references.map((reference) => reference.name))];
}

/**
 * Resolves every name the script names into a binding table. Only resolvable ones enter; unresolvable ones stay out - `prepareApproval` and the
 * handler both go by "a name has no binding", so a failure needs no second carrier.
 */
export function resolveScriptModelBindings(
  names: readonly string[],
  catalog: ModelCatalogPort | undefined,
  inherited?: ScriptModelBindings,
): ScriptModelBindings {
  const bindings: ScriptModelBindings = {};
  for (const name of names) {
    const resolution = resolveName(name, catalog, inherited);
    if (resolution.ok) bindings[name] = resolution.canonical;
  }
  return bindings;
}

/**
 * `resolveInput`'s last step: compiles the normalized script (single-slot memoization makes the later two compiles free) and writes `model_bindings`
 * into the input. **Unconditionally overwrites** the model-given value (the same posture as `adjustable_settings`: forging it is futile); the whole key is absent
 * when the script won't compile or names no model.
 */
export function withScriptModelBindings(
  input: Record<string, unknown>,
  catalog: ModelCatalogPort | undefined,
  inherited?: ScriptModelBindings,
): Record<string, unknown> {
  const { model_bindings: _forged, ...rest } = input;
  void _forged;
  const script = rest.script;
  if (typeof script !== "string") return rest;
  const analysis = analyzeScript(script);
  if (!analysis.ok) return rest;
  const names = distinctModelNames(analysis.modelReferences);
  if (names.length === 0) return rest;
  const bindings = resolveScriptModelBindings(names, catalog, inherited);
  return Object.keys(bindings).length === 0 ? rest : { ...rest, model_bindings: bindings };
}

/** {@link withScriptModelBindings} applied over one normalization result: failures pass through as-is, a success's input gains the binding table. */
export function withScriptModelBindingsResolved(
  resolution: ToolInputResolutionResult,
  catalog: ModelCatalogPort | undefined,
  inherited?: ScriptModelBindings,
): ToolInputResolutionResult {
  if (!resolution.result) return resolution;
  const input = resolution.input;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return resolution;
  return {
    result: true,
    input: withScriptModelBindings(input as Record<string, unknown>, catalog, inherited),
  };
}

/** The binding table in the input (the one `resolveInput` wrote; if a hook broke its shape, treat it as absent). */
export function readScriptModelBindings(input: unknown): ScriptModelBindings {
  if (typeof input !== "object" || input === null) return {};
  const raw = (input as { model_bindings?: unknown }).model_bindings;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const bindings: ScriptModelBindings = {};
  for (const [name, canonical] of Object.entries(raw)) {
    if (typeof canonical === "string") bindings[name] = canonical;
  }
  return bindings;
}

/** Whether every name the script names has a binding (`prepareApproval` decides from this whether to open the window). */
export function allScriptModelsBound(
  analysis: AnalyzeResult,
  bindings: ScriptModelBindings,
): boolean {
  return analysis.modelReferences.every((reference) => bindings[reference.name] !== undefined);
}

/**
 * Unbound names -> 9011 diagnostics, **one per name**, placed at its first occurrence. Reporting every occurrence would repeat the up-to-forty-line
 * candidate list N times; a name fixed at one spot is fixed everywhere, so one report suffices. The copy comes from re-resolving (the handler holds the catalog),
 * so `resolveInput` need not stuff failure copy into the input.
 */
export function unresolvedScriptModelDiagnostics(
  analysis: AnalyzeResult,
  bindings: ScriptModelBindings,
  catalog: ModelCatalogPort | undefined,
  inherited?: ScriptModelBindings,
): CreateWorkflowDiagnostic[] {
  const diagnostics: CreateWorkflowDiagnostic[] = [];
  const reported = new Set<string>();
  for (const reference of analysis.modelReferences) {
    if (bindings[reference.name] !== undefined || reported.has(reference.name)) continue;
    reported.add(reference.name);
    const resolution = resolveName(reference.name, catalog, inherited);
    diagnostics.push({
      code: MODEL_UNRESOLVED_CODE,
      line: reference.line,
      column: reference.column,
      // Resolvable here means the catalog changed after resolveInput (a provider was just added back). Still reported:
      // the window the user approved (or the one never opened) does not contain this model; quietly using it would be a choice nobody reviewed.
      message: resolution.ok
        ? `The model "${reference.name}" became available only after this call was checked; submit the script again.`
        : resolution.message,
    });
  }
  return diagnostics;
}

/** Binding table -> the structured selections the port wants. An unresolvable canonical string is a wiring fault (whatever `resolveInput` wrote resolves). */
export function scriptModelSelections(
  bindings: ScriptModelBindings,
): Record<string, ModelSelection> | undefined {
  const names = Object.keys(bindings);
  if (names.length === 0) return undefined;
  const selections: Record<string, ModelSelection> = {};
  for (const name of names) {
    try {
      selections[name] = parseModelPickerValue(bindings[name]!);
    } catch (cause) {
      throw new Error(`workflow model_bindings reached the handler un-canonicalised: ${name}`, {
        cause,
      });
    }
  }
  return selections;
}

/**
 * The sentence in the result copy (docs/dynamic-workflow/launch.md "Models the script names"): it states the canonical strings,
 * which the model can paste verbatim into the next call. Appears only when the table is non-empty; starts with a space, following the settings sentence.
 */
export function describeScriptModelBindings(bindings: ScriptModelBindings): string {
  const entries = Object.entries(bindings);
  if (entries.length === 0) return "";
  const pairs = entries.map(([name, canonical]) => `"${name}" = ${canonical}`);
  return ` Models named in the script: ${pairs.join("; ")}.`;
}

/**
 * The two launch paths without a confirmation window (hub direct launch, GUI config) do it in one step: resolve all names, hand out the port's selections and
 * the unbound names' 9011s. When `unbound` is non-empty the caller refuses and `selections` goes unused.
 */
export function bindScriptModels(
  analysis: AnalyzeResult,
  catalog: ModelCatalogPort | undefined,
  inherited?: ScriptModelBindings,
): {
  selections: Record<string, ModelSelection> | undefined;
  unbound: CreateWorkflowDiagnostic[];
} {
  const bindings = resolveScriptModelBindings(
    distinctModelNames(analysis.modelReferences),
    catalog,
    inherited,
  );
  const unbound = unresolvedScriptModelDiagnostics(analysis, bindings, catalog, inherited);
  return { selections: unbound.length > 0 ? undefined : scriptModelSelections(bindings), unbound };
}
