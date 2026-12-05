/**
 * web-share-manage's external contract: the server operations the share management page depends on. The real HTTP implementation and the dev mock share this contract.
 * every method treats the server response as the single source of truth; callers do no optimistic updates.
 */
import type {
  ConversationShareManagedItem,
  ConversationShareManagedList,
  ConversationShareManagedUpdateRequest,
  ConversationShareTtlOptions,
} from "@spark/shared";

export { CONVERSATION_SHARE_MANAGE_PAGE_SIZE } from "@spark/shared";

export interface ConversationShareManageApi {
  /** reads the server-declared validity range; returns undefined when undeclared, and the management page shows no validity options. */
  ttlOptions(accessToken: string): Promise<ConversationShareTtlOptions | undefined>;
  /** lists the current logged-in user's unexpired active/revoked shares; the cursor passes the server's next_cursor back verbatim. */
  list(accessToken: string, cursor?: string): Promise<ConversationShareManagedList>;
  /** modifies access permission and/or validity (ttl_ms from now); carries at least one field. Returns the post-change server view. */
  update(
    accessToken: string,
    shareId: string,
    change: ConversationShareManagedUpdateRequest,
  ): Promise<ConversationShareManagedItem>;
  /** revokes a share; idempotent on an already-revoked share. */
  revoke(accessToken: string, shareId: string): Promise<ConversationShareManagedItem>;
  /** restores a revoked share without changing its validity; idempotent on an active share. */
  restore(accessToken: string, shareId: string): Promise<ConversationShareManagedItem>;
  /** deletes a share, unrecoverable; repeated deletes are idempotent. */
  remove(accessToken: string, shareId: string): Promise<void>;
}
