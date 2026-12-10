// ============================================================
// Pure rules of the "Configure" popover
// ============================================================
// The popover component only draws and wires; here are all of its judgments: which runs can be configured, where the form starts, what Apply sends,
// and what sentence a rejected ACK says. Pure functions, no store, exhaustible case by case.

import {
  WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX,
  workflowRunSettingsRejectionReasonSchema,
  type AmendWorkflowRunSettingsPayload,
  type CommandAck,
  type WorkflowRunState,
} from "@spark/shared/zcode-protocol-v4";
import { formatModelPickerValue, parseModelPickerValue } from "@/lib/sparkSessionProjection.js";

/**
 * The session's current model (the name of the "session model" item comes from it): first the session's persisted sparse selection, falling back to the UI effective
 * provider / model projection; absent if neither can be read.
 */
export function workflowSessionModelOf(
  config:
    | { modelSelection?: { providerId: string; modelId: string }; provider: string; model: string }
    | null
    | undefined,
): { providerId: string; modelId: string } | undefined {
  if (config === null || config === undefined) return undefined;
  const selection = config.modelSelection;
  if (selection !== undefined)
    return { providerId: selection.providerId, modelId: selection.modelId };
  const providerId = config.provider.trim();
  const modelId = config.model.trim();
  return providerId && modelId ? { providerId, modelId } : undefined;
}

/** The sub-agent model in the form: the session model, or a concrete model (possibly with a thinking level). */
export type WorkflowRunSettingsModel =
  | { kind: "session" }
  | { kind: "model"; providerId: string; modelId: string; level?: string };

/** The form's two settings. `bound` null means "this run has no bound of its own" (running on default concurrency). */
export interface WorkflowRunSettingsDraft {
  model: WorkflowRunSettingsModel;
  bound: number | null;
}

/** The part of the payload Apply sends out (the host adds workId). */
export type WorkflowRunSettingsChange = Omit<AmendWorkflowRunSettingsPayload, "workId">;

/**
 * Which runs can be configured:
 * pending / running can (the main scenario of throttling or changing model); stopped can, unless it was replaced by a revision (the live one is its
 * successor); errored can (retrying with another model is the most common fix); completed cannot (every ask would replay from cache, and nothing
 * would run under the new settings); a run not in the projection has no settings to show. The host callback and the gray gate are layered on separately by the caller.
 */
export function isWorkflowRunConfigurable(run: WorkflowRunState | undefined): boolean {
  if (run === undefined) return false;
  switch (run.status) {
    case "pending":
    case "running":
    case "errored":
      return true;
    case "stopped":
      return run.supersededBy === undefined && run.stopReason !== "superseded";
    case "completed":
      return false;
  }
}

/**
 * Default concurrency D (docs/dynamic-workflow/concurrency.md "Protocol state"): reads only `run.concurrencyCeiling`
 * (carried by `run-started`, always present; the key name predates "default concurrency"). It is a starting point, not a cap: the stepper writes "default N" by it and
 * judges "equals default = sets no bound of its own", with no upper limit.
 *
 * Root cause of the bug (the user reported "local cap 2"): previously when an old CLI did not send it, it fell back to reading the reading chip's watermark `concurrency.ceiling`,
 * and that watermark is "the largest cap seen" - when the shared bucket was throttled down before this run started, it is a learned cap,
 * and was read out as the local cap. Better to say the default is unknown than to pass off a learned number as it.
 */
export function workflowRunDefaultConcurrency(run: WorkflowRunState): number | undefined {
  return run.concurrencyCeiling;
}

/** Canonical string → form model; when it cannot be parsed (a bad string) treating it as the session model does not hold, so it is kept as-is as a concrete model that cannot be found. */
export function workflowRunSettingsModelOf(
  canonical: string | undefined,
): WorkflowRunSettingsModel {
  const text = canonical?.trim();
  if (!text) return { kind: "session" };
  try {
    const parsed = parseModelPickerValue(text);
    const level = parsed.options?.reasoningLevel;
    return {
      kind: "model",
      providerId: parsed.providerId,
      modelId: parsed.modelId,
      ...(level === undefined ? {} : { level }),
    };
  } catch {
    return { kind: "model", providerId: "", modelId: text };
  }
}

/** Form model → canonical string `providerId/modelId[$level]`; the session model has no string (undefined). */
export function workflowRunSettingsModelCanonical(
  model: WorkflowRunSettingsModel,
): string | undefined {
  if (model.kind === "session") return undefined;
  if (model.providerId === "") return model.modelId;
  return formatModelPickerValue({
    providerId: model.providerId,
    modelId: model.modelId,
    ...(model.level === undefined ? {} : { options: { reasoningLevel: model.level } }),
  });
}

/** The starting point when the popover opens: both items take the run's own current settings. When the bound is absent it rests on the default (null if the default is also unknown). */
export function initialWorkflowRunSettingsDraft(run: WorkflowRunState): WorkflowRunSettingsDraft {
  const limit = run.concurrency?.limit;
  return {
    model: workflowRunSettingsModelOf(run.subagentModel),
    bound: limit ?? workflowRunDefaultConcurrency(run) ?? null,
  };
}

/** Bound normalization: **equal** to the default means "no bound of its own"; above the default is a real number (the default is not a cap). */
function normalizedBound(
  bound: number | null,
  defaultConcurrency: number | undefined,
): number | null {
  if (bound === null) return null;
  return bound === defaultConcurrency ? null : bound;
}

/**
 * What Apply sends: only the **changed** items (the tool's same three states: omitted = carry over). The model is compared by canonical string -
 * changing only the thinking level also counts as changing the model; going back to the session model sends `null`. A bound equal to the default sends `null` (lifting this run's own bound).
 * If neither item changed → undefined (Apply disabled).
 */
export function workflowRunSettingsChange(
  initial: WorkflowRunSettingsDraft,
  draft: WorkflowRunSettingsDraft,
  defaultConcurrency: number | undefined,
): WorkflowRunSettingsChange | undefined {
  const change: WorkflowRunSettingsChange = {};
  const fromModel = workflowRunSettingsModelCanonical(initial.model);
  const toModel = workflowRunSettingsModelCanonical(draft.model);
  if (fromModel !== toModel) change.subagentModel = toModel ?? null;
  const fromBound = normalizedBound(initial.bound, defaultConcurrency);
  const toBound = normalizedBound(draft.bound, defaultConcurrency);
  if (fromBound !== toBound) change.maxConcurrency = toBound;
  return Object.keys(change).length === 0 ? undefined : change;
}

/** Stepper clamping: only a lower bound of 1, floored, no upper bound (default concurrency is a starting point, not a ceiling). */
export function clampWorkflowRunSettingsBound(value: number): number {
  return Math.max(1, Math.floor(value));
}

/**
 * Only the concurrency cap was touched (`null` = lifting this run's own bound counts too). The criterion is that the payload has **only** this one key -
 * the same as the agent-side routing: it also recognizes only this kind of payload, and with one more field it takes the original revision path.
 */
function isConcurrencyOnlyChange(change: WorkflowRunSettingsChange | undefined): boolean {
  if (change === undefined) return false;
  return Object.keys(change).length === 1 && change.maxConcurrency !== undefined;
}

/**
 * The copy key of the consequence sentence: the last sentence changes with run status (completed never gets here).
 *
 * Nothing changed yet → undefined (no consequence sentence is read): Apply is disabled and there is no consequence to speak of. This used to fall back to a sentence by run status,
 * and for running it read "will stop the current run" - but changing only concurrency precisely does not stop it, and drawing a conclusion for it before the change always got something wrong.
 *
 * One exception: when a **running** run changes only the concurrency cap, the revision takes effect in place - it does not stop this run and does not start another
 * (docs/dynamic-workflow/concurrency.md). This is the only scenario where the original sentence "will stop the current run" would be wrong,
 * so the wording changes only in this cell. `pending` is not included: its engine may not have been built yet, and when setting in place fails it falls back as before to a
 * real revision, where the original sentence is still right.
 */
export function workflowRunSettingsConsequenceId(
  status: WorkflowRunState["status"],
  change: WorkflowRunSettingsChange | undefined,
): string | undefined {
  if (change === undefined) return undefined;
  if (status === "running" && isConcurrencyOnlyChange(change))
    return "chat.toolCall.workflow.run.settings.consequence.concurrencyLive";
  switch (status) {
    case "pending":
      return "chat.toolCall.workflow.run.settings.consequence.pending";
    case "stopped":
      return "chat.toolCall.workflow.run.settings.consequence.stopped";
    case "errored":
      return "chat.toolCall.workflow.run.settings.consequence.errored";
    default:
      return "chat.toolCall.workflow.run.settings.consequence.running";
  }
}

/** The same capability-absent fault as Stop / Resume (the gateway's reasonCode for V4CapabilityUnsupportedError). */
const CAPABILITY_UNSUPPORTED_FAULT = "fault.command.capabilityUnsupported";
const KNOWN_REASONS: ReadonlySet<string> = new Set(
  workflowRunSettingsRejectionReasonSchema.options,
);

export interface WorkflowRunSettingsRejection {
  /** A reason in the vocabulary, or `unsupported` (capability absent) / `generic` (outside the vocabulary, copy carries the code). */
  reason: string;
  /** The raw reasonCode (ack.status when absent). */
  code: string;
  /** Human-readable detail carried by the ACK (compile_failed's bounded diagnostic, start_failed's reason). */
  message?: string;
}

/** accepted / noop are not rejections → undefined; the rest are reverse-looked-up in the vocabulary by fault prefix. */
export function describeWorkflowRunSettingsRejection(
  ack: Pick<CommandAck, "status" | "reasonCode" | "message">,
): WorkflowRunSettingsRejection | undefined {
  if (ack.status === "accepted" || ack.status === "noop") return undefined;
  const code = ack.reasonCode ?? ack.status;
  let reason = "generic";
  if (ack.reasonCode === CAPABILITY_UNSUPPORTED_FAULT) reason = "unsupported";
  else if (ack.reasonCode?.startsWith(WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX)) {
    const suffix = ack.reasonCode.slice(WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX.length);
    if (KNOWN_REASONS.has(suffix)) reason = suffix;
  }
  return { reason, code, ...(ack.message ? { message: ack.message } : {}) };
}

/** Copy key: `chat.toolCall.workflow.run.settings.rejection.<reason>`. */
export function workflowRunSettingsRejectionMessageId(
  rejection: WorkflowRunSettingsRejection,
): string {
  return `chat.toolCall.workflow.run.settings.rejection.${rejection.reason}`;
}

/**
 * Whether to give the detail block: start_failed's reason is already embedded in that sentence (`{message}`) and is not repeated; other
 * rejections carrying a message (compile_failed's diagnostic) go into a bounded monospace block.
 */
export function workflowRunSettingsRejectionDetail(
  rejection: WorkflowRunSettingsRejection,
): string | undefined {
  return rejection.reason === "start_failed" ? undefined : rejection.message;
}
