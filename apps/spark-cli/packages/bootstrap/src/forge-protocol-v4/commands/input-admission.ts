// Shared V4 user-input admission pieces: body/attachment non-empty validation, held queue adjudication, and the
// Selection/Mode pinning of the old sending side. These primitives are consumed together by the five command groups session-flow / goal-compact / session-mgmt /
// queue / fork-edit-retry, a horizontal capability of the commands layer,
// so they sit under commands/ alongside prompt-turn.ts and record-access.ts,
// rather than lodging inside one handler file.
import type { SubmissionMode } from "@spark/shared/forge-protocol-v4";
import { isHighspeedProviderId, resolveExecutionState, type ModelSelection } from "@spark/shared";
import type { TurnAttachment } from "@spark/core";
import type { SteerTurnOptions } from "../../app/types.js";
import { parseProviderQualifiedModelSelection } from "../../app/provider-registry-selection.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "./types.js";

export class V4InputAdmissionRejectedError extends Error {
  constructor(
    readonly reasonCode: string,
    message: string,
  ) {
    super(message);
    this.name = "V4InputAdmissionRejectedError";
  }
}

/** Unified V4 user-input admission: at least one of body or attachments must exist. */
export function hasPromptInput(text: string, attachments: readonly unknown[] | undefined): boolean {
  return text.trim().length > 0 || Boolean(attachments && attachments.length > 0);
}

/** Under held (inputRouting.mode=choice), sendText/sendGoalCommand missing disposition -> reject (10 section 6.4). */
export class V4HeldQueueDispositionRequiredError extends Error {
  readonly reasonCode = "heldQueueDispositionRequired";
  constructor() {
    super("held queue requires heldQueueDisposition (clearQueueAndSend | keepQueueAndSend)");
    this.name = "V4HeldQueueDispositionRequiredError";
  }
}

/** The queue was added/removed by another end after the confirmation box opened: the stale confirmation must not keep clearing/keeping and sending. */
export class V4HeldQueueConfirmationStaleError extends Error {
  readonly reasonCode = "guard.heldQueueConfirmationStale";
  constructor() {
    super("paused queue changed after send confirmation opened");
    this.name = "V4HeldQueueConfirmationStaleError";
  }
}

export async function enqueueDeferredInputForBusyWork(
  record: V4SessionRecordView,
  text: string,
  options: {
    commandKind?: SteerTurnOptions["commandKind"];
    inputId: string;
    queryId: SteerTurnOptions["queryId"];
    intent?: SteerTurnOptions["intent"];
    attachments?: TurnAttachment[];
    toolDisallowlist?: SteerTurnOptions["toolDisallowlist"];
  },
): Promise<boolean> {
  if (!record.app.enqueueDeferredInput) return false;
  const result = await record.app.enqueueDeferredInput(text, {
    ...(options.commandKind ? { commandKind: options.commandKind } : {}),
    delivery: "queue",
    inputId: options.inputId,
    ...(options.intent ? { intent: options.intent } : {}),
    ...(options.attachments ? { attachments: options.attachments } : {}),
    ...(options.toolDisallowlist ? { toolDisallowlist: options.toolDisallowlist } : {}),
    queryId: options.queryId,
  });
  if (result.kind === "queued") return true;
  throw new V4InputAdmissionRejectedError(
    result.reason === "input_too_large"
      ? "proto.payloadTooLarge"
      : result.reason === "empty_input"
        ? "proto.invalidPayload"
        : "fault.command.inputRejected",
    `deferred input rejected: ${result.reason}`,
  );
}

/**
 * Shared held choice adjudication (catalog B06/B07, adjudicated 2026-07-05): completed + queue>0 +
 * autoDrain=false (projection inputRouting.mode=choice) means input does not silently enqueue -
 * clear -> empty the queue first then startNow; keep -> keep the queue and startNow directly; missing -> reject.
 */
export async function applyHeldQueueDisposition(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  disposition: "clearQueueAndSend" | "keepQueueAndSend" | undefined,
  expectedQueueItemIds?: readonly string[],
): Promise<void> {
  const routing = host.getInputRoutingMode?.(record.app.sessionId) ?? null;
  if (routing !== "choice") return;
  if (!disposition) {
    throw new V4HeldQueueDispositionRequiredError();
  }
  if (expectedQueueItemIds) {
    const expected = new Set(expectedQueueItemIds);
    const sameItems =
      expected.size === expectedQueueItemIds.length &&
      host.getQueueLength?.(record.app.sessionId) === expected.size &&
      expectedQueueItemIds.every(
        (queueItemId) => host.getQueueItem?.(record.app.sessionId, queueItemId) !== null,
      );
    if (!sameItems) {
      throw new V4HeldQueueConfirmationStaleError();
    }
  }
  if (disposition === "clearQueueAndSend") {
    await record.app.clearQueueItems();
    host.clearQueuedTurnExecutions?.(record.app.sessionId);
  }
}

/** Model selection may happen during Bot parsing; validate only when admitting new input, never rewriting the already-frozen queue. */
export function resolveModelSelectionAtAdmission(
  current: ModelSelection | undefined,
  payload: { modelSelection?: ModelSelection; modelSelectionBasis?: ModelSelection },
): ModelSelection | undefined {
  const basis = payload.modelSelectionBasis;
  // Bug cause: when the Host async read lands after the model selection reaches the CLI, it writes the old value back into Session.
  // After the current value changes, use the owner truth; when the basis is unchanged, keep the Host-validated account mapping result.
  if (
    basis &&
    current &&
    (basis.providerId !== current.providerId ||
      basis.modelId !== current.modelId ||
      basis.options?.reasoningLevel !== current.options?.reasoningLevel)
  )
    return current;
  return payload.modelSelection;
}

/**
 * M3 compatibility admission: a new sending side explicitly submits Selection/Mode/Plan; an old sending side pins the
 * current Session values into the canonical intent at the CLI receive boundary. After pinning, Queue/Guide no longer read the mutable Session.
 */
export function resolveSubmittedExecutionState(
  record: V4SessionRecordView,
  payload: {
    modelSelection?: ModelSelection;
    modelSelectionBasis?: ModelSelection;
    mode?: SubmissionMode;
    planEnabled?: boolean;
  },
): { modelSelection: ModelSelection; mode: SubmissionMode; planEnabled: boolean } {
  // During cold recovery, a temporarily missing Provider leaves an empty runtime binding; group input carried no model, and the old logic
  // still reported an empty model after Provider recovery. Keep the Session selection retained by owner; the existing admission validation keeps rejecting invalid models.
  const sessionSelection =
    record.app.runtime?.getSessionModelSelection?.() ?? record.restoredModelSelection;
  let modelSelection = resolveModelSelectionAtAdmission(sessionSelection, payload);
  if (!modelSelection) {
    const entrySelection = sessionSelection
      ? undefined
      : parseProviderQualifiedModelSelection(record.app.getModel());
    if (!sessionSelection && !entrySelection) {
      throw new Error(`Session model must be provider-qualified: ${record.app.getModel()}`);
    }
    // Fix reason: getThoughtLevel() is the effective display fact of Active Model. Adding it back into
    // canonical intent would disguise a Config default as an explicit pin; an old sending side can only pin the sparse Selection
    // the Session already holds, and must not reinterpret it at admission.
    modelSelection = sessionSelection
      ? {
          providerId: sessionSelection.providerId,
          modelId: sessionSelection.modelId,
          ...(sessionSelection.options ? { options: { ...sessionSelection.options } } : {}),
        }
      : {
          providerId: entrySelection!.providerId,
          modelId: entrySelection!.modelId,
          ...(entrySelection!.options ? { options: { ...entrySelection!.options } } : {}),
        };
  }
  const current = resolveExecutionState({
    mode: record.app.getMode?.(),
    planEnabled: record.app.runtime?.getPlanEnabled?.(),
  });
  const state = resolveExecutionState(payload, current);
  return {
    modelSelection,
    mode: state.mode === "auto" ? "build" : state.mode,
    planEnabled: state.planEnabled,
  };
}

/**
 * A Highspeed Selection is valid only paired with the same-turn execution material. retry, edit resend, card expiry and
 * queue promotion, when lacking valid execution material of the current turn, all fall back through this resolver to the session-resident Selection;
 * deleting only modelExecution while keeping an account:*-highspeed-card Selection is forbidden (spec section 3 rule 13).
 * Reads only the session current value, never rewriting the session-resident model.
 */
export function resolveSessionFallbackModelSelection(record: V4SessionRecordView): ModelSelection {
  return resolveSubmittedExecutionState(record, {}).modelSelection;
}

/**
 * The queue may persist only ordinary submitted models. The bug root cause: the protocol allowed an arbitrary fallback target and the old write point trusted it directly,
 * so an old version or anomalous payload could write the internal Highspeed Provider back into a QueueItem. Both queue write paths are unified here
 * to filter by Provider Family; when the session-resident model is also polluted, reject the enqueue, forbidding further spread of the internal Selection.
 */
export function resolveOrdinaryQueueModelSelection(
  record: V4SessionRecordView,
  candidate?: ModelSelection,
): ModelSelection {
  const selection =
    candidate && !isHighspeedProviderId(candidate.providerId)
      ? candidate
      : resolveSessionFallbackModelSelection(record);
  if (isHighspeedProviderId(selection.providerId)) {
    throw new V4InputAdmissionRejectedError(
      "fault.command.inputRejected",
      "ordinary queue model selection is unavailable",
    );
  }
  return selection;
}
