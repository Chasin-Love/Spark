// After an edit submit, apply the new model/mode to the other queued messages (docs/ui/composer-edit-mode.md "Apply to other queued messages after submit").
// Candidates and the fields to carry are derived only from the current projection; when the dialog confirms they are recomputed from the projection at that time, not caching the list from when the dialog opened.
import { useCallback, useEffect, useRef } from "react";
import { isHighspeedProviderId, SPARK_AGENT_PROVIDER, type ModelSelection } from "@spark/shared";
import type { CommandAck, QueueItem, SubmissionMode } from "@spark/shared/forge-protocol-v4";
import { TID_V4_COMPOSER_EDIT_APPLY_QUEUE_DIALOG } from "@spark/shared/test-ids";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { toast } from "@/components/ui/toast.js";
import { useConfirmDialogStore } from "@/store/confirmDialogStore.js";
import { getModeOptionLabelMessageId } from "@/chat-input-toolbar/display.js";
import { thoughtLevelLabelId } from "@/chat-input-toolbar/thoughtLevelLabels.js";
import { logger } from "@/logger.js";

export interface QueueConfigApplySubmission {
  modelSelection?: ModelSelection;
  mode?: SubmissionMode;
}

export interface QueueConfigApplyPlan {
  queueItemIds: string[];
  modelSelection?: ModelSelection;
  mode?: SubmissionMode;
}

function sameModelSelection(a: ModelSelection | undefined, b: ModelSelection): boolean {
  return (
    a?.providerId === b.providerId &&
    a.modelId === b.modelId &&
    a.options?.reasoningLevel === b.options?.reasoningLevel
  );
}

/**
 * Candidates: items still waiting (queued), with no edit lock, non-compact, and not the item being edited. Carry only the fields that differ from the candidate;
 * return null if all are the same (no prompt). Highspeed is a single-turn acceleration card and is not used as a queued item's model.
 */
export function planQueueConfigApply(
  items: readonly QueueItem[],
  submitted: QueueConfigApplySubmission,
  excludeQueueItemId?: string,
): QueueConfigApplyPlan | null {
  const eligible = items.filter(
    (item) =>
      item.queueItemId !== excludeQueueItemId &&
      item.dispatch.state === "queued" &&
      !item.editLock &&
      item.kind !== "compact",
  );
  const model =
    submitted.modelSelection && !isHighspeedProviderId(submitted.modelSelection.providerId)
      ? submitted.modelSelection
      : undefined;
  const modelDiffers = (item: QueueItem) =>
    model !== undefined && !sameModelSelection(item.modelSelection, model);
  const modeDiffers = (item: QueueItem) =>
    submitted.mode !== undefined && item.mode !== submitted.mode;
  const targets = eligible.filter((item) => modelDiffers(item) || modeDiffers(item));
  if (targets.length === 0) return null;
  return {
    queueItemIds: targets.map((item) => item.queueItemId),
    ...(targets.some(modelDiffers) ? { modelSelection: model } : {}),
    ...(targets.some(modeDiffers) ? { mode: submitted.mode } : {}),
  };
}

/**
 * The originating side's confirmation dialog. On session switch or unmount, close any unsettled dialog, so configuration is not written to another session.
 */
export function useQueueConfigApplyPrompt(params: {
  sessionId: string | null;
  readQueueItems: () => readonly QueueItem[] | null;
  dispatchCommand: (
    type: "applyQueueItemsConfig",
    payload: Record<string, unknown>,
    targetSessionId: string | null,
  ) => Promise<CommandAck>;
}): (submitted: QueueConfigApplySubmission, excludeQueueItemId?: string) => void {
  const { sessionId, readQueueItems, dispatchCommand } = params;
  const { intl } = useSparkIntl();
  const pendingRef = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pendingRef.current?.abort();
      pendingRef.current = null;
    },
    [sessionId],
  );
  return useCallback(
    (submitted, excludeQueueItemId) => {
      const items = readQueueItems();
      const initial = items ? planQueueConfigApply(items, submitted, excludeQueueItemId) : null;
      if (!sessionId || !initial) return;
      const modeLabelId = initial.mode
        ? getModeOptionLabelMessageId(SPARK_AGENT_PROVIDER, { value: initial.mode })
        : null;
      const modeLabel = modeLabelId ? intl.formatMessage({ id: modeLabelId }) : initial.mode;
      const reasoning = initial.modelSelection?.options?.reasoningLevel;
      const reasoningId = reasoning ? thoughtLevelLabelId(reasoning) : undefined;
      const modelLabel = initial.modelSelection
        ? reasoning
          ? `${initial.modelSelection.modelId} · ${reasoningId ? intl.formatMessage({ id: reasoningId }) : reasoning}`
          : initial.modelSelection.modelId
        : undefined;
      const descriptionId =
        modeLabel && modelLabel
          ? "chat.composerEdit.applyQueue.modelAndMode"
          : modelLabel
            ? "chat.composerEdit.applyQueue.model"
            : "chat.composerEdit.applyQueue.mode";
      pendingRef.current?.abort();
      const controller = new AbortController();
      pendingRef.current = controller;
      void useConfirmDialogStore
        .getState()
        .requestConfirmation(
          {
            testId: TID_V4_COMPOSER_EDIT_APPLY_QUEUE_DIALOG,
            intent: "composer-edit-apply-queue",
            title: intl.formatMessage({ id: "chat.composerEdit.applyQueue.title" }),
            description: intl.formatMessage(
              { id: descriptionId },
              { mode: modeLabel ?? "", model: modelLabel ?? "" },
            ),
            confirmLabel: intl.formatMessage({ id: "chat.composerEdit.applyQueue.confirm" }),
            cancelLabel: intl.formatMessage({ id: "chat.composerEdit.applyQueue.cancel" }),
          },
          controller.signal,
        )
        .then(async (confirmed) => {
          if (pendingRef.current === controller) pendingRef.current = null;
          if (!confirmed || controller.signal.aborted) return;
          // While the dialog is open the queue is consumed as usual: recompute from the projection at confirmation time, and items that have left the queue are not sent.
          const latest = readQueueItems();
          const plan = latest
            ? planQueueConfigApply(
                latest,
                { modelSelection: initial.modelSelection, mode: initial.mode },
                excludeQueueItemId,
              )
            : null;
          if (!plan) return;
          try {
            const ack = await dispatchCommand("applyQueueItemsConfig", { ...plan }, sessionId);
            logger.info("[composer-edit] Apply the config to the queued message", {
              sessionId,
              count: plan.queueItemIds.length,
              status: ack.status,
              reasonCode: ack.reasonCode,
            });
            if (ack.status === "rejected" || ack.status === "failed" || ack.status === "stale")
              toast(intl.formatMessage({ id: "chat.composerEdit.applyQueue.failed" }));
          } catch (error) {
            logger.warn("[composer-edit] Failed to apply the config to the queued message", { sessionId, error });
            toast(intl.formatMessage({ id: "chat.composerEdit.applyQueue.failed" }));
          }
        });
    },
    [dispatchCommand, intl, readQueueItems, sessionId],
  );
}
