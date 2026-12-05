import { BotChannelMessageContent } from "@/v4/ChannelMentionContent.js";
import { parsePromptConversationSelections } from "@/lib/conversationSelectionReference.js";
import { ConversationSelectionReferenceChip } from "@/v4/composer/ConversationSelectionReferenceChip.js";
import { BotGroupSourceLabel } from "@/v4/BotGroupSourceLabel.js";
import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { memo, useCallback, useMemo, useState, type CSSProperties } from "react";
import {
  TID_V4_QUEUE,
  TID_V4_QUEUE_ITEM,
  TID_V4_QUEUE_ITEM_DELETE,
  TID_V4_QUEUE_ITEM_EDIT,
  TID_V4_QUEUE_ITEM_EDIT_LOCK,
  TID_V4_QUEUE_ITEM_RELEASE_EDIT,
  TID_V4_QUEUE_ITEM_SEND_NOW,
  TID_V4_QUEUE_PAUSED_BANNER,
  TID_V4_QUEUE_RESUME,
  testId,
} from "@spark/shared/test-ids";
import type { QueueState } from "@spark/shared/zcode-protocol-v4";
import { ArrowUpFromLine, GripVertical, PencilIcon, Trash2Icon } from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { runUserAction, runUserActionAsync } from "@/lib/userActionTelemetry.js";

export interface ConversationQueuePanelProps {
  queue: QueueState;
  /** Delete a queue item (deleteQueueItem command). */
  onDeleteItem?: (queueItemId: string) => void;
  /** Edit this item in the bottom composer: freeze first (lockQueueItemEdit), and enter edit state after accepted. */
  onEditItem?: (queueItemId: string) => Promise<void> | void;
  /** The target item waiting for the lock ACK; lock only that row. */
  pendingEditQueueItemId?: string | null;
  /** This window's editor id: tells whether the freeze lock belongs to this side ("editing below") or another window/device. */
  editorId?: string;
  /** The queue item this side's edit state is editing (null when there is no edit state); the "local lock" belongs only to this item. */
  activeEditQueueItemId?: string | null;
  /** Whether this side's edit-state lock has been confirmed in the projection. */
  activeEditLockConfirmed?: boolean;
  /** Manual "Release" when another window or device holds the lock (no timeout release after the initiator goes offline). */
  onReleaseEditLock?: (queueItemId: string) => void;
  /** Click this side's "Editing below" placeholder: only focus the input box. */
  onFocusEditInComposer?: () => void;
  /** Send the queue item immediately (sendQueuedNow command, stop the current one + consume this item). */
  onSendNow?: (queueItemId: string) => void;
  /** Drag-reorder an item (reorderQueueItem, move before the anchor; null = end of queue). */
  onMoveItem?: (queueItemId: string, beforeQueueItemId: string | null) => void;
  /** Resume the paused queue: CLI setAutoDrain(true), consume at once when idle, only arm when busy. */
  onResume?: () => Promise<void> | void;
}

type QueueItem = QueueState["items"][number];

/**
 * Edit lock ownership (docs/ui/composer-edit-mode.md "Lock release"): local lock = same editorId and the local edit state is editing that item.
 * Bug root cause:
 * - The lock ACK may come before the editLock projection; looking only at the projection, the row first goes back to a normal row and then becomes a placeholder. Before the projection confirms, the local edit state decides.
 * - It once judged the local side by editorId alone; when auto-release of a leftover lock failed after a refresh, the row had only a focus button and no "Release", and the queue head stayed frozen.
 *   A lock without a local edit state is always shown as the other side, with a "Release" entry.
 */
function resolveEditLockOwner(
  item: QueueItem,
  editorId: string | undefined,
  activeEditQueueItemId: string | null,
  activeEditLockConfirmed: boolean,
): "self" | "other" | null {
  const editingHere = activeEditQueueItemId === item.queueItemId;
  if (!item.editLock) return editingHere && !activeEditLockConfirmed ? "self" : null;
  return editingHere && item.editLock.editorId === editorId ? "self" : "other";
}

export interface V4QueueReorderAnchor {
  beforeQueueItemId: string | null;
  queueItemId: string;
}

export function resolveV4QueueReorderAnchor(
  items: readonly QueueItem[],
  activeQueueItemId: string,
  overQueueItemId: string,
): V4QueueReorderAnchor | null {
  if (activeQueueItemId === overQueueItemId) {
    return null;
  }

  const fromIndex = items.findIndex((item) => item.queueItemId === activeQueueItemId);
  const overIndex = items.findIndex((item) => item.queueItemId === overQueueItemId);
  if (fromIndex < 0 || overIndex < 0) {
    return null;
  }

  if (fromIndex < overIndex) {
    const itemsAfterRemoval = items.filter((item) => item.queueItemId !== activeQueueItemId);
    const overIndexAfterRemoval = itemsAfterRemoval.findIndex(
      (item) => item.queueItemId === overQueueItemId,
    );
    const nextItem = itemsAfterRemoval[overIndexAfterRemoval + 1];
    return {
      beforeQueueItemId: nextItem?.queueItemId ?? null,
      queueItemId: activeQueueItemId,
    };
  }

  return {
    beforeQueueItemId: overQueueItemId,
    queueItemId: activeQueueItemId,
  };
}

const restrictQueueDragToPanel: Modifier = ({
  transform,
  draggingNodeRect,
  activeNodeRect,
  containerNodeRect,
  windowRect,
}) => {
  const nodeRect = draggingNodeRect ?? activeNodeRect;
  const boundaryRect = containerNodeRect ?? windowRect;
  if (!nodeRect || !boundaryRect) {
    return {
      ...transform,
      x: 0,
    };
  }

  const minY = boundaryRect.top - nodeRect.top;
  const maxY = boundaryRect.bottom - nodeRect.bottom;
  return {
    ...transform,
    x: 0,
    y: Math.min(Math.max(transform.y, minY), maxY),
  };
};

interface QueueRowProps {
  item: QueueItem;
  index: number;
  intl: ReturnType<typeof useSparkIntl>["intl"];
  sortable: boolean;
  onDeleteItem?: (queueItemId: string) => void;
  onEditItem?: (queueItemId: string) => Promise<void> | void;
  editPending: boolean;
  onSendNow?: (queueItemId: string) => void;
  editLockOwner: "self" | "other" | null;
  onReleaseEditLock?: (queueItemId: string) => void;
  onFocusEditInComposer?: () => void;
}

const QueueRow = memo(function QueueRow({
  item,
  index,
  intl,
  sortable,
  onDeleteItem,
  onEditItem,
  onSendNow,
  editPending,
  editLockOwner,
  onReleaseEditLock,
  onFocusEditInComposer,
}: QueueRowProps) {
  const dispatchLocked = item.dispatch.state !== "queued";
  // A frozen item (composer edit state) is rejected by the CLI for delete, reorder and send-now; the UI hides these entries synchronously.
  const editLocked = editLockOwner !== null;
  const rowLocked = dispatchLocked || editPending || editLocked;
  const isCompact = item.kind === "compact";
  const parsedInput = {
    ...parsePromptConversationSelections(item.text),
    ...(item.conversationQuotes ? { references: item.conversationQuotes } : {}),
  };
  const attachmentNames = item.attachments.map((attachment) =>
    attachment.sourceKind === "topic-history"
      ? intl.formatMessage(
          { id: "chat.attachments.topicHistory" },
          { count: attachment.messageCount ?? 0 },
        )
      : attachment.fileName,
  );
  const {
    attributes,
    isDragging,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
  } = useSortable({
    disabled: !sortable || rowLocked,
    id: item.queueItemId,
  });

  const style = useMemo<CSSProperties>(
    () => ({
      transform: CSS.Transform.toString(
        transform
          ? {
              ...transform,
              // When dnd-kit sorts, it attaches a scale based on the over node's size;
              // a queue row is a fixed touch target, and scaling would briefly deform the button and text while dragging.
              scaleX: 1,
              scaleY: 1,
            }
          : null,
      ),
      transition,
      zIndex: isDragging ? 10 : undefined,
    }),
    [isDragging, transition, transform],
  );
  return (
    <li
      ref={setNodeRef}
      data-testid={testId(TID_V4_QUEUE_ITEM, item.queueItemId)}
      data-queue-item-id={item.queueItemId}
      data-index={index}
      data-kind={item.kind}
      data-dispatch-state={item.dispatch.state}
      data-edit-pending={editPending ? "true" : "false"}
      data-edit-locked={editLocked ? "true" : "false"}
      className={cn(
        "relative flex items-center gap-2 rounded-xl px-1.5 py-1 pr-1 transition-colors hover:bg-hover/30",
        isDragging ? "bg-hover/40 shadow-sm" : null,
        editPending ? "opacity-60" : null,
      )}
      style={style}
    >
      <ControlHintTooltip title={intl.formatMessage({ id: "chat.queue.drag" })}>
        <Button
          ref={setActivatorNodeRef}
          type="button"
          variant="ghost"
          size="icon-md"
          data-v4-queue-drag-handle="true"
          data-queue-item-id={item.queueItemId}
          aria-label={intl.formatMessage({ id: "chat.queue.drag" })}
          className="shrink-0 cursor-grab touch-none text-foreground-subtlest active:cursor-grabbing"
          disabled={rowLocked}
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-4" />
        </Button>
      </ControlHintTooltip>
      <span
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 truncate text-ui-base text-foreground",
          isCompact ? "font-mono" : null,
        )}
        title={parsedInput.visibleContent}
      >
        <span className="flex min-w-0 flex-col">
          <BotGroupSourceLabel source={item.botGroupSource} />
          <span className="truncate">
            <BotChannelMessageContent
              source={isCompact ? undefined : item.botGroupSource}
              text={isCompact ? "/compact" : parsedInput.visibleContent}
            />
          </span>
          {parsedInput.references.length ? (
            <ConversationSelectionReferenceChip references={parsedInput.references} />
          ) : null}
          {item.attachments.length > 0 ? (
            <span
              className="truncate text-ui-sm text-foreground-subtle"
              title={attachmentNames.join(", ")}
            >
              {attachmentNames.join(", ")}
            </span>
          ) : null}
        </span>
      </span>
      {editLockOwner === "self" ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid={testId(TID_V4_QUEUE_ITEM_EDIT_LOCK, item.queueItemId)}
          data-edit-lock-owner="self"
          className="shrink-0 text-ui-sm text-foreground-subtle"
          onClick={onFocusEditInComposer}
        >
          <PencilIcon className="size-3.5" />
          {intl.formatMessage({ id: "chat.composerEdit.inComposerHint" })}
        </Button>
      ) : null}
      {editLockOwner === "other" ? (
        <>
          <span
            data-testid={testId(TID_V4_QUEUE_ITEM_EDIT_LOCK, item.queueItemId)}
            data-edit-lock-owner="other"
            className="shrink-0 truncate text-ui-sm text-foreground-subtle"
          >
            {intl.formatMessage({ id: "chat.queue.editLockedByOther" })}
          </span>
          {onReleaseEditLock ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid={testId(TID_V4_QUEUE_ITEM_RELEASE_EDIT, item.queueItemId)}
              className="shrink-0 text-foreground-subtle hover:text-foreground"
              onClick={() => onReleaseEditLock(item.queueItemId)}
            >
              {intl.formatMessage({ id: "chat.queue.releaseEdit" })}
            </Button>
          ) : null}
        </>
      ) : null}
      {onSendNow && !editLocked ? (
        <Button
          type="button"
          variant="secondary"
          size="default"
          data-icon="inline-start"
          data-testid={testId(TID_V4_QUEUE_ITEM_SEND_NOW, item.queueItemId)}
          data-queue-item-id={item.queueItemId}
          disabled={rowLocked}
          onClick={() =>
            runUserAction({
              input: {
                featureId: "conversation.queue.item",
                action: "send_now",
                trigger: "button",
              },
              operation: () => onSendNow(item.queueItemId),
              completed: { resultSource: "optimistic_projection" },
              failureStage: "queue_send_now",
            })
          }
        >
          <ArrowUpFromLine className="size-3.5" />
          {intl.formatMessage({ id: isCompact ? "chat.queue.runNow" : "chat.queue.sendNow" })}
        </Button>
      ) : null}
      {onEditItem && !isCompact && !editLocked ? (
        <ControlHintTooltip title={intl.formatMessage({ id: "chat.queue.edit" })}>
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            data-testid={testId(TID_V4_QUEUE_ITEM_EDIT, item.queueItemId)}
            data-queue-item-id={item.queueItemId}
            aria-label={intl.formatMessage({ id: "chat.queue.edit" })}
            disabled={rowLocked}
            onClick={() => void onEditItem(item.queueItemId)}
          >
            <PencilIcon className="size-4" />
          </Button>
        </ControlHintTooltip>
      ) : null}
      {onDeleteItem && !editLocked ? (
        <ControlHintTooltip title={intl.formatMessage({ id: "chat.queue.remove" })}>
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            data-testid={testId(TID_V4_QUEUE_ITEM_DELETE, item.queueItemId)}
            data-queue-item-id={item.queueItemId}
            aria-label={intl.formatMessage({ id: "chat.queue.remove" })}
            disabled={rowLocked}
            onClick={() => onDeleteItem(item.queueItemId)}
          >
            <Trash2Icon className="size-4" />
          </Button>
        </ControlHintTooltip>
      ) : null}
    </li>
  );
});

/**
 * Vertical-slice queue panel: renders projection.queue.items + a single-item delete entry.
 * The queue exists during a running turn (sendText queues), and is the CLI projection's authoritative state (not renderer-local).
 */
function ConversationQueuePanelImpl({
  queue,
  onDeleteItem,
  onEditItem,
  pendingEditQueueItemId = null,
  editorId,
  activeEditQueueItemId = null,
  activeEditLockConfirmed = false,
  onReleaseEditLock,
  onFocusEditInComposer,
  onSendNow,
  onMoveItem,
  onResume,
}: ConversationQueuePanelProps) {
  const { intl } = useSparkIntl();
  const [resumePending, setResumePending] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
  );
  const itemIds = useMemo(() => queue.items.map((item) => item.queueItemId), [queue.items]);
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const overId = event.over?.id;
      if (!overId) return;
      const anchor = resolveV4QueueReorderAnchor(
        queue.items,
        String(event.active.id),
        String(overId),
      );
      if (!anchor) return;
      onMoveItem?.(anchor.queueItemId, anchor.beforeQueueItemId);
    },
    [onMoveItem, queue.items],
  );
  const handleResume = useCallback(async () => {
    if (!onResume || resumePending) return;
    setResumePending(true);
    try {
      await runUserActionAsync({
        input: { featureId: "conversation.queue.policy", action: "resume", trigger: "button" },
        operation: () => Promise.resolve(onResume()),
        completed: { resultSource: "authority_ack" },
        failureStage: "queue_resume",
      });
    } finally {
      setResumePending(false);
    }
  }, [onResume, resumePending]);

  if (queue.items.length === 0) return null;
  // Restores the old queue panel's blur layer that was missed in the v4 visual migration, so the list keeps a frosted background that fits the composer.
  return (
    <div
      data-testid={TID_V4_QUEUE}
      data-queue-count={queue.items.length}
      data-queue-auto-drain={queue.autoDrain ? "true" : "false"}
      className={cn(
        "relative z-0 w-full overflow-hidden rounded-t-2xl border-[0.5px] border-border bg-surface p-1 backdrop-blur-md",
        "-mb-7 pb-7",
      )}
    >
      {!queue.autoDrain ? (
        <div
          data-testid={TID_V4_QUEUE_PAUSED_BANNER}
          className="mb-1 flex min-h-10 items-center gap-3 rounded-xl border border-border/70 bg-surface-raised px-3 py-2 text-ui-base text-foreground"
        >
          <span className="min-w-0 flex-1">
            {intl.formatMessage({
              id:
                queue.pauseReason === "stopped"
                  ? "chat.queue.paused.stopped"
                  : queue.pauseReason === "error"
                    ? "chat.queue.paused.error"
                    : "chat.queue.paused.generic",
            })}
          </span>
          {onResume ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid={TID_V4_QUEUE_RESUME}
              aria-label={intl.formatMessage({ id: "chat.queue.resume.description" })}
              disabled={resumePending}
              className="shrink-0 text-foreground-subtle hover:text-foreground"
              onClick={() => void handleResume()}
            >
              {intl.formatMessage({ id: "chat.queue.resume" })}
            </Button>
          ) : null}
        </div>
      ) : null}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictQueueDragToPanel]}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
          <ul className="space-y-0.5">
            {queue.items.map((item, index) => (
              <QueueRow
                key={item.queueItemId}
                item={item}
                index={index}
                intl={intl}
                sortable={Boolean(onMoveItem)}
                onDeleteItem={onDeleteItem}
                onEditItem={onEditItem}
                onSendNow={onSendNow}
                editPending={pendingEditQueueItemId === item.queueItemId}
                editLockOwner={resolveEditLockOwner(
                  item,
                  editorId,
                  activeEditQueueItemId,
                  activeEditLockConfirmed,
                )}
                onReleaseEditLock={onReleaseEditLock}
                onFocusEditInComposer={onFocusEditInComposer}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
    </div>
  );
}

export const ConversationQueuePanel = memo(ConversationQueuePanelImpl);
