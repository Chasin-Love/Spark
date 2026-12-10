// The composer-edit-mode contract (docs/ui/composer-edit-mode.md): the edit mode's target, invalidation reasons, and edit scope rules.
// Editing the last message and editing a queued message both reuse the bottom composer: edit content lives in a separate edit scope, and the original draft stays untouched in its original
// scope, so after cancel, successful submit, or invalidation, switching back to the original scope fully restores it, with no separate snapshot needed.
import type { V4ConversationFileRewindPreviewResult } from "@spark/shared/forge-protocol-v4";

/** The edit scope's draft stays only in memory: edit content is not written to localStorage, and after a refresh only the original draft is restored. */
export const COMPOSER_EDIT_SCOPE_MARKER = "::composer-edit:";

export function isComposerEditScopeId(scopeId: string): boolean {
  return scopeId.includes(COMPOSER_EDIT_SCOPE_MARKER);
}

export function composerEditSessionKey(workspaceKey: string, sessionId: string): string {
  return `${workspaceKey}\0${sessionId}`;
}

export type ComposerEditTarget =
  | { kind: "userQuery"; rowId: number; entityId: string }
  | { kind: "queueItem"; queueItemId: string };

export type ComposerEditInvalidReason = "notLatest" | "queueItemRemoved" | "editLockLost";

export interface ComposerEditWorkspaceRewind {
  enabled: boolean;
  reason: string;
}

export interface ComposerEditSession {
  target: ComposerEditTarget;
  /** The edit scope used by this edit (createComposerEditScopeId). */
  scopeId: string;
  inputKind: "sendText" | "sendGoalCommand";
  /** The body text when edit mode was loaded; compared with the current body to tell whether there are unsaved changes. */
  loadedText: string;
  /** The projection has shown this editor's lock; before that the lock being missing only means the delta had not arrived, and it must not be judged as released. */
  lockConfirmed: boolean;
  /** The availability of "conversation + file reset" reported by the target user row; the status bar renders by it. */
  workspaceRewind?: ComposerEditWorkspaceRewind;
  /** The preview when "conversation + file reset" hits a file conflict; the status bar opens the conflict dialog. */
  conflictPreview?: V4ConversationFileRewindPreviewResult;
  /** Incremented on every click placeholder; the composer focuses the input after subscribing. */
  focusRequest: number;
}
