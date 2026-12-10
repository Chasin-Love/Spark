import type { ConversationSharePreflightRequest } from "@/conversation-share-interaction/contract.js";

/**
 * One request generation of the preflight effect. On cleanup it revokes not only the debounce but also voids RPC callbacks already issued.
 * Otherwise, after closing and reopening in the same scope or a quick reselection, an old success/failure would overwrite the new cache; the scope key cannot tell these generations apart.
 */
export function scheduleConversationSharePreflightRequest<T>(
  options: ConversationSharePreflightRequest<T>,
): () => void {
  let active = true;
  const timer = setTimeout(() => {
    void Promise.resolve()
      .then(options.request)
      .then(
        (result) => {
          if (active) options.onResolved(result);
        },
        (error: unknown) => {
          if (active) options.onRejected(error);
        },
      )
      .catch((error: unknown) => {
        if (active) options.onError(error);
      });
  }, 150);
  return () => {
    active = false;
    clearTimeout(timer);
  };
}
