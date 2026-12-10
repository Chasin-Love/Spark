// ============================================================
// CreateWorkflow - input validation and normalization
// ============================================================
//
// This module is where **two sources converge into one script**, and the whole flow's only disk read. The convergence point must stay single:
// put it back in the handler and it would gradually tangle with the handler's branches, and the next person would naturally open a 'saved runs handled
// specially' fork, whose first victim is the confirmation window - it would start showing bytes different from what will execute.

import {
  CREATE_WORKFLOW_ARGS_WITHOUT_PATH_ERROR,
  CREATE_WORKFLOW_SOURCE_CONFLICT_ERROR,
  CREATE_WORKFLOW_SOURCE_MISSING_ERROR,
  CreateWorkflowInputSchema,
  type CreateWorkflowInput,
  type ModelCatalogPort,
  type SavedWorkflowArgsDeclaration,
  type SavedWorkflowScope,
} from "@spark/contracts";
import type { ToolHandlerFailure, ToolInputResolutionResult } from "../types.js";
import { resolveModelReference } from "./model-reference.js";
import {
  listSavedWorkflows,
  resolveSavedWorkflow,
  validateWorkflowArgs,
} from "./saved-workflows/index.js";
import { writeWorkflowDraft } from "./workflow-drafts.js";
import { readWorkflowScriptFile } from "./workflow-path-source.js";

/** The business-failure error code, same shape as the existing handler-failure convention (confirmation-window adjustment failures use it too).*/
export const CREATE_WORKFLOW_FAILURE_CODE = 400;

function failure(message: string): ToolHandlerFailure {
  return { result: false, errorCode: CREATE_WORKFLOW_FAILURE_CODE, message };
}

/**
 * One of three sources (plus '`args` travels only with `path`'), binding only on **model-sent** input.
 *
 * This cannot go into zod: after normalization, `script` coexisting with `saved` / `path` is a legal execution state, and the schema would
 * blow it up on the handler's parse and the post-hook second validation - and only on the non-inline path.
 */
export function validateCreateWorkflowSource(
  input: unknown,
): { result: true } | ToolHandlerFailure {
  const parsed = CreateWorkflowInputSchema.safeParse(input);
  // The schema's own failures were already settled by the executor earlier; here only the XOR is judged.
  if (!parsed.success) return { result: true };
  const sources = [parsed.data.script, parsed.data.saved, parsed.data.path].filter(
    (source) => source !== undefined,
  );
  // 'None given' and 'too many given' report separately: none-given is mostly parameter JSON that failed to parse and was recovered by the adapter into `{}`
  // (see WORKFLOW_SOURCE_MISSING_HINT); merged into one sentence, a model that did write a script could not read the cause.
  if (sources.length === 0) return failure(CREATE_WORKFLOW_SOURCE_MISSING_ERROR);
  if (sources.length > 1) return failure(CREATE_WORKFLOW_SOURCE_CONFLICT_ERROR);
  // `args` comes and goes with `path`: a saved definition's arguments go through `saved.args`; an inline script has no declarations to validate against. Silently
  // ignoring them would let the caller believe the arguments took effect while the script reads an empty `args`.
  if (parsed.data.args !== undefined && parsed.data.path === undefined) {
    return failure(CREATE_WORKFLOW_ARGS_WITHOUT_PATH_ERROR);
  }
  return { result: true };
}

/**
 * The concurrency cap's normalization (docs/dynamic-workflow/concurrency.md 'Two bounds on a run'): floored, at least 1,
 * **no upper limit**. The default concurrency D is a starting point, not a ceiling - a user wanting 40 gets 40, above D counts the same as below;
 * what truly guards the provider is the process-level governor's 429 feedback, not the machine's core count.
 *
 * `CreateWorkflow`, `AmendWorkflow`, confirmation-window adjustments and the GUI settings share this function: one number normalizing into
 * different results across paths is the kind of inconsistency found only when a user changes concurrency once.
 */
export function normalizeWorkflowMaxConcurrency(value: number): number {
  // The value already passed the schema (positive integer), yet the lower bound is written out: this helper is several paths' shared entry, and a schema swap
  // must not let 0, negatives or decimals through ('3.7 in-flight asks' is meaningless, and ceiling would silently exceed the user's number).
  return Math.max(1, Math.floor(value));
}

/**
 * The subagent model's normalization result: the resolved canonical form, or a business failure.
 *
 * The discriminant uses `result` rather than a home-made `ok`: the call site must be able to `return` the failure as-is, and
 * `ToolHandlerFailure`'s discriminant is exactly `result: false`.
 */
type SubagentModelResolution = { result: true; canonical?: string } | ToolHandlerFailure;

/**
 * Resolves `subagent_model` into canonical form (the `CreateWorkflow` half; `AmendWorkflow`'s tri-state lives in
 * amend-workflow.ts, both sharing `resolveModelReference`).
 *
 * When the port is absent and the field present, **refuse explicitly**, never pass silently: a string the host cannot resolve travels on and finally
 * blows up when the subagent first speaks - far past the user's confirmation, and looking like the model's fault by then.
 */
function resolveCreateSubagentModel(
  requested: string | undefined,
  catalog: ModelCatalogPort | undefined,
): SubagentModelResolution {
  if (requested === undefined) return { result: true };
  if (catalog === undefined) return failure(SUBAGENT_MODEL_UNAVAILABLE);
  const resolution = resolveModelReference(requested, catalog.listModels());
  // Unresolvable fails the whole call: nothing started, no confirmation window opened (the same path as 'the saved definition does not exist').
  if (!resolution.ok) return failure(resolution.message);
  return { result: true, canonical: resolution.canonical };
}

/** The refusal copy when the host has no model catalog (shared by `AmendWorkflow`, hence a constant, not an inline string).*/
export const SUBAGENT_MODEL_UNAVAILABLE =
  "This host cannot choose a subagent model; omit subagent_model.";

/**
 * Normalizes the input into the execution fact. The inline source is the **identity function** (not one disk operation); the saved source resolves the file,
 * validates the arguments, backfills defaults, writes the next working copy, producing `{name, script, saved: {name, args, path, scope,
 * draft}}`; the `path` source reads that file (stripping the metadata block when present and validating `args` against it), producing
 * `{name, script, path, args?, script_line_offset?}`。
 *
 * After normalization `script` is necessarily present, so downstream (hooks, permission rules, prepareApproval, the handler) is one piece of code for all three
 * sources. `saved` / `path` are thereafter only **provenance**: the run label's fallback, argument persistence and
 * script-file recording read them; execution reads not one byte of them.
 *
 * `catalog` is this machine's model catalog (`context.modelCatalogPort`, absent meaning no model can be chosen). `max_concurrency` and
 * `subagent_model` are both top-level fields, handled the same across the three sources.
 */
export async function resolveCreateWorkflowInput(
  input: unknown,
  cwd: string,
  catalog?: ModelCatalogPort,
): Promise<ToolInputResolutionResult> {
  const parsed = CreateWorkflowInputSchema.safeParse(input);
  if (!parsed.success) return { result: true, input };
  const model: CreateWorkflowInput = parsed.data;
  const requested = model.max_concurrency;

  // Model resolution ranks before the disk read: one piece of code for all three sources, and an unresolvable call should not scan the disk first.
  const subagentModel = resolveCreateSubagentModel(model.subagent_model, catalog);
  if (!subagentModel.result) return subagentModel;
  const subagentModelField =
    subagentModel.canonical === undefined ? {} : { subagent_model: subagentModel.canonical };
  const boundField =
    requested === undefined ? {} : { max_concurrency: normalizeWorkflowMaxConcurrency(requested) };

  if (model.path !== undefined) {
    return resolvePathSource(model, model.path, cwd, {
      ...boundField,
      ...subagentModelField,
    });
  }

  // Inline: identity. The inline path must not touch the disk once - that is the testable form of 'zero regression'.
  if (model.saved === undefined) {
    // Both exceptions are 'rewriting it needs no disk, and without the rewrite the confirmation window shows something other than what will take effect': a concurrency
    // cap needing flooring, and a model name not yet normalized into canonical form. With neither touched, it stays byte-for-byte identical.
    const normalized =
      requested === undefined ? undefined : normalizeWorkflowMaxConcurrency(requested);
    // The model name is compared against the **raw** input, not `model.subagent_model`: the schema carries `.trim()`, so a string with
    // surrounding whitespace resolves equal to the canonical form, and an identity pass-through would show that whitespace in the confirmation window.
    const rawSubagentModel = (input as { subagent_model?: unknown } | null)?.subagent_model;
    if (normalized === requested && subagentModel.canonical === rawSubagentModel) {
      return { result: true, input };
    }
    return {
      result: true,
      input: {
        ...model,
        ...(normalized === undefined ? {} : { max_concurrency: normalized }),
        ...subagentModelField,
      } satisfies CreateWorkflowInput,
    };
  }

  const found = resolveSavedWorkflow({ cwd, name: model.saved.name, scope: model.saved.scope });
  if (!found.ok) return describeResolveFailure(model.saved.name, found, cwd, model.saved.scope);

  const validated = validateWorkflowArgs(found.meta.args, model.saved.args);
  if (!validated.ok) {
    return failure(
      [
        `The arguments for saved workflow '${model.saved.name}' are not valid:`,
        ...validated.errors.map((error) => `- ${error}`),
        "",
        describeArgsDeclaration(`'${found.name}'`, found.meta.args),
      ].join("\n"),
    );
  }

  // The working copy is written right after this one read, writing **the very bytes just read** (metadata block included), so no
  // second read can diverge from it. The definition itself never changes for a run: what the model edits is this copy.
  const draft = await writeWorkflowDraft({
    cwd,
    name: model.name ?? found.name,
    source: found.source,
  });

  return {
    result: true,
    input: {
      // With no display name given, the saved name is used: runs enumerated across sessions still tell which workflow they are, instead of
      // a bare runId. `readWorkflowName`'s existing read rule (reads input.name) therefore hits as-is.
      name: model.name ?? found.name,
      // The verbatim script body. The old desktop's `readWorkflowScript(raw.script)` therefore hits **by construction** -
      // not by compatibility handling.
      script: found.script,
      saved: {
        name: found.name,
        args: validated.args,
        path: found.path,
        scope: found.scope,
        // When the draft cannot be written, the field is absent wholesale (best effort), and the model side falls back to the old copy.
        ...(draft === undefined ? {} : { draft: draft.path }),
      },
      // The copy carries the metadata block byte for byte, so a diagnostic's file lines must skip the block's lines.
      ...(found.bodyLineOffset === 0 ? {} : { script_line_offset: found.bodyLineOffset }),
      ...boundField,
      // The saved branch assembles a fresh input from scratch, so every top-level field must be named here once, or it is
      // silently dropped - and 'dropped only on the saved path' is the kind of loss hardest to notice.
      ...subagentModelField,
    } satisfies CreateWorkflowInput,
  };
}

/**
 * The `path` source's normalization.
 *
 * No draft is written: the file already is the working copy; copying it again would only leave the model not knowing which to edit next.
 *
 * A file with a metadata block parses as a saved definition, `args` validated against the block's declarations (defaults filled in); a file without a block is wholly
 * script, and giving `args` then is an error - no declaration exists to validate them, and silently dropping them would let the caller believe they took effect.
 */
async function resolvePathSource(
  model: CreateWorkflowInput,
  inputPath: string,
  cwd: string,
  extraFields: { max_concurrency?: number; subagent_model?: string },
): Promise<ToolInputResolutionResult> {
  const read = await readWorkflowScriptFile({ cwd, inputPath });
  if (!read.ok) return failure(read.message);
  const file = read.file;

  if (file.meta === undefined && model.args !== undefined) {
    return failure(
      `The workflow script file ${file.described} declares no arguments (it has no \`/* zcode-workflow\` metadata block), so it takes none. Drop \`args\`, or add a block declaring them.`,
    );
  }

  const validated = validateWorkflowArgs(file.meta?.args, model.args);
  if (!validated.ok) {
    return failure(
      [
        `The arguments for the workflow script file ${file.described} are not valid:`,
        ...validated.errors.map((error) => `- ${error}`),
        "",
        describeArgsDeclaration(file.described, file.meta?.args),
      ].join("\n"),
    );
  }

  return {
    result: true,
    input: {
      // The same discipline as the saved branch: a fresh input is assembled from scratch here, and every top-level field must be named once.
      ...(model.name === undefined ? {} : { name: model.name }),
      script: file.script,
      path: file.path,
      // With empty declarations, the arguments are always `{}`; no hollow keys are made, keeping the same shape as an inline run's 'no arguments'.
      ...(Object.keys(validated.args).length === 0 ? {} : { args: validated.args }),
      ...(file.bodyLineOffset === 0 ? {} : { script_line_offset: file.bodyLineOffset }),
      ...extraFields,
    } satisfies CreateWorkflowInput,
  };
}

/**
 * The resolution failure's explanation. When not found, **list the actually available names** (with scope labels): the most useful
 * next-step information after the model guesses a wrong name is the correct batch, or it will only guess again.
 *
 * The not-found copy comes in two tiers: with `scope` given, 'none under that scope'; without, 'none anywhere' - both list the names
 * in both archives, so the model can see whether the one it wants sits in the other tier.
 */
function describeResolveFailure(
  name: string,
  found: Exclude<ReturnType<typeof resolveSavedWorkflow>, { ok: true }>,
  cwd: string,
  scope: SavedWorkflowScope | undefined,
): ToolHandlerFailure {
  if (found.reason === "invalid_name") {
    return failure(`'${name}' is not a usable workflow name: ${found.detail}`);
  }
  if (found.reason === "parse_error") {
    return failure(
      [
        `The saved workflow '${name}' at ${found.path} could not be read: ${found.detail}`,
        "",
        "Its metadata block is malformed — most likely hand-edited. Fix the file, or save the workflow again.",
      ].join("\n"),
    );
  }
  if (found.reason === "read_error") {
    return failure(
      `The saved workflow '${name}' at ${found.path} could not be read: ${found.detail}`,
    );
  }

  const headline =
    scope === undefined
      ? `No saved workflow named '${name}' in this project or globally.`
      : `No ${scope} workflow named '${name}'.`;
  return failure(`${headline}\n\n${describeAvailableWorkflows(cwd)}`);
}

/**
 * The actually available names in the two archives, each with a scope label. Every root is scanned in a directed way (no shadowing), so global definitions
 * shadowed by the project archive also appear in the list - from it the model learns it must pass `scope: "global"` to get one.
 */
function describeAvailableWorkflows(cwd: string): string {
  const project = listSavedWorkflows({ cwd, scope: "project" }).entries;
  const global = listSavedWorkflows({ cwd, scope: "global" }).entries;
  const tagged = [
    ...project.map((entry) => `${entry.name} (project)`),
    ...global.map((entry) => `${entry.name} (global)`),
  ];
  if (tagged.length === 0) {
    return "There are no saved workflows yet, in this project or globally. Use SaveWorkflow to create one, or pass an inline `script` instead.";
  }
  return `Available saved workflows: ${tagged.join(", ")}. Use ListSavedWorkflows for their descriptions.`;
}

/** A compact restatement of the parameter declarations, appended after an argument validation failure, so the model fixes it in one pass instead of guessing another round.*/
function describeArgsDeclaration(
  label: string,
  args: SavedWorkflowArgsDeclaration | undefined,
): string {
  const declared = Object.entries(args ?? {});
  if (declared.length === 0) return `${label} declares no arguments.`;
  return [
    `${label} declares:`,
    ...declared.map(([key, spec]) => {
      const notes = [
        spec.type,
        spec.required === true ? "required" : "optional",
        spec.default === undefined ? undefined : `default ${JSON.stringify(spec.default)}`,
      ].filter((note) => note !== undefined);
      return `- ${key} (${notes.join(", ")})${spec.description === undefined ? "" : `: ${spec.description}`}`;
    }),
  ].join("\n");
}
