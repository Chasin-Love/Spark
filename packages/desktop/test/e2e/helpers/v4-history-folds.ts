import {
  TID_CHAT_ASSISTANT_HISTORY_CONTENT,
  TID_CHAT_ASSISTANT_HISTORY_TRIGGER,
} from "@spark/shared/test-ids";

// Reading conventions for the "processed" fold (ConversationTurnGroup's history collapse), see docs/ui/chat-virtual-scroll.md.
//
// Fix reason: after the latest turn ends, the fold no longer remounts under a new parent (f207b93cda); it plays the collapse animation in place.
// During the animation the fold content (data-history-open="false") is still in the DOM and unmounts only when the animation ends. Judging
// "row appeared" by isExisting alone can grab a node mid-collapse that is about to unmount, and all later card reads miss
// (container measurement: the first poll hits, and 300 ms later the node is gone for good). So "appeared" must also require
// not being inside a collapsing fold; card-reading polls must also reopen collapsed folds every round.

/** Open all collapsed "processed" folds, as if the user clicked each open. */
export async function openClosedHistoryFolds(): Promise<void> {
  await browser.execute((triggerPrefix: string) => {
    for (const trigger of document.querySelectorAll<HTMLElement>(
      `[data-testid^="${triggerPrefix}-"][data-history-open="false"]`,
    )) {
      trigger.click();
    }
  }, TID_CHAT_ASSISTANT_HISTORY_TRIGGER);
}

/** The node hit by the selector is in the DOM and not inside a collapsed (or collapsing) "processed" fold. */
export async function isOutsideClosedHistory(selector: string): Promise<boolean> {
  return browser.execute(
    (target: string, contentPrefix: string) => {
      const node = document.querySelector(target);
      return (
        node !== null &&
        node.closest(`[data-testid^="${contentPrefix}-"][data-history-open="false"]`) === null
      );
    },
    selector,
    TID_CHAT_ASSISTANT_HISTORY_CONTENT,
  );
}

/** Wait for the node to appear inside an expanded fold or outside any fold: reopen collapsed folds on each missed round. */
export async function revealOutsideClosedHistory(
  selector: string,
  timeoutMsg: string,
  timeout = 30_000,
): Promise<void> {
  await browser.waitUntil(
    async () => {
      if (await isOutsideClosedHistory(selector)) return true;
      await openClosedHistoryFolds();
      return false;
    },
    { timeout, timeoutMsg },
  );
}
