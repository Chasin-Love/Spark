import { OFF_PEAK_EXECUTION_TOOL_DENYLIST } from "@spark/shared";
// The native prompt turn runner.
//
// Core admission only accepts input and builds the session-scoped reservation; this file no longer owns
// activeAbortController, nor waits for projection commit. This way any Core
// starting/active state after TurnStarted keeps blocking a second start of the same session.
import {
  type ModelSelection,
  type TurnBackgroundAttribution,
  type TurnInputIntentMetadata,
} from "@spark/contracts";
import type { TurnAttachment } from "@spark/core";
import type { SparkAutomationBotDeliveryTarget } from "@spark/shared";
import type { SendInputOptions, SendInputResult } from "../../app/types.js";
import { runWithSessionResidencyFinalization } from "../../session-execution/index.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "./types.js";

/**
 * The model admission result code shared by every entry that creates a Turn: the Selection is not in the current Worker Provider Registry.
 * V4 commands surface it as ACK reasonCode; the old protocol surfaces it as ProtocolRequestError.data.reasonCode.
 */
export const MODEL_UNAVAILABLE_REASON_CODE = "modelUnavailable";

/** The stable error code shared by the old protocol and restoreWarning; the Renderer localizes by it, never showing Registry internal copy. */
export const RUNTIME_MODEL_UNAVAILABLE_ERROR_CODE = "SPARK_RUNTIME_MODEL_UNAVAILABLE";

type ModelCatalogRecord = Pick<V4SessionRecordView, "app">;

/**
 * Reads the model catalog published by the Worker current Registry; when the host provides no catalog, returns undefined, meaning undecidable (pass through to Core).
 */
export function listAvailableModelSelections(
  record: ModelCatalogRecord,
): readonly Pick<ModelSelection, "providerId" | "modelId">[] | undefined {
  if (typeof record.app.listModels !== "function") return undefined;
  return record.app.listModels().map((model) => model.ref);
}

export function isModelSelectionAvailable(
  selection: Pick<ModelSelection, "providerId" | "modelId"> | undefined,
  availableModels: readonly Pick<ModelSelection, "providerId" | "modelId">[],
): boolean {
  return (
    selection !== undefined &&
    availableModels.some(
      (model) => model.providerId === selection.providerId && model.modelId === selection.modelId,
    )
  );
}

/**
 * The single model-admission judgment: the Selection must exist in the current Worker Provider Registry. Returns rejection copy; returns undefined when usable or undecidable.
 *
 * Bug root cause: after a trial plan (Start Plan) expires, a campaign ends, or the account is switched, the account Provider is delisted from the Registry,
 * but the session-resident selection still points at it. Before, only V4 sendText validated before ACK; old-protocol session/send, /compact,
 * and /goal continuation all relied on an ensureModelReady hook that had degraded to an empty implementation, and the input was accepted first, then at the Core modeling stage
 * threw "Provider not in Provider Registry: account:bigmodel-start-plan" and ended as TurnError,
 * so the user saw Registry internal copy instead of "please re-select a model". All entries now share this one judgment,
 * rejecting before admission with a stable reasonCode; the session model is not rewritten automatically here - re-selection is done by the user.
 */
export function resolveModelUnavailableMessage(
  record: ModelCatalogRecord,
  selection: Pick<ModelSelection, "providerId" | "modelId"> | undefined,
): string | undefined {
  if (!selection) return undefined;
  const availableModels = listAvailableModelSelections(record);
  if (!availableModels || isModelSelectionAvailable(selection, availableModels)) return undefined;
  return `Provider Registry 中不存在 Model: ${selection.providerId}/${selection.modelId}`;
}

export interface TurnModelAdmissionInput {
  selection: Pick<ModelSelection, "providerId" | "modelId"> | undefined;
  modelExecution?: Pick<
    NonNullable<SendInputOptions["modelExecution"]>,
    "selectionScope" | "selectionFallback"
  >;
  /** The execution of a queued input applies only at the promotion boundary; admission always pre-checks as an ordinary Selection. */
  requireQueue?: boolean;
}

/**
 * The complete model-admission adjudication of one Turn (shared by V4 sendText and old-protocol session/send).
 * An execution Selection carrying a same-Provider fallback declaration tolerates a temporarily missing acceleration model, handed to Core for creation-time fallback,
 * and is rejected only when both the execution model and the fallback target are missing; every other Selection must be in the Registry.
 */
export function resolveTurnModelAdmissionMessage(
  record: ModelCatalogRecord,
  input: TurnModelAdmissionInput,
): string | undefined {
  const { selection, modelExecution, requireQueue } = input;
  const selectionFallback = modelExecution?.selectionFallback;
  const defersSelectionValidationToCore =
    modelExecution?.selectionScope === "execution" &&
    !requireQueue &&
    selection !== undefined &&
    selectionFallback !== undefined &&
    selectionFallback.providerId === selection.providerId;
  if (!defersSelectionValidationToCore) return resolveModelUnavailableMessage(record, selection);
  const availableModels = listAvailableModelSelections(record);
  if (!availableModels) return undefined;
  const fallbackTarget = selectionFallback?.target;
  if (
    isModelSelectionAvailable(selection, availableModels) ||
    isModelSelectionAvailable(fallbackTarget, availableModels)
  ) {
    return undefined;
  }
  // Bug root cause: admission once required the fallback target to exist, rejecting edits even while the Highspeed execution model was still usable;
  // the correct gate is keeping at least one creatable path, rejecting only when both the execution model and the fallback target are missing.
  const requestedLabel = selection ? `${selection.providerId}/${selection.modelId}` : "未声明";
  const fallbackLabel = fallbackTarget
    ? `${fallbackTarget.providerId}/${fallbackTarget.modelId}`
    : "未声明";
  return `Provider Registry 中不存在执行 Model (${requestedLabel}) 或退回目标 Model (${fallbackLabel})`;
}

export interface StartPromptTurnParamsBase {
  content: string;
  /** v4 anchor: inputId=queryId=commandId (authoritative data reconciled against sourceCommandId). */
  inputId: string;
  /** The attachment command side: AttachmentRef is already mapped to a core TurnAttachment at the handler layer. */
  attachments?: TurnAttachment[];
  browserAmbientContext?: SendInputOptions["browserAmbientContext"];
  intent?: TurnInputIntentMetadata;
  /** The single-execution constraint of a standard Selection; never rewrites the Session Selection. */
  modelExecution?: SendInputOptions["modelExecution"];
  sharedContextRefs?: SendInputOptions["sharedContextRefs"];
  toolDisallowlist?: readonly string[];
  /** The current input must stay a future independent turn; it must not start directly just because admission happens to be idle. */
  requireQueue?: boolean;
  /** sendQueuedNow already holds the Core promotion lease and requires this admission to occupy only the idle slot. */
  requireIdle?: boolean;
  /** The stable reply address of a Bot inbound turn; exposed to CronCreate only inside this turn. */
  botDeliveryTarget?: SparkAutomationBotDeliveryTarget;
}

export type StartPromptTurnParams = StartPromptTurnParamsBase & TurnBackgroundAttribution;

export interface PromptTurnStartResult {
  /** Core admission is complete; does not wait for TurnStarted or projection commit. */
  turnStarted: Promise<void>;
  /** The real Core completion promise, for lifecycle cleanup only, not part of the ACK boundary. */
  completion?: Promise<unknown>;
  admission: SendInputResult;
  /** Compatibility with old callers; the initial ACK no longer depends on messageId. */
  messageId?: string;
}

export class V4PromptRejectedError extends Error {
  readonly turnStartUncertain = false;

  constructor(
    readonly reasonCode: "restoreWarning" | "activePrompt" | typeof MODEL_UNAVAILABLE_REASON_CODE,
    message: string,
  ) {
    super(message);
    this.name = "V4PromptRejectedError";
  }
}

/** The old queue promotion compatibility predicate: the new Core admission no longer produces a projection-authority uncertain state. */
export function isPromptTurnStartUncertainFailure(_error: unknown): boolean {
  return false;
}

/**
 * Runs only the model admission check of a prompt, accepting no input and touching no turn lifecycle.
 * edit/retry reuse this entry before submitting the branch cut, avoiding two sets of catalog rules for destructive operations versus ordinary sends.
 */
export async function preflightPromptTurn(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: StartPromptTurnParams,
): Promise<void> {
  // The execution of a queued input applies only at the promotion boundary; admission always pre-checks as an ordinary Selection, for promotion after card expiry.
  const usesExecutionSelection =
    params.modelExecution?.selectionScope === "execution" && !params.requireQueue;
  if (!usesExecutionSelection && record.restoreWarning) {
    // Cold recovery after an app restart may run before the provider registry push;
    // at record creation it judges "model unresolvable" and raises the alarm; by the time the registry arrives the runtime
    // is long serviceable, but nobody comes back to clear this one-shot flag - sends are rejected forever (the user can only unlock by manually
    // switching models). Before the gate, re-evaluate through the host capability: with a usable target, clear the stale alarm; then the same
    // model-admission check below still validates the current selection; never fall back to another model or clear the persisted selection here.
    // Still no usable model / host unsupported -> keep rejecting.
    if (host.hasUsableRuntimeModelTarget?.(record) === true) {
      host.logger?.info?.("v4 restoreWarning cleared by model catalog recovery", {
        sessionId: record.app.sessionId,
        warningType: record.restoreWarning.type,
      });
      record.restoreWarning = undefined;
    }
  }
  if (!usesExecutionSelection && record.restoreWarning) {
    throw new V4PromptRejectedError("restoreWarning", record.restoreWarning.message);
  }
  // An ordinary Selection must be rejected before ACK, avoiding silently dropped input after a background Model creation failure.
  // Bug cause: an execution Selection with a declarative fallback was once rejected here as an ordinary Selection,
  // making a Highspeed Provider/Model absence fail directly before Core executed the fallback. Only when non-queued
  // and the fallback declaration matches the execution Provider is resolution deferred to Core; compact, goal, and old-protocol
  // session/send share the same adjudication here.
  const unavailable = resolveTurnModelAdmissionMessage(record, {
    selection: params.intent?.modelSelection,
    modelExecution: params.modelExecution,
    requireQueue: params.requireQueue,
  });
  if (unavailable) throw new V4PromptRejectedError(MODEL_UNAVAILABLE_REASON_CODE, unavailable);
}

/**
 * The entry only does model/persistence precondition validation, then calls app -> Core admission. When Core returns started,
 * a background lifecycle awaits completion to clean turn attribution and broadcast state; the RPC itself returns the admission receipt immediately.
 */
export async function startPromptTurn(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: StartPromptTurnParams,
): Promise<PromptTurnStartResult> {
  await preflightPromptTurn(host, record, params);
  return startPromptTurnAfterPreflight(host, record, params);
}

/**
 * destructive edit/retry have already run the same admission check before the branch cut; the result must be consumed directly after commit.
 * Bug root cause: reading the mutable Registry again would reject the replacement input after history was already truncated.
 */
export async function startPreflightedPromptTurn(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: StartPromptTurnParams,
): Promise<PromptTurnStartResult> {
  return startPromptTurnAfterPreflight(host, record, params);
}

async function startPromptTurnAfterPreflight(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: StartPromptTurnParams,
): Promise<PromptTurnStartResult> {
  if (record.persistence === "deferred") record.persistence = "immediate";

  const previousAutomationId = record.activeAutomationId;
  const previousOffPeakTaskId = record.activeOffPeakTaskId;
  const previousBotDeliveryTarget = record.activeBotDeliveryTarget;
  const activeAutomationId = resolveTurnAutomationId(params);
  const activeOffPeakTaskId = resolveTurnOffPeakTaskId(params);
  const turnToolDisallowlist = buildTurnToolDisallowlist(
    params,
    activeAutomationId,
    activeOffPeakTaskId,
  );
  if (activeAutomationId) record.activeAutomationId = activeAutomationId;
  if (activeOffPeakTaskId) {
    // The same-shape marker of an idle dispatch turn, for offpeak-port to reject recursive OffPeakCreate before tool execution.
    record.activeOffPeakTaskId = activeOffPeakTaskId;
  }
  record.activeBotDeliveryTarget = params.botDeliveryTarget;

  let admission: SendInputResult;
  try {
    admission = await record.app.sendInput(
      {
        text: params.content,
        ...(params.attachments ? { attachments: params.attachments } : {}),
      },
      {
        // The Bootstrap controller was once treated as the Core busy truth and cleaned by the projection watchdog;
        // now Core admission itself holds the reservation, and Stop also calls Core execution directly.
        delivery: "start_turn",
        ...(params.intent?.requestedDelivery === "guide"
          ? { queueDelivery: "guide" as const }
          : {}),
        ...(params.browserAmbientContext
          ? { browserAmbientContext: params.browserAmbientContext }
          : {}),
        inputId: params.inputId,
        ...turnBackgroundAttributionOf({
          automationId: activeAutomationId,
          // Attribution uses the resolved id: a resume segment must enter core loop state even when only backstopped by the inputId prefix.
          offPeakTaskId: activeOffPeakTaskId,
          offPeakRunType: params.offPeakRunType,
        }),
        intent: params.intent,
        ...(params.modelExecution ? { modelExecution: params.modelExecution } : {}),
        ...(params.sharedContextRefs ? { sharedContextRefs: params.sharedContextRefs } : {}),
        ...(turnToolDisallowlist ? { toolDisallowlist: turnToolDisallowlist } : {}),
        ...(params.requireQueue ? { requireQueue: true } : {}),
        ...(params.requireIdle ? { requireIdle: true } : {}),
        queryId: params.inputId as SendInputOptions["queryId"],
      },
    );
  } catch (error) {
    clearPromptRecordState(
      record,
      previousAutomationId,
      previousOffPeakTaskId,
      previousBotDeliveryTarget,
    );
    await host.afterLegacyStateMutation?.(record, "prompt_failed");
    throw error;
  }

  if (admission.kind === "rejected") {
    clearPromptRecordState(
      record,
      previousAutomationId,
      previousOffPeakTaskId,
      previousBotDeliveryTarget,
    );
    throw new V4PromptRejectedError(
      "activePrompt",
      `Core prompt admission rejected: ${admission.reason}`,
    );
  }

  if (admission.kind === "queued") {
    clearPromptRecordState(
      record,
      previousAutomationId,
      previousOffPeakTaskId,
      previousBotDeliveryTarget,
    );
    return { admission, turnStarted: Promise.resolve() };
  }

  const completion = runWithSessionResidencyFinalization(record, async () => {
    let mutationReason = "prompt_completed";
    try {
      await admission.completion;
    } catch (error) {
      mutationReason = "prompt_failed";
      host.logger?.warn?.("v4 background turn failed", {
        error: error instanceof Error ? error.message : String(error),
        inputId: params.inputId,
        sessionId: record.app.sessionId,
      });
    } finally {
      clearPromptRecordState(
        record,
        previousAutomationId,
        previousOffPeakTaskId,
        previousBotDeliveryTarget,
      );
      await host.afterLegacyStateMutation?.(record, mutationReason);
    }
  });
  void completion.catch(() => undefined);
  host.logger?.info?.("v4 prompt admitted", {
    attachmentCount: params.attachments?.length ?? 0,
    inputId: params.inputId,
    sessionId: record.app.sessionId,
    textLength: params.content.length,
  });
  return { admission, completion, turnStarted: Promise.resolve() };
}

function clearPromptRecordState(
  record: V4SessionRecordView,
  previousAutomationId: string | undefined,
  previousOffPeakTaskId: string | undefined,
  previousBotDeliveryTarget: V4SessionRecordView["activeBotDeliveryTarget"],
): void {
  record.activeAutomationId = previousAutomationId;
  // The idle-turn identity is restored with the turn under the same rule as automation, preventing cross-turn residue from mis-rejecting OffPeakCreate.
  record.activeOffPeakTaskId = previousOffPeakTaskId;
  record.activeBotDeliveryTarget = previousBotDeliveryTarget;
}

export function buildTurnToolDisallowlist(
  params: Pick<StartPromptTurnParams, "automationId" | "offPeakTaskId" | "toolDisallowlist">,
  activeAutomationId = params.automationId,
  activeOffPeakTaskId = params.offPeakTaskId,
): readonly string[] | undefined {
  const tools = new Set(params.toolDisallowlist ?? []);
  if (activeAutomationId) {
    // Once the Host explicitly injects the automation identity, later model steps must not re-expose Cron write tools.
    for (const toolName of AUTOMATION_MUTATION_TOOL_NAMES) tools.add(toolName);
  }
  if (activeOffPeakTaskId) {
    // An idle dispatch turn hides OffPeakCreate (preventing recursive self-spawning); OffPeakList stays read-only.
    // An automation turn does not add this item - a cron turn allows OffPeakCreate (scheduled spawning of idle tasks).
    for (const toolName of OFF_PEAK_MUTATION_TOOL_NAMES) tools.add(toolName);
  }
  return tools.size > 0 ? [...tools] : undefined;
}

export function resolveTurnAutomationId(
  params: Pick<StartPromptTurnParams, "automationId">,
): string | undefined {
  // Bug cause: commandId/inputId can be caller-specified, so tracking fields must not be promoted to the authorization identity of CronPauseSelf.
  return params.automationId?.trim() || undefined;
}

export function resolveTurnOffPeakTaskId(
  params: Pick<StartPromptTurnParams, "offPeakTaskId" | "inputId">,
): string | undefined {
  const explicit = params.offPeakTaskId?.trim();
  if (explicit) return explicit;
  // Fallback: a resume dispatch inputId looks like `offpeak-<uuid>:resume:<uuid>`; a first-segment dispatch has no fixed prefix,
  // so the primary signal must be an explicit offPeakTaskId (host dispatches always pass it explicitly).
  const inputId = params.inputId.trim();
  if (!inputId.startsWith(OFF_PEAK_INPUT_ID_PREFIX)) return undefined;
  const separatorIndex = inputId.indexOf(":");
  const offPeakTaskId = separatorIndex >= 0 ? inputId.slice(0, separatorIndex) : inputId;
  return offPeakTaskId.length > OFF_PEAK_INPUT_ID_PREFIX.length ? offPeakTaskId : undefined;
}

export function turnBackgroundAttributionOf(params: {
  automationId?: string;
  offPeakTaskId?: string;
  offPeakRunType?: "init" | "resume";
}): TurnBackgroundAttribution {
  if (params.automationId) return { automationId: params.automationId };
  if (params.offPeakTaskId) {
    return {
      offPeakTaskId: params.offPeakTaskId,
      ...(params.offPeakRunType ? { offPeakRunType: params.offPeakRunType } : {}),
    };
  }
  return {};
}

const AUTOMATION_MUTATION_TOOL_NAMES = ["CronCreate", "CronUpdate", "CronDelete"] as const;
// An independent constant, never merged into AUTOMATION_MUTATION_TOOL_NAMES (a cron turn allows OffPeakCreate).
// Same value as core turn-loop-state - an idle turn also hides SendMessage / Workflow (both would restart a sub-Agent outside this turn
// modelExecution).
const OFF_PEAK_INPUT_ID_PREFIX = "offpeak-";
const OFF_PEAK_MUTATION_TOOL_NAMES = OFF_PEAK_EXECUTION_TOOL_DENYLIST;
