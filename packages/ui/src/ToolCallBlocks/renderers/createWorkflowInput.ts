/**
 * Read rules for the CreateWorkflow tool's input.
 *
 * Split out of `create-workflow.tsx`: these are pure functions, while the card component itself grows linearly with run-state / diagnostics / graph interactions;
 * stacked together the file crossed oxlint max-lines(400) (`rows.ts -> toolDisplay.ts`,
 * `ToolCallBlocks.tsx -> resolveRenderer.ts` are the same precedent). This file has no JSX and does not touch rendering.
 *
 * Defined once, consumed in three places - the chat card, the run confirmation window, the run details page - so the same input
 * is never parsed into different results on different surfaces.
 */

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * In-progress kind copy by phase (before the run is joined). "Validating" holds only in the `running` phase - the script
 * gets analyzed once in `prepareApproval` before the confirmation popup, while the `inputStreaming` phase of the model writing the script can
 * last tens of seconds. Phases trust only the v4 status the adapter hangs verbatim on raw; absent means no guessing.
 *
 * When `amend` is true, swap in revision wording:
 * same renderer, same phases, different words - the model is not starting something; it is changing something the user is looking at.
 */
export function readWorkflowKindMessageId(
  raw: unknown,
  isRunning: boolean,
  amend: WorkflowKindVocabulary = false,
  /**
   * This call only adjusts the concurrency ceiling (`isWorkflowRetuneInput`): it writes no script and compiles nothing, so not a word of
   * "validating" may be mentioned while in flight (docs/dynamic-workflow/concurrency.md). The revision wordlist's `writing` "amending workflow"
   * is always true for it - whether it ends as an in-place change or (when the run has settled) falls back to a real revision - so the whole in-flight period uses it,
   * rather than coining a word for a phase that lives only a few hundred milliseconds. Pending confirmation is separate: when that phase is present its own word is more informative.
   */
  retuning = false,
): string {
  const ids = workflowKindIds(amend);
  if (!isRunning) {
    return ids.ran;
  }

  const v4Status = isPlainRecord(raw) ? raw.v4Status : undefined;
  if (v4Status === "pendingApproval") {
    return ids.awaitingConfirmation;
  }
  if (v4Status === "inputStreaming" || retuning) {
    return ids.writing;
  }

  return ids.running;
}

/**
 * The kind word of a pre-launch ToolLayout row:
 * - failed compile (display present and `ok === false`) says "workflow draft (amending draft)" - nothing ran; this is a draft awaiting fixes;
 * - failed without display (rejected, tool error) still says "workflow (amend)";
 * - writing says "writing (amend)", and from the 2nd draft on "editing..." - the model is responding to feedback, not starting over;
 * - everything else is pending confirmation.
 * Same wordlist as `readWorkflowKindMessageId`, except the phase is computed by the renderer and passed in.
 */
export function readWorkflowPrelaunchKindMessageId(
  phase: { compileErrors: boolean; failed: boolean; writing: boolean; revising: boolean },
  amend: WorkflowKindVocabulary,
): string {
  const ids = workflowKindIds(amend);
  if (phase.compileErrors) return ids.draft;
  if (phase.failed) return ids.ran;
  if (phase.writing) return phase.revising ? ids.revising : ids.writing;
  return ids.awaitingConfirmation;
}

interface WorkflowKindIds {
  writing: string;
  revising: string;
  awaitingConfirmation: string;
  running: string;
  ran: string;
  draft: string;
}

const CREATE_KIND_IDS: WorkflowKindIds = {
  writing: "chat.toolCall.workflow.writing",
  revising: "chat.toolCall.workflow.revising",
  awaitingConfirmation: "chat.toolCall.workflow.awaitingConfirmation",
  running: "chat.toolCall.workflow.running",
  ran: "chat.toolCall.workflow.ran",
  draft: "chat.toolCall.workflow.draft",
};

/** Revision wording. `running` (validating) has no dedicated word: validating and creating are the same thing, reuse it. */
const AMEND_KIND_IDS: WorkflowKindIds = {
  writing: "chat.toolCall.workflow.amend.writing",
  revising: "chat.toolCall.workflow.amend.revising",
  awaitingConfirmation: "chat.toolCall.workflow.amend.awaitingConfirmation",
  running: "chat.toolCall.workflow.running",
  ran: "chat.toolCall.workflow.amend.ran",
  draft: "chat.toolCall.workflow.amend.draft",
};

/** Hole-fill wording (docs/dynamic-workflow/presentation.md "The fill row"); validating likewise reuses the creation words. */
const HOLE_KIND_IDS: WorkflowKindIds = {
  writing: "chat.toolCall.workflow.hole.writing",
  revising: "chat.toolCall.workflow.hole.revising",
  awaitingConfirmation: "chat.toolCall.workflow.hole.awaitingConfirmation",
  running: "chat.toolCall.workflow.running",
  ran: "chat.toolCall.workflow.hole.ran",
  draft: "chat.toolCall.workflow.hole.draft",
};

/** Selecting among the three wordlists: `true` is revision (the historical boolean parameter), `"hole"` is hole-fill, everything else is creation. */
export type WorkflowKindVocabulary = boolean | "hole";

function workflowKindIds(vocabulary: WorkflowKindVocabulary): WorkflowKindIds {
  if (vocabulary === "hole") return HOLE_KIND_IDS;
  return vocabulary ? AMEND_KIND_IDS : CREATE_KIND_IDS;
}

/** Optional display name in the CreateWorkflow tool input; the chat card and the run confirmation window share one read rule. */
export function readWorkflowName(input: unknown): string | undefined {
  if (isPlainRecord(input) && typeof input.name === "string") {
    const trimmed = input.name.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }

  return undefined;
}

/** The script source in the CreateWorkflow tool input; the chat card and the run confirmation window share one read rule. */
export function readWorkflowScript(input: unknown): string | undefined {
  if (isPlainRecord(input) && typeof input.script === "string" && input.script.length > 0) {
    return input.script;
  }

  return undefined;
}

/**
 * The predecessor run being amended in the AmendWorkflow input (`run_id`). Its presence means this call is a supersede: mint a new run from the new script, import caches from this predecessor,
 * and stop it first if it is still running.
 *
 * Same discipline as `readWorkflowScript`: go through the **input channel**, not display, so the lineage fact adds zero new
 * payload. Meaningful only for AmendWorkflow rows - CreateWorkflow input has no `run_id`.
 */
export function readWorkflowAmendTarget(input: unknown): string | undefined {
  return isPlainRecord(input) ? readTrimmedString(input.run_id) : undefined;
}

/**
 * The predecessor fact block in the AmendWorkflow input, backfilled by the CLI's `resolveInput`: the confirmation window uses `status` to decide whether to say "still running, will be stopped". Read-only confirmation windows
 * use only these two fields; the `owned_by_this_session` the permission check reads lives on the CLI side and the UI does not look at it.
 */
interface WorkflowAmendPredecessor {
  status: string | undefined;
  name: string | undefined;
}

export function readWorkflowAmendPredecessor(input: unknown): WorkflowAmendPredecessor | undefined {
  if (!isPlainRecord(input) || !isPlainRecord(input.predecessor)) {
    return undefined;
  }
  const predecessor = input.predecessor;
  return {
    status: readTrimmedString(predecessor.status),
    name: readTrimmedString(predecessor.name),
  };
}

/**
 * `max_concurrency`: how many sub-agents the user allows this run to run at once. Create and Amend share the same field name, so there is only one read rule.
 *
 * Only positive integers count: Amend's `null` (remove the ceiling) and absence are the same thing in the confirmation window - no ceiling to state, so the row is not shown.
 * The value that reaches here **is already the one that will take effect**: both tools' `resolveInput` clamp over-ceiling
 * requests before opening the confirmation window. So no clamp is redone here - it can neither reach the ceiling nor needs to. (Once the run is running,
 * the concurrency chip in the run header shows min(this bound, shared cap), which is a separate matter.)
 */
export function readWorkflowMaxConcurrency(input: unknown): number | undefined {
  if (!isPlainRecord(input)) {
    return undefined;
  }
  const value = input.max_concurrency;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

/**
 * This `AmendWorkflow` call **only adjusts the concurrency ceiling**: `run_id` + `max_concurrency`, no script source,
 * no model change, no name change. While the run is in flight such a call takes effect in place (docs/dynamic-workflow/concurrency.md):
 * it does not stop the run, mint no new run, and compiles nothing; the result is a single sentence, with no display at all.
 *
 * **The input is the only place this fact lands on the wire**: the tool's structured output does not go through v4 (only `text` and `display`), and
 * all three `create_workflow` display schemas are `.strict()` frozen field sets - one extra key would make older clients drop the whole
 * tool result. So the presentation is cut to the input shape with zero protocol change.
 *
 * Look at the **shape** only, without predicting the outcome: when the run has settled, the same call falls back to a real revision (compiling with the predecessor's script).
 * That path leaves a display and mints a run that joins by toolCallId; both are the wiring layer's criteria.
 * While streaming with only half the input arrived, this shape also holds briefly (the script has not streamed in), so in flight we only use it to pick a word
 * that is true for both endings, not to change the row's form.
 */
export interface WorkflowRetuneCall {
  runId: string;
  /**
   * The ceiling the user asked for; `null` = lift this run's own bound (back to the default concurrency).
   *
   * Warning: **not rounded**: the CLI's `resolveInput` only floors it to at least 1 (no upper cap), and what is read here is the number
   * the model sent. A number equal to the default concurrency reads the same as `null`, "back to default", so the display side must compare against the default concurrency.
   */
  requested: number | null;
}

export function readWorkflowRetuneCall(input: unknown): WorkflowRetuneCall | undefined {
  if (!isPlainRecord(input)) return undefined;
  const runId = readWorkflowAmendTarget(input);
  if (runId === undefined) return undefined;
  const bound = input.max_concurrency;
  const requested = bound === null ? null : readWorkflowMaxConcurrency(input);
  if (requested === undefined) return undefined;
  // Any other intent present means it is not "only adjusting the concurrency ceiling": script and path require compiling; model and name require a different run.
  if (readWorkflowScript(input) !== undefined || readTrimmedString(input.path) !== undefined) {
    return undefined;
  }
  if (input.subagent_model !== undefined || input.name !== undefined) return undefined;
  return { runId, requested };
}

/**
 * `subagent_model`: which model this run's **sub-agents** run on (docs/dynamic-workflow/launch.md).
 * Same discipline as `max_concurrency`: Create and Amend share the field name, so there is only one read rule.
 *
 * Only non-empty strings count: Amend's `null` (back to the session model) and absence are the same thing in the confirmation window - sub-agents follow
 * the session model, there is no second model to state, so the row is not shown. The value that reaches here **is already the one that will take effect**: both tools'
 * `resolveInput` resolve the user-given name into the canonical string `providerId/modelId[$level]` before opening the confirmation window;
 * a call that cannot be resolved never reaches the window. So no shape validation here - the UI is not a second parser.
 */
export function readWorkflowSubagentModel(input: unknown): string | undefined {
  return isPlainRecord(input) ? readTrimmedString(input.subagent_model) : undefined;
}

/**
 * The script named models for certain sub-agents (the CLI `resolveInput`-backfilled `model_bindings` is non-empty, docs/dynamic-workflow/
 * launch.md "Models the script names"). The confirmation window does not list them one by one - they are the author model's choice - it only rephrases the model
 * sentence to "sub-agents run by default on": it no longer speaks for every sub-agent.
 */
export function workflowScriptNamesModels(input: unknown): boolean {
  return (
    isPlainRecord(input) &&
    isPlainRecord(input.model_bindings) &&
    Object.keys(input.model_bindings).length > 0
  );
}

/** The "adjustable in the confirmation window" fact backfilled by the CLI's `resolveInput` (`adjustable_settings`). */
export interface WorkflowAdjustableSettings {
  /** The host can resolve the model picked in the window; when false the model row is just a sentence. */
  subagentModel: boolean;
  /**
   * The default concurrency D (wire key `concurrency_ceiling`, a name older than "default concurrency"); absent means unknown. It is not an upper cap:
   * the stepper starts at 1 with no upper bound; D is only used to write "default N" and to judge "equal to default = no bound of its own".
   */
  defaultConcurrency?: number;
}

/**
 * The two settings adjustable in the confirmation window (docs/dynamic-workflow/launch.md "Adjusting the settings in the window").
 * Carried via input, not display: the display field set is frozen, and one extra key would make older clients drop the whole block. The block absent means an old agent - it will not
 * apply values changed in the window, so the confirmation window keeps drawing plain-text conditional rows as before.
 */
export function readWorkflowAdjustableSettings(
  input: unknown,
): WorkflowAdjustableSettings | undefined {
  if (!isPlainRecord(input) || !isPlainRecord(input.adjustable_settings)) {
    return undefined;
  }
  const block = input.adjustable_settings;
  // The wire key `concurrency_ceiling` predates the concept "default concurrency" and is kept for compatibility with old clients; what it now holds is D.
  const defaultConcurrency = block.concurrency_ceiling;
  return {
    subagentModel: block.subagent_model === true,
    ...(typeof defaultConcurrency === "number" &&
    Number.isInteger(defaultConcurrency) &&
    defaultConcurrency > 0
      ? { defaultConcurrency }
      : {}),
  };
}

/**
 * This revision reuses the predecessor's script.
 * Each of the two surfaces has one piece of evidence, and there is only this one reading:
 *
 *   - The confirmation window reads input backfilled by the CLI's `resolveInput`: the script is already in it, and `predecessor.script_inherited`
 *     says it was inherited;
 *   - The chat card reads the input **as the model sent it** (the row's input comes from streaming arguments; backfill happens later): **both** script sources,
 *     `script` and `path`, absent means the script was omitted. Missing only `script` does not count - a `path` revision (the norm for "Script
 *     files") likewise carries no `script`, yet what it submits is a changed script.
 *
 * The second holds only after the input has **finished writing** - mid-stream the script may not have arrived, so callers ask only outside `inputStreaming`.
 * When the input is not a record (a snapshot trimmed into a preview, shape unknown), nothing is asserted.
 */
export function readWorkflowAmendScriptInherited(input: unknown): boolean {
  if (!isPlainRecord(input)) {
    return false;
  }
  if (isPlainRecord(input.predecessor) && input.predecessor.script_inherited === true) {
    return true;
  }
  return readWorkflowScript(input) === undefined && readTrimmedString(input.path) === undefined;
}

/**
 * The chat card's determination: this row's input says "reuse the predecessor's
 * script". Not said when the input has been snapshot-trimmed into a preview - then what is missing is bytes, not the script. Callers also only ask for **finished** revision rows
 * (mid-stream the script may not have arrived).
 */
export function readWorkflowCardKeptScript(toolCall: {
  input: unknown;
  snapshotRefs?: readonly { field: string }[];
}): boolean {
  const trimmed = (toolCall.snapshotRefs ?? []).some((ref) => ref.field === "input");
  return !trimmed && readWorkflowAmendScriptInherited(toolCall.input);
}

/** The predecessor is still in flight (pending / running): the revision stops it first. */
export function isWorkflowAmendPredecessorLive(
  predecessor: WorkflowAmendPredecessor | undefined,
): boolean {
  return predecessor?.status === "running" || predecessor?.status === "pending";
}

/**
 * The saved source in CreateWorkflow's normalized input (the reusable workflow spec's "normalized shape":
 * `{name, script, saved: {name, args, path, scope}}`).
 *
 * Same discipline as `readWorkflowScript`: these fields travel over the **input channel**, not display,
 * so the chat card and the run confirmation window share this one read rule instead of parsing separately. `saved` absent means an inline submission,
 * not a degradation - the inline path stays byte-for-byte as it is today.
 */
export interface WorkflowSavedSource {
  name: string;
  path: string | undefined;
  scope: string | undefined;
  /** The validated, backfilled argument bag. An empty object when absent or malformed, never undefined. */
  args: Record<string, unknown>;
}

export function readWorkflowSaved(input: unknown): WorkflowSavedSource | undefined {
  if (!isPlainRecord(input) || !isPlainRecord(input.saved)) {
    return undefined;
  }

  const saved = input.saved;
  // The name is this source's identity: an unreadable name is treated as no source, rather than rendering an empty badge.
  const name = typeof saved.name === "string" ? saved.name.trim() : "";
  if (name.length === 0) {
    return undefined;
  }

  return {
    name,
    path: readTrimmedString(saved.path),
    scope: readTrimmedString(saved.scope),
    args: isPlainRecord(saved.args) ? saved.args : {},
  };
}

/**
 * Display form of arguments / default values: strings verbatim (quotes would only add noise for Chinese arguments), everything else via JSON
 * - making all four declared types (string / number / boolean / json) readable.
 */
export function formatWorkflowArgValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    // Unserializable values like circular references should not crash the whole confirmation window.
    return String(value);
  }
}
