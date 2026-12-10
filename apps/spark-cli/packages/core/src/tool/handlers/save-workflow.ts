// ============================================================
// SaveWorkflow Tool Handler
// ============================================================
// Stores a dwf script with its metadata as a reusable definition in the project.
//
// Deliberately isomorphic to CreateWorkflow, because to the model these are two verbs of the same act:
//   1. Compile the script with the **same** checker first. Fails -> return the diagnostics directly, no popup, no write. Asking the user to approve
//      uncompilable code would only interrupt the agent's own fix-and-retry loop with a decision that has no effect
//      (the same comment in create-workflow.ts).
//   2. Clean -> the confirmation window. Writing a file into the user's repo is an irreversible outward action; always ask.
//   3. Allow -> write to disk.
//
// The key difference from CreateWorkflow is **what the confirmation window asks**: there it is "spend this money to run this code?", here
// here it asks "keep this code in the repo, possibly re-run by others later?". The facts needed to answer it - the destination,
// the metadata, and **whether this is a create or an overwrite** - are computed by `resolveInput` into the normalized input; this tool therefore
// deliberately carries **no display**: the input channel is a schema-free pass-through for every client version, while a new field on display
// is unreadable to old clients and can even fail the whole payload's validation (see the field-set comment in tool-result-metadata.ts).
// The new desktop reads the input by toolName to render a rich confirmation block, create-vs-overwrite told apart by the `overwrite` field;
// old desktop and legacy v3 get the generic permission prompt plus the full input JSON - degraded, but complete in content.

import {
  SAVE_WORKFLOW_SENTINEL_IN_SCRIPT_ERROR,
  SAVE_WORKFLOW_SOURCE_ERROR,
  SAVE_WORKFLOW_TOOL_NAME,
  SAVED_WORKFLOW_MAX_NAME_CHARS,
  SaveWorkflowInputJsonSchema,
  SaveWorkflowInputSchema,
  SaveWorkflowOutputJsonSchema,
  SaveWorkflowOutputSchema,
  isValidSavedWorkflowName,
  type ModelMessageContent,
  type SaveWorkflowInput,
  type SaveWorkflowOutput,
  type SavedWorkflowMeta,
} from "@spark/contracts";
import type {
  ToolApprovalGate,
  ToolEntry,
  ToolHandler,
  ToolInputResolutionResult,
  ToolInputValidationResult,
} from "../types.js";
import { SAVE_WORKFLOW_TOOL_DESCRIPTION } from "./save-workflow-description.js";
import {
  SAVED_WORKFLOW_SENTINEL,
  findSavedWorkflowShadowing,
  savedWorkflowExists,
  savedWorkflowPath,
  savedWorkflowRoot,
  saveSavedWorkflow,
} from "./saved-workflows/index.js";
import { readWorkflowScriptFile } from "./workflow-path-source.js";
import { analyzeScript } from "./workflow-script-analysis.js";
import { requireDynamicWorkflowSkill } from "./workflow-skill-gate.js";

const SAVE_WORKFLOW_TIMEOUT_MS = 15_000;
const SAVE_WORKFLOW_MODEL_BYTES = 24_000;
const SAVE_WORKFLOW_FAILURE_CODE = 400;

const DIAGNOSTICS_NOT_SAVED_NOTE =
  "NOTE: Nothing was saved — fix the errors above and call the tool again.";

/** The metadata view: the input's three fields gathered into the object frontmatter will write. */
function toMeta(parsed: SaveWorkflowInput): SavedWorkflowMeta {
  return {
    description: parsed.description,
    ...(parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse }),
    ...(parsed.args === undefined ? {} : { args: parsed.args }),
  };
}

/**
 * Semantic validation of the model's input, settled before the hook.
 *
 * A script carrying its own frontmatter is rejected as a business failure, with **no** clever detect-and-replace merge: after a merge the
 * model could not tell whether its own description or the file's took effect, and encode's idempotence (a file
 * ever holds exactly one frontmatter block) would lose its guard.
 */
function validateSaveWorkflowInput(input: unknown): ToolInputValidationResult {
  const parsed = SaveWorkflowInputSchema.safeParse(input);
  if (!parsed.success) return { result: true };

  if (!isValidSavedWorkflowName(parsed.data.name)) {
    return {
      result: false,
      errorCode: SAVE_WORKFLOW_FAILURE_CODE,
      message: `'${parsed.data.name}' is not a usable workflow name: names may only contain letters, digits, '.', '-' and '_', and must be 1-${SAVED_WORKFLOW_MAX_NAME_CHARS} characters.`,
    };
  }

  const hasScript = parsed.data.script !== undefined;
  const hasScriptPath = parsed.data.script_path !== undefined;
  if (hasScript === hasScriptPath) {
    return {
      result: false,
      errorCode: SAVE_WORKFLOW_FAILURE_CODE,
      message: SAVE_WORKFLOW_SOURCE_ERROR,
    };
  }

  // The own-frontmatter check holds only for **inline** bodies: what `script_path` points to is often a
  // draft copied from a saved definition that legitimately carries a block, which `resolveInput` strips. Erroring on it would ban this path's main use.
  if (parsed.data.script?.trimStart().startsWith(SAVED_WORKFLOW_SENTINEL) === true) {
    return {
      result: false,
      errorCode: SAVE_WORKFLOW_FAILURE_CODE,
      message: SAVE_WORKFLOW_SENTINEL_IN_SCRIPT_ERROR,
    };
  }

  return { result: true };
}

/**
 * Normalization: computes the destination, the overwrite verdict and the shadowing facts into the input.
 *
 * These facts are the confirmation window's decision-critical content (approving one overwrite = agreeing to lose the copy on disk; the shadowing hint = telling the user
 * whether this definition will be blocked by a same-named file in this project), and they travel via the **input**, not display, because the input channel is a
 * schema-free pass-through for every client version - old desktop and legacy v3 get the full content too, while a new field on display
 * they could not read, and it could even fail the whole payload's validation.
 *
 * scope is not backfilled: it is a model-required field; here it only picks the root to compute `path` / `overwrite` / `shadowing`.
 */
async function resolveSaveWorkflowInput(
  input: unknown,
  cwd: string,
): Promise<ToolInputResolutionResult> {
  const parsed = SaveWorkflowInputSchema.safeParse(input);
  if (!parsed.success) return { result: true, input };

  // `script_path` is read into the body first: the confirmation window shows the exact bytes about to land, and the window comes before the handler.
  // The block is stripped (body only) - the metadata is decided by this call's fields, which is what the user approved.
  let script = parsed.data.script;
  if (parsed.data.script_path !== undefined) {
    const read = await readWorkflowScriptFile({ cwd, inputPath: parsed.data.script_path });
    if (!read.ok) {
      return { result: false, errorCode: SAVE_WORKFLOW_FAILURE_CODE, message: read.message };
    }
    script = read.file.script;
  }

  const { scope, name } = parsed.data;
  const shadowing = findSavedWorkflowShadowing({ cwd, name, scope });
  return {
    result: true,
    input: {
      ...parsed.data,
      ...(script === undefined ? {} : { script }),
      path: savedWorkflowPath(savedWorkflowRoot(cwd, scope), name),
      overwrite: savedWorkflowExists({ cwd, name, scope }),
      // The key is omitted when there is no same-named file: an undefined would hang a noise field on every save.
      ...(shadowing === undefined ? {} : { shadowing }),
    } satisfies SaveWorkflowInput,
  };
}

const saveWorkflowHandler: ToolHandler = async (input, context) => {
  const parsed = SaveWorkflowInputSchema.parse(input) as SaveWorkflowInput;
  const cwd = context.workingDirectory ?? ".";
  const scope = parsed.scope;
  // The destination is filled by normalization; absence can only mean someone bypassed the executor lifecycle - recompute here rather than crash.
  const path = parsed.path ?? savedWorkflowPath(savedWorkflowRoot(cwd, scope), parsed.name);
  const script = parsed.script;
  if (script === undefined) {
    // Unreachable: validateInput blocks "neither given", and resolveInput reads `script_path` into `script`.
    // If it really happens, someone bypassed the executor lifecycle; saying so beats silently saving an empty file.
    throw new Error("SaveWorkflow handler received input without a resolved script");
  }

  const { diagnostics, ok } = analyzeScript(script);
  if (!ok) {
    return {
      name: parsed.name,
      scope,
      path,
      diagnostics,
      ok,
      response: [
        "The workflow script has errors:",
        ...diagnostics.map(
          (diagnostic) => `L${diagnostic.line}:C${diagnostic.column} ${diagnostic.message}`,
        ),
        "",
        DIAGNOSTICS_NOT_SAVED_NOTE,
      ].join("\n"),
    } satisfies SaveWorkflowOutput;
  }

  // A write failure (read-only mount, permissions) bubbles up as a tool-call failure: never swallow it into a success output reporting a path,
  // which would have the model tell the user "saved".
  //
  // `overwritten` is re-judged at **the moment of writing**, not read from the input's `overwrite`: the one on the input is a fact for the
  // confirmation window and the hook, and the hook can rewrite the input - letting it change the post-write self-report would turn a display field
  // into a behavioral switch.
  const written = saveSavedWorkflow({
    cwd,
    name: parsed.name,
    meta: toMeta(parsed),
    script,
    scope,
  });

  const isGlobal = written.scope === "global";
  return {
    name: parsed.name,
    scope: written.scope,
    path: written.path,
    diagnostics,
    ok,
    overwritten: written.overwritten,
    response: [
      written.overwritten
        ? isGlobal
          ? `Replaced the saved global workflow '${parsed.name}' at ${written.path}.`
          : `Replaced the saved workflow '${parsed.name}' at ${written.path}.`
        : isGlobal
          ? `Saved global workflow '${parsed.name}' to ${written.path}.`
          : `Saved the workflow '${parsed.name}' to ${written.path}.`,
      `Run it with CreateWorkflow using \`saved: { name: "${parsed.name}" }\`.`,
    ].join(" "),
  } satisfies SaveWorkflowOutput;
};

/**
 * Judges whether "write this script into the repo" is worth interrupting the user.
 *
 * **No display**: everything the confirmation window shows - script, metadata, destination, whether an overwrite - is already in the normalized
 * input. The new desktop reads the input on `toolName === "SaveWorkflow"` to render a rich confirmation block; old desktop and legacy v3
 * get the generic permission prompt with the full input: degraded but complete, and true on **every** version combination. Adding
 * a new kind to display would only reach new clients (see the comment in tool-result-metadata.ts).
 *
 * An uncompilable script passes straight to the handler: it returns diagnostics and writes nothing; with nothing to adjudicate there should be no window.
 */
function prepareSaveWorkflowApproval(input: unknown): ToolApprovalGate {
  const parsed = SaveWorkflowInputSchema.safeParse(input);
  // After normalization `script` is necessarily present; absence means someone bypassed the lifecycle - pass through to the handler to error.
  if (!parsed.success || parsed.data.script === undefined) return { gate: "proceed" };
  return analyzeScript(parsed.data.script).ok ? { gate: "ask" } : { gate: "proceed" };
}

function formatSaveWorkflowModelContent(output: unknown): ModelMessageContent {
  const parsed = SaveWorkflowOutputSchema.safeParse(output);
  if (!parsed.success) return "SaveWorkflow returned an invalid result.";
  return parsed.data.response;
}

export const saveWorkflowToolEntry: ToolEntry = {
  capability:
    "Typecheck a dynamic-workflow script and, once confirmed, save it into the project as a reusable definition",
  metadata: {
    shouldDefer: true,
    name: SAVE_WORKFLOW_TOOL_NAME,
    description: SAVE_WORKFLOW_TOOL_DESCRIPTION,
    readOnly: false,
    // Overwriting an existing definition loses the on-disk copy, but the confirmation window says so first; the same tier as Write.
    destructive: false,
    concurrentSafe: false,
    timeoutMs: SAVE_WORKFLOW_TIMEOUT_MS,
    maxOutputBytes: SAVE_WORKFLOW_MODEL_BYTES,
    // What is written is a file in the project, the same scope as Write/Edit.
    sideEffectScope: "workspace",
    riskLevel: "medium",
    needsApproval: true,
  },
  handler: saveWorkflowHandler,
  validateInput: (input) => validateSaveWorkflowInput(input),
  // The destination and overwrite verdict are computed into the input: the confirmation window and the hook read the same facts, visible on every client version.
  resolveInput: (input, context) =>
    // The skill gate runs before destination resolution (handlers/workflow-skill-gate.ts): what is saved is still a script.
    requireDynamicWorkflowSkill(context, SAVE_WORKFLOW_TOOL_NAME) ??
    resolveSaveWorkflowInput(input, context.workingDirectory ?? "."),
  prepareApproval: prepareSaveWorkflowApproval,
  inputSchema: SaveWorkflowInputJsonSchema,
  outputSchema: SaveWorkflowOutputJsonSchema,
  runtimeInputSchema: SaveWorkflowInputSchema,
  runtimeOutputSchema: SaveWorkflowOutputSchema,
  formatModelContent: formatSaveWorkflowModelContent,
  permission: {
    permission: "saveWorkflow",
    // For diagnostics, not user-facing: the confirmation window renders its own localized title.
    reason: "saveWorkflow.confirmation: user must confirm writing the workflow into the project",
    riskLevel: "medium",
    sideEffectScope: "workspace",
    needsApproval: true,
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
    // The same tier as CreateWorkflow: something written into the repo will be committed, seen by others, and run again later;
    // every permission mode (including yolo / plan) asks first.
    alwaysAsk: true,
    // Each call writes a different file with different content; a persistent project rule cannot remember "this one decision",
    // it would only switch this confirmation off forever.
    askOptions: { allowAlways: false },
  },
  resultBudget: {
    maxInlineBytes: SAVE_WORKFLOW_MODEL_BYTES,
    maxModelBytes: SAVE_WORKFLOW_MODEL_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: SAVE_WORKFLOW_MODEL_BYTES,
      direction: "head",
    },
  },
  timeout: {
    defaultMs: SAVE_WORKFLOW_TIMEOUT_MS,
    maxMs: SAVE_WORKFLOW_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: false,
    cleanup: "none",
    userVisibleMessage: "SaveWorkflow typechecks and writes synchronously and cannot be cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
