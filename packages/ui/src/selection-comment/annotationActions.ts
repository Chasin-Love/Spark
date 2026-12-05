import { useSyncExternalStore } from "react";
import { toast } from "@/components/ui/toast.js";
import {
  getConversationSelectionReferenceScope,
  getSentConversationSelections,
  removeConversationSelectionReferenceFromScope,
  restoreConversationSelectionReferenceInScope,
  subscribeConversationSelectionReferenceScopes,
} from "@/lib/conversationSelectionReference.js";

/** Undo window: deletion can be undone within 6 seconds, the other numbers fill in automatically, and are restored after the undo. */
export const ANNOTATION_UNDO_MS = 6000;

/**
 * Delete a whole annotation and offer an undo entry. Shared by the body edit popover and the composer annotation list,
 * both write directly to the scoped store, and the chip and the body mark stay on the same data through subscription.
 */
export function deleteConversationAnnotationWithUndo(options: {
  sessionId: string | null;
  workspaceKey: string;
  draftScopeKey?: string;
  id: string;
  formatMessage: (id: string) => string;
}): void {
  const { sessionId, workspaceKey, draftScopeKey, id, formatMessage } = options;
  const removed = removeConversationSelectionReferenceFromScope(
    sessionId,
    workspaceKey,
    id,
    draftScopeKey,
  );
  if (!removed) return;
  // Only the notice variants (info/warning/success) render the action button; the default variant would silently drop "Undo".
  toast(formatMessage("chat.selections.commentDeleted"), {
    variant: "info",
    durationMs: ANNOTATION_UNDO_MS,
    actionLabel: formatMessage("chat.selections.commentUndo"),
    dedupeKey: `conversation-annotation-delete:${workspaceKey}:${sessionId ?? ""}:${id}`,
    onAction: () => {
      if (
        !restoreConversationSelectionReferenceInScope(
          sessionId,
          workspaceKey,
          removed,
          draftScopeKey,
        )
      ) {
        toast(formatMessage("chat.selections.limit.count"), { variant: "warning" });
      }
    },
  });
}

/** The timeline reads the annotations and sent annotations in the main composer scope; the array references in the store are stable and can be used directly as a snapshot. */
export function useConversationAnnotationScope(sessionId: string, workspaceKey: string) {
  const references = useSyncExternalStore(subscribeConversationSelectionReferenceScopes, () =>
    getConversationSelectionReferenceScope(sessionId, workspaceKey),
  );
  const sent = useSyncExternalStore(subscribeConversationSelectionReferenceScopes, () =>
    getSentConversationSelections(sessionId, workspaceKey),
  );
  return { references, sent };
}
