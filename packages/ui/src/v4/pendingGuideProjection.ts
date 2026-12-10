import type { QueueItem, QueueState } from "@spark/shared/forge-protocol-v4";

export interface PendingGuideQueueProjection {
  pendingGuides: readonly QueueItem[];
  visibleQueue: QueueState;
}

/**
 * The CLI reliably carries the guide and the future queue with the same queue fact; the old UI rendered
 * queue.items directly, so a guide waiting for model-step injection was wrongly drawn as a next-turn message. Here the display is split only by the authoritative
 * admitted delivery, without copying or rewriting the accepted input state.
 */
export function projectPendingGuideQueue(
  queue: QueueState,
): PendingGuideQueueProjection {
  const pendingGuides: QueueItem[] = [];
  const visibleItems: QueueItem[] = [];
  for (const item of queue.items) {
    if (item.delivery.admitted === "guide") {
      pendingGuides.push(item);
    } else {
      visibleItems.push(item);
    }
  }
  return {
    pendingGuides,
    visibleQueue:
      visibleItems.length === queue.items.length
        ? queue
        : { ...queue, items: visibleItems },
  };
}
