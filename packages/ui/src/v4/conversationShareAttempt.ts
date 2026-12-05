import type { ConversationShareAttempt } from "@/store/conversationShareSelectionStore.js";

export type { ConversationShareAttempt } from "@/store/conversationShareSelectionStore.js";

export interface ConversationShareAttemptIdFactory {
  now?: () => number;
  randomUUID?: () => string | undefined;
}

export function ensureConversationShareAttempt(
  current: ConversationShareAttempt | null,
  attemptKey: string,
  sessionId: string,
  factory: ConversationShareAttemptIdFactory = {},
): ConversationShareAttempt {
  if (current?.key === attemptKey) return current;

  const now = factory.now ?? Date.now;
  const disclosureAcceptedAt = now();
  const requestSuffix = factory.randomUUID?.() ?? `${sessionId}-${disclosureAcceptedAt}`;

  // A retry must reuse the same idempotent request body. Previously only clientRequestId was reused,
  // while SessionPane regenerated disclosureAcceptedAt on every click, so payload_sha256 changed,
  // and the server recognized the same idempotency key as a request body conflict and returned 409.
  return {
    key: attemptKey,
    clientRequestId: `share-${requestSuffix}`,
    disclosureAcceptedAt,
  };
}

/** The idempotency key may be changed only when the server explicitly confirms the record is invalid; a timeout or waiting for review cannot be used to judge publish failure. */
export function retainConversationShareAttemptAfterFailure(
  attempt: ConversationShareAttempt,
  code?: number,
  rejectionRule?: string,
): ConversationShareAttempt | null {
  // 3218: the share has been revoked by the owner, and the old idempotency key would only keep returning the revoked error.
  if (code === 3211 || code === 3212 || code === 3218) return null;
  // 3210 + preparation_state_invalid: the preparation is no longer in an uploadable state, or the request for the same idempotency key has changed,
  // and keeping the old idempotency key would only keep hitting the same invalid record. Other 3210 cases (file changed, missing upload) can still be retried as is.
  return code === 3210 && rejectionRule === "preparation_state_invalid" ? null : attempt;
}
