// The queue command group: deleteQueueItem / editQueueItem / lockQueueItemEdit / releaseQueueItemEdit /
// reorderQueueItem / setAutoDrain / setFollowupMode / sendQueuedNow (native rework; group file boilerplate in session-flow.ts).
// Decision logic drives core directly (the app-layer queue API, moved in batch 1); queueItemId == core
// pendingInputId (same id space, no translation). Queue-change events are emitted by core runtime itself,
// advancing the v4 projection through gateway ingest - this group needs no legacy broadcast hook.
import type {
  CommandEnvelope,
  CommandPayloadMap,
  CommandResult,
} from "@spark/shared/forge-protocol-v4";
import { isHighspeedProviderId } from "@spark/shared";
import { createModelExecutionContext } from "../../../session-execution/index.js";
import { mapAttachmentRefsToTurnAttachments } from "../attachment-refs.js";
import { inputIntentMetadataFromQueueItem } from "../input-intent.js";
import { startPromptTurn, turnBackgroundAttributionOf } from "../prompt-turn.js";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost } from "../types.js";
import {
  applyGoalCommand,
  parseGoalObjectiveFromCommandText,
  startManualCompact,
  V4GoalCompactRejectedError,
} from "./goal-compact.js";
import { resolveSessionFallbackModelSelection } from "../input-admission.js";
import { preemptActiveTurnAndWait } from "./session-flow.js";
import { V4CommandNoopError } from "../../v4-gateway.js";
import { commandExecutionContextOf } from "../executor.js";
export { V4SessionIdleTimeoutError } from "./session-flow.js";

/** sendQueuedNow cannot find the item original text in the projection (already drained/deleted or invalid id) -> reject. */
export class V4QueueItemTextUnavailableError extends Error {
  constructor(queueItemId: string) {
    super(`v4 sendQueuedNow queue item text unavailable: ${queueItemId}`);
    this.name = "V4QueueItemTextUnavailableError";
  }
}

export class V4QueueItemReservedError extends Error {
  readonly reasonCode = "guard.queueItemReserved";
  constructor(queueItemId: string) {
    super(`v4 sendQueuedNow queue item already reserved: ${queueItemId}`);
    this.name = "V4QueueItemReservedError";
  }
}

export class V4QueuePromotionCommitError extends Error {
  readonly reasonCode = "fault.command.queuePromotionCommitFailed";
  constructor(queueItemId: string) {
    super(`v4 sendQueuedNow started but failed to remove queue item: ${queueItemId}`);
    this.name = "V4QueuePromotionCommitError";
  }
}

export class V4QueueItemNotEditableError extends Error {
  readonly reasonCode = "guard.queueItemNotEditable";
  constructor(queueItemId: string) {
    super(`v4 queue item is not editable: ${queueItemId}`);
    this.name = "V4QueueItemNotEditableError";
  }
}

/** A frozen item (composer edit state, docs/ui/composer-edit-mode.md) rejects deletion, reorder, immediate send, and rewriting by others. */
export class V4QueueItemEditLockedError extends Error {
  readonly reasonCode = "guard.queueItemEditLocked";
  constructor(queueItemId: string) {
    super(`v4 queue item is locked by composer edit: ${queueItemId}`);
    this.name = "V4QueueItemEditLockedError";
  }
}

/** The edit lock declared by editQueueItem has been released or changed owner: the commit must not overwrite what others have seen since. */
export class V4QueueEditLockLostError extends Error {
  readonly reasonCode = "guard.queueEditLockLost";
  constructor(queueItemId: string) {
    super(`v4 queue edit lock is no longer held: ${queueItemId}`);
    this.name = "V4QueueEditLockLostError";
  }
}

export class V4QueuePromotionLeaseUnavailableError extends Error {
  readonly reasonCode = "guard.queuePromotionBusy";
  constructor(activeLeaseId?: string) {
    super(
      activeLeaseId
        ? `v4 queue promotion is owned by another lease: ${activeLeaseId}`
        : "v4 queue promotion requires an idle Core runtime",
    );
    this.name = "V4QueuePromotionLeaseUnavailableError";
  }
}

async function deleteQueueItem(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["deleteQueueItem"];
  const record = requireRecord(host, envelope.sessionId);
  const queueItem = host.getQueueItem?.(record.app.sessionId, payload.queueItemId) ?? null;
  // Core also rejects deleting a frozen item; give a discriminable guard here first, avoiding misreporting as itemMissing.
  if (record.app.runtime.getPendingInputEditLock?.(payload.queueItemId)) {
    throw new V4QueueItemEditLockedError(payload.queueItemId);
  }
  // A miss (a race of concurrent drain/duplicate delete) = noop, not a failure; keep a warn for observability.
  const removed = await record.app.removeQueueItem(payload.queueItemId);
  if (!removed) {
    host.logger?.warn?.("v4 deleteQueueItem missed", {
      queueItemId: payload.queueItemId,
      sessionId: record.app.sessionId,
    });
    // A miss once returned undefined, and the gateway would misreport a concurrent drain/duplicate delete as accepted;
    // a queue undo-edit could then restore an already-consumed old projection into the composer again.
    throw new V4CommandNoopError("queue.itemMissing");
  }
  if (queueItem) {
    host.deleteQueuedTurnExecution?.(record.app.sessionId, queueItem.sourceCommandId);
  }
  return undefined;
}

async function editQueueItem(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["editQueueItem"];
  const record = requireRecord(host, envelope.sessionId);
  const queueItem = host.getQueueItem?.(record.app.sessionId, payload.queueItemId) ?? null;
  if (queueItem?.kind === "compact") {
    // compact is a typed maintenance intent; allowing text edits would disguise it as ordinary input,
    // but commandKind stays compact, producing a compaction side effect inconsistent with the UI copy at consumption.
    throw new V4QueueItemNotEditableError(payload.queueItemId);
  }
  // Attachment mapping completes before writeback: an invalidated reference must surface before the queue item is rewritten.
  const attachments = payload.attachments
    ? await mapAttachmentRefsToTurnAttachments(record.app, payload.attachments)
    : undefined;
  // The user changed the model in the edit state: the Highspeed card and staged credentials frozen at enqueue must not override the new selection.
  const modelChanged =
    payload.modelSelection !== undefined &&
    JSON.stringify(payload.modelSelection) !== JSON.stringify(queueItem?.modelSelection);
  // The core reducer updates in place by id (position kept); a miss = noop + warn (same race semantics as delete).
  const result = await record.app.editQueueItem(payload.queueItemId, payload.newText, {
    ...(payload.editorId ? { editorId: payload.editorId } : {}),
    ...(payload.attachments
      ? {
          attachmentRefs: payload.attachments.map((ref) => ({ ...ref })),
          ...(attachments ? { attachments } : {}),
        }
      : {}),
    ...(payload.conversationQuotes ? { conversationQuotes: payload.conversationQuotes } : {}),
    ...(payload.modelSelection ? { modelSelection: payload.modelSelection } : {}),
    ...(payload.mode ? { mode: payload.mode } : {}),
    ...(payload.planEnabled !== undefined ? { planEnabled: payload.planEnabled } : {}),
    ...(modelChanged ? { dropHighspeed: true } : {}),
  });
  if (result === "editLocked") throw new V4QueueItemEditLockedError(payload.queueItemId);
  if (result === "lockLost") throw new V4QueueEditLockLostError(payload.queueItemId);
  if (result === "missing") {
    host.logger?.warn?.("v4 editQueueItem missed", {
      queueItemId: payload.queueItemId,
      sessionId: record.app.sessionId,
    });
    // The edit state enters the invalidated state from this (the original item was consumed or deleted); a miss must not be treated as saved.
    throw new V4CommandNoopError("queue.itemMissing");
  }
  if (modelChanged && queueItem) {
    host.deleteQueuedTurnExecution?.(record.app.sessionId, queueItem.sourceCommandId);
  }
  // An edit commit unlocks at the same time; if the frozen one was the queue head, auto-continuation needs re-evaluation.
  await host.afterLegacyStateMutation?.(record, "queue_item_edited");
  return undefined;
}

/**
 * After an edit commit, applies the new model/mode to other queued items (docs/ui/composer-edit-mode.md).
 * Item by item within the same command, walking the in-place rewrite path of editQueueItem; a missing body keeps the original input by core;
 * items promoted, deleted, or frozen while the dialog was open are skipped without error - the user intent targets only items still waiting.
 */
async function applyQueueItemsConfig(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["applyQueueItemsConfig"];
  const record = requireRecord(host, envelope.sessionId);
  let applied = 0;
  for (const queueItemId of payload.queueItemIds) {
    const queueItem = host.getQueueItem?.(record.app.sessionId, queueItemId) ?? null;
    if (!queueItem || queueItem.kind === "compact" || queueItem.dispatch.state !== "queued") {
      continue;
    }
    const modelChanged =
      payload.modelSelection !== undefined &&
      JSON.stringify(payload.modelSelection) !== JSON.stringify(queueItem.modelSelection);
    const result = await record.app.editQueueItem(queueItemId, undefined, {
      ...(payload.modelSelection ? { modelSelection: payload.modelSelection } : {}),
      ...(payload.mode ? { mode: payload.mode } : {}),
      ...(modelChanged ? { dropHighspeed: true } : {}),
    });
    if (result !== "edited") continue;
    applied += 1;
    if (modelChanged) host.deleteQueuedTurnExecution?.(record.app.sessionId, queueItem.sourceCommandId);
  }
  if (applied === 0) throw new V4CommandNoopError("queue.itemMissing");
  return undefined;
}

/** The composer edit state freezes a queued item: auto-continuation stops before it during editing, and the lock ownership is visible on all ends. */
async function lockQueueItemEdit(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["lockQueueItemEdit"];
  const record = requireRecord(host, envelope.sessionId);
  const queueItem = host.getQueueItem?.(record.app.sessionId, payload.queueItemId) ?? null;
  if (queueItem?.kind === "compact") throw new V4QueueItemNotEditableError(payload.queueItemId);
  const result = await record.app.lockQueueItemEdit(payload.queueItemId, {
    editorId: payload.editorId,
    clientId: envelope.clientId,
    // inputOrigin is trusted-injected by the Host, only used to show other ends whether the lock came from desktop or phone.
    ...(envelope.inputOrigin ? { inputOrigin: envelope.inputOrigin } : {}),
  });
  if (result === "reserved") throw new V4QueueItemReservedError(payload.queueItemId);
  if (result === "lockedByOther") throw new V4QueueItemEditLockedError(payload.queueItemId);
  if (result === "missing") throw new V4CommandNoopError("queue.itemMissing");
  return undefined;
}

/** Releases the edit lock: the initiating end cancelled/refreshed self-heal, or another end releases manually while the initiator is offline. */
async function releaseQueueItemEdit(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["releaseQueueItemEdit"];
  const record = requireRecord(host, envelope.sessionId);
  const released = await record.app.releaseQueueItemEdit(payload.queueItemId);
  if (!released) throw new V4CommandNoopError("queue.editLockMissing");
  // The frozen one may be exactly the queue head: after unlocking, auto-continuation must be re-evaluated, or an idle session stays stuck here.
  await host.afterLegacyStateMutation?.(record, "queue_edit_lock_released");
  return undefined;
}

async function reorderQueueItem(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["reorderQueueItem"];
  const record = requireRecord(host, envelope.sessionId);
  if (record.app.runtime.getPendingInputEditLock?.(payload.queueItemId)) {
    throw new V4QueueItemEditLockedError(payload.queueItemId);
  }
  // beforeQueueItemId = null -> move to the queue tail (protocol and app API same shape, passed through directly).
  const moved = await record.app.reorderQueueItem(payload.queueItemId, payload.beforeQueueItemId);
  if (!moved) {
    host.logger?.warn?.("v4 reorderQueueItem missed", {
      queueItemId: payload.queueItemId,
      sessionId: record.app.sessionId,
    });
  }
  return undefined;
}

async function setAutoDrain(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["setAutoDrain"];
  const record = requireRecord(host, envelope.sessionId);
  await record.app.setQueueAutoDrain(payload.autoDrain);
  if (payload.autoDrain) {
    // Flipping only the authorization bit is not enough: an idle-paused queue has no active turn to start the head for it. Reuse the CLI
    // authoritative ready hook: when busy only arm it, when idle promote immediately via the sendQueuedNow atomic path.
    await host.afterLegacyStateMutation?.(record, "queue_auto_drain_resumed");
  }
  return undefined;
}

async function setFollowupMode(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["setFollowupMode"];
  const record = requireRecord(host, envelope.sessionId);
  await record.app.setFollowupMode(payload.mode);
  return undefined;
}

/**
 * sendQueuedNow：reserve → Core promotion lease → stop barrier → start/promote → remove。
 * - The complete QueueItem must be read; a text-only fallback loses sourceCommandId/attachments/client/order and is forbidden.
 * - stop reuses the session-flow semantics: goal-pause barrier (otherwise, when the verifier has not received abort,
 *   the queue cannot drain) -> abort; only abort, no await.
 * - Wait-idle semantics: the lock is released by the background turn finally (see prompt-turn file header 3),
 *   resending immediately after abort hits "A prompt is already running"; poll until the lock releases.
 * - Any step failing before start releases the reservation, the original item kept in place; removed only after start succeeds.
 */
async function sendQueuedNow(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["sendQueuedNow"];
  const record = requireRecord(host, envelope.sessionId);
  const reservationId = envelope.commandId;
  const autoDrainPromotion = commandExecutionContextOf(envelope)?.autoDrainPromotion === true;
  const foregroundPromotionLeaseId = `queue-promotion:${reservationId}`;
  const traceOptions = { traceContext: record.traceContext };
  let queueItemReserved = false;
  let startAdmitted = false;
  let leaseReleaseOwnedByBackground = false;
  let foregroundPromotionLeaseAcquired = false;
  try {
    const queueItem = host.getQueueItem?.(record.app.sessionId, payload.queueItemId) ?? null;
    if (queueItem === null) {
      throw new V4QueueItemTextUnavailableError(payload.queueItemId);
    }
    const acquirePromotionLease = (mode: "after-current" | "idle-only"): void => {
      const leaseResult = record.app.runtime.acquireForegroundPromotionLease({
        leaseId: foregroundPromotionLeaseId,
        mode,
        promotedInputId: queueItem.sourceCommandId,
      });
      if (leaseResult.kind !== "acquired") {
        throw new V4QueuePromotionLeaseUnavailableError(
          leaseResult.kind === "conflict" ? leaseResult.leaseId : undefined,
        );
      }
      foregroundPromotionLeaseAcquired = true;
    };
    // A frozen item cannot be promoted; auto-drain uses this to only stop, not misjudge the queue as failed and pause it.
    if (record.app.runtime.getPendingInputEditLock?.(payload.queueItemId)) {
      throw new V4QueueItemEditLockedError(payload.queueItemId);
    }
    if (autoDrainPromotion) acquirePromotionLease("idle-only");
    if (!(await record.app.reserveQueueItem(payload.queueItemId, reservationId, traceOptions))) {
      // There is an await window between reserve and locking; when the lock wins the race, still report a discriminable lock error.
      if (record.app.runtime.getPendingInputEditLock?.(payload.queueItemId)) {
        throw new V4QueueItemEditLockedError(payload.queueItemId);
      }
      throw new V4QueueItemReservedError(payload.queueItemId);
    }
    queueItemReserved = true;
    const objective =
      queueItem.kind === "sendGoalCommand"
        ? parseGoalObjectiveFromCommandText(queueItem.text)
        : undefined;
    if (queueItem.kind === "sendGoalCommand" && !objective) {
      throw new V4GoalCompactRejectedError("emptyObjective", "Usage: /goal <objective>");
    }
    const attachments =
      queueItem.kind === "compact"
        ? undefined
        : await mapAttachmentRefsToTurnAttachments(record.app, queueItem.attachments);
    if (!autoDrainPromotion) acquirePromotionLease("after-current");
    if (!autoDrainPromotion) {
      await preemptActiveTurnAndWait(host, record, {
        abortMessage: "v4 sendQueuedNow preempts active turn",
        goalPausedMutationReason: "send_queued_now_goal_paused",
        preserveQueueAutoDrainOnCancel: true,
      });
    }
    if (
      !(await record.app.markQueueItemPromoting(payload.queueItemId, reservationId, traceOptions))
    ) {
      throw new V4QueueItemReservedError(payload.queueItemId);
    }
    if (queueItem.kind === "compact") {
      // The old promotion passed only commandId, losing the B at enqueue; restore the complete intent like ordinary input, never re-reading the Composer.
      const intent = inputIntentMetadataFromQueueItem(queueItem, queueItem.text);
      intent.modelSelection ??= resolveSessionFallbackModelSelection(record);
      await startManualCompact(host, record, {
        inputId: queueItem.sourceCommandId,
        foregroundPromotionLeaseId,
        intent,
      });
      leaseReleaseOwnedByBackground = true;
    } else if (queueItem.kind === "sendGoalCommand") {
      const intent = inputIntentMetadataFromQueueItem(queueItem, objective ?? queueItem.text);
      const goalContinuationWillStart = !(
        intent.planEnabled ??
        record.app.runtime?.getPlanEnabled?.() ??
        record.app.getMode?.() === "plan"
      );
      await applyGoalCommand(host, record, {
        displayText: queueItem.text,
        foregroundPromotionLeaseId,
        inputId: queueItem.sourceCommandId,
        intent,
        objective: objective!,
      });
      leaseReleaseOwnedByBackground = goalContinuationWillStart;
    } else {
      const intent = inputIntentMetadataFromQueueItem(queueItem, queueItem.text);
      // Manual promotion allows the Renderer to supply one new execution material for the same card; a different card is ignored, avoiding cross-card credential swaps.
      const refreshedHighspeedMatchesQueue =
        payload.highspeedMeta !== undefined &&
        queueItem.highspeed !== undefined &&
        payload.highspeedMeta.cardId === queueItem.highspeed.cardId &&
        payload.highspeedMeta.taskId === queueItem.highspeed.taskId;
      const ordinarySelection = isHighspeedProviderId(intent.modelSelection?.providerId)
        ? resolveSessionFallbackModelSelection(record)
        : intent.modelSelection;
      // Bug root cause: an old version persisted the temporary Highspeed Selection into QueueItem. After a process upgrade the
      // execution bundle is necessarily lost; without migration at the promotion boundary, it would keep using the internal Provider and error directly.
      intent.modelSelection = ordinarySelection;
      if (refreshedHighspeedMatchesQueue && payload.highspeedMeta) {
        intent.highspeed = payload.highspeedMeta;
      }
      // Credentials do not enter the queue persistence surface: first use the complete bundle supplied this time, then the CLI in-memory staging.
      const refreshedExecution =
        refreshedHighspeedMatchesQueue && payload.modelSelection && payload.modelExecution
          ? { modelSelection: payload.modelSelection, modelExecution: payload.modelExecution }
          : undefined;
      const stagedExecution =
        refreshedExecution ??
        host.readQueuedTurnExecution?.(record.app.sessionId, queueItem.sourceCommandId);
      // Bug root cause: QueueItem.modelSelection carried both the ordinary model and the temporary acceleration model, making edit restore and
      // the degradation targets polluted each other. The bundle is applied temporarily only at the promotion boundary; on failure the queue item keeps its own ordinary Selection.
      const highspeedStillValid =
        intent.highspeed !== undefined &&
        intent.highspeed.expiresAt > Date.now() &&
        stagedExecution !== undefined &&
        isHighspeedProviderId(stagedExecution.modelSelection.providerId);
      if (highspeedStillValid && stagedExecution) {
        intent.modelSelection = stagedExecution.modelSelection;
      } else if (intent.highspeed) {
        if (intent.highspeed.expiresAt > Date.now()) {
          host.logger?.warn?.("v4 queued Highspeed execution unavailable; using queued model", {
            cardId: intent.highspeed.cardId,
            queueItemId: queueItem.queueItemId,
            reason: "execution_missing",
            sessionId: record.app.sessionId,
          });
        }
        delete intent.highspeed;
        host.deleteQueuedTurnExecution?.(record.app.sessionId, queueItem.sourceCommandId);
      }
      // The fallback target is unified to the ordinary Selection above (rule 9). A new queue item bundle target is already the same;
      // for an old queue item "send now" where the service still holds the same card, the Renderer re-prepares with the persisted temporary Provider,
      // and target is also the temporary Provider; change it back here, avoiding a degradation still landing on the internal Provider.
      const turnExecution =
        highspeedStillValid && stagedExecution
          ? {
              ...stagedExecution.modelExecution,
              ...(stagedExecution.modelExecution.selectionFallback
                ? {
                    selectionFallback: {
                      ...stagedExecution.modelExecution.selectionFallback,
                      target: ordinarySelection,
                    },
                  }
                : {}),
            }
          : undefined;
      const started = await startPromptTurn(host, record, {
        content: queueItem.text,
        inputId: queueItem.sourceCommandId,
        // Even when manual promotion preempted an old execution, the clicked text is an ordinary user message, same as auto drain (reason in sendText).
        intent,
        requireIdle: true,
        // Bug root cause: promotion once replayed only inputId and the denylist, losing the trusted automation attribution.
        ...turnBackgroundAttributionOf({ automationId: queueItem.automationId }),
        toolDisallowlist: queueItem.toolDisallowlist,
        ...(turnExecution ? { modelExecution: createModelExecutionContext(turnExecution) } : {}),
        ...(attachments ? { attachments } : {}),
      });
      // An old fake app/compatibility command may not return an admission receipt; the real app already completed the started validation
      // at Core admission. Only an explicit queued/rejected can judge that promotion did not start.
      if (started.admission.kind === "queued" || started.admission.kind === "rejected") {
        throw new V4QueuePromotionLeaseUnavailableError();
      }
      // Credentials are already frozen into Core with this turn; destroy the staged copy right after a successful start, and keep it on the failure path so a retry can still accelerate.
      host.deleteQueuedTurnExecution?.(record.app.sessionId, queueItem.sourceCommandId);
    }
    startAdmitted = true;
    const removed = await record.app.removeQueueItem(payload.queueItemId, {
      reason: "promoted",
      reservationId,
      ...traceOptions,
    });
    if (!removed) throw new V4QueuePromotionCommitError(payload.queueItemId);
    if (queueItem.kind === "compact") {
      // A no-op compact may finish before the promoting item is deleted; its ready hook at that point still sees
      // dispatch=promoting and cannot consume the next typed intent. Passing the mutation
      // boundary once more after the deletion closes this race; a normal slow compact does not double-drain because the active controller exists.
      await host.afterLegacyStateMutation?.(record, "queue_compact_promoted");
    }
    return undefined;
  } finally {
    if (foregroundPromotionLeaseAcquired && !leaseReleaseOwnedByBackground) {
      record.app.runtime.releaseForegroundPromotionLease(foregroundPromotionLeaseId);
    }
    // Once start is admitted it must not be released, or a remove exception would make another end execute it twice; keep it
    // promoting then, for explicit resync/failure handling. A failure before start safely rolls back to queued.
    if (queueItemReserved && !startAdmitted) {
      await record.app.releaseQueueItemReservation(
        payload.queueItemId,
        reservationId,
        traceOptions,
      );
    }
  }
}

export const queueHandlers = {
  applyQueueItemsConfig,
  deleteQueueItem,
  editQueueItem,
  lockQueueItemEdit,
  releaseQueueItemEdit,
  reorderQueueItem,
  setAutoDrain,
  setFollowupMode,
  sendQueuedNow,
};
