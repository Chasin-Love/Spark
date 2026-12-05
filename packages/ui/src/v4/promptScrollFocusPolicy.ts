import type { InputRouting } from "@spark/shared/zcode-protocol-v4";
import type { ConversationComposerSendOptions } from "@/v4/ConversationComposer.js";

export interface PromptScrollFocusPolicyInput {
  draftMode: boolean;
  inputRoutingMode: InputRouting["mode"] | null;
  heldQueueDisposition?: ConversationComposerSendOptions["heldQueueDisposition"];
}

/**
 * A new prompt focuses the bottom of the timeline only when it really takes the immediate-send path.
 * Reason: enqueue expresses a future intent, and the user may be reading earlier content right now, so enqueueing must not steal the reading position;
 * both explicit dispositions of a held choice immediately startNow, so they are the same as an ordinary direct send.
 */
export function shouldFocusTimelineAfterComposerSend(input: PromptScrollFocusPolicyInput): boolean {
  if (input.draftMode) return true;
  if (input.heldQueueDisposition) return true;
  return input.inputRoutingMode === "startNow";
}
