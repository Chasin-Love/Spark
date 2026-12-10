import type { ConversationSharePreflightRequest } from "@/conversation-share-interaction/contract.js";
import { scheduleConversationSharePreflightRequest } from "@/conversation-share-interaction/conversationSharePreflightRequest.js";

/** The effect returns a cancel function; when dependencies change or on unmount the old generation is voided, and state is still updated by the passed-in owner callbacks. */
export function beginSharePreflight<T>(owner: ConversationSharePreflightRequest<T>): () => void {
  return scheduleConversationSharePreflightRequest(owner);
}
