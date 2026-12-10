// Composer edit-mode orchestration (docs/ui/composer-edit-mode.md): enter / cancel / end editing, queue item freeze lock,
// invalidation judgment and lock self-healing after refresh. Edit content lives in a separate edit scope; the original draft stays in the original scope, restored on switching back.
// Invalidation looks only at the CLI projection (row.actions.canEdit, queue item, and editLock), and uses no timer.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type {
  AttachmentRef,
  CommandAck,
  ConversationRowTarget,
  ConversationSnapshot,
} from "@spark/shared/forge-protocol-v4";
import { createUuid, isHighspeedProviderId, type ConversationSelectionText } from "@spark/shared";
import {
  isConversationSelectionReference,
  setConversationSelectionReferenceScope,
} from "@/lib/conversationSelectionReference.js";
import { toast } from "@/components/ui/toast.js";
import { useConfirmDialogStore } from "@/store/confirmDialogStore.js";
import { TID_V4_COMPOSER_EDIT_SWITCH_DIALOG } from "@spark/shared/test-ids";
import { logger } from "@/logger.js";
import { parseConversationShareContext } from "@/lib/conversationShareContext.js";
import { v4QueuedCommandText } from "@/v4/slashCommands.js";
import { splitUserInputEpilogue } from "@/v4/ConversationUserInputEpilogue.js";
import { parseComposerPromptContexts } from "@/v4/composer/composerPromptContexts.js";
import { persistV4ComposerDraft, type V4ComposerDraft } from "@/v4/composer/composerDraftStore.js";
import {
  replaceComposerAttachmentsForScope,
  setComposerAttachmentPreviewUrlForScope,
} from "@/v4/composer/useComposerAttachments.js";
import type { ConversationAttachmentReadParams, ConversationTransport } from "@/v4/transport.js";
import { seedCodeCommentContextsForScope } from "@/v4/composer/useCodeCommentContexts.js";
import { seedWebElementContextsForScope } from "@/v4/composer/useWebElementContexts.js";
import { seedPptxElementReferencesForScope } from "@/v4/composer/usePptxElementReferences.js";
import { composerEditSessionKey } from "./contract.js";
import { ensureEditorIdentity, useEditorIdentity } from "./editorIdentity.js";
import type {
  ComposerEditInvalidReason,
  ComposerEditSession,
  ComposerEditTarget,
} from "./contract.js";
import {
  createComposerEditScopeId,
  getComposerEditSession,
  useComposerEditStore,
} from "./store.js";

type DispatchCommand = (
  type: "lockQueueItemEdit" | "releaseQueueItemEdit",
  payload: Record<string, unknown>,
  sessionId: string,
) => Promise<CommandAck>;

type DraftConfig = Pick<V4ComposerDraft, "mode" | "planEnabled" | "modelSelection">;

interface EditContent {
  inputKind: "sendText" | "sendGoalCommand";
  /** The original text including the serialized context blocks; on load it is split into visible body text and chips. */
  text: string;
  attachments: readonly AttachmentRef[];
  conversationQuotes?: readonly ConversationSelectionText[];
  config: DraftConfig;
}

/** Before the lock ACK the projection may already show this side's lock: during this window the self-healing logic must not treat it as a leftover lock and release it. */
const lockRequestsInFlight = new Set<string>();

/**
 * When editing a message the toolbar loads the configuration it had at submit time (the last message and queued items follow the same rule, docs/ui/composer-edit-mode.md);
 * fields missing from old messages / old queue items keep the current draft configuration. Old versions once persisted the single-turn Highspeed Provider into the input,
 * and loading it into the toolbar would pollute later fallbacks, so the Highspeed model is not loaded.
 */
function submittedEditConfig(
  submitted: Pick<DraftConfig, "mode" | "planEnabled" | "modelSelection">,
  fallback: DraftConfig,
): DraftConfig {
  const modelSelection =
    submitted.modelSelection && !isHighspeedProviderId(submitted.modelSelection.providerId)
      ? submitted.modelSelection
      : undefined;
  return {
    mode: submitted.mode ?? fallback.mode,
    planEnabled: submitted.planEnabled ?? fallback.planEnabled,
    modelSelection: modelSelection ?? fallback.modelSelection,
  };
}

export interface ComposerEditMode {
  editSession: ComposerEditSession | undefined;
  invalidReason: ComposerEditInvalidReason | null;
  editorId: string;
  pendingLockQueueItemId: string | null;
  beginUserQueryEdit: (target: ConversationRowTarget) => Promise<void>;
  beginQueueItemEdit: (queueItemId: string) => Promise<void>;
  /** Cancel: release the queue lock and switch back to the original scope; the original draft is restored with the scope. */
  cancelEdit: () => void;
  /** Edit submit succeeded: the lock was already released by editQueueItem, so only end edit mode. */
  finishEdit: () => void;
  releaseQueueItemEditLock: (queueItemId: string) => void;
  requestEditFocus: () => void;
}

// The preset actions are reused across renders, but must not share a scope with dispatch/releaseLock; otherwise an old command callback still holds the old pane.
function createEnterEditScope({
  readAttachment,
  remoteSessionId,
  workspaceIdentity,
  workspaceKey,
  workspacePath,
}: {
  readAttachment?: ConversationTransport["attachmentRead"];
  remoteSessionId?: string;
  workspaceIdentity?: string;
  workspaceKey: string;
  workspacePath: string;
}) {
  return (
    targetSessionId: string,
    target: ComposerEditTarget,
    content: EditContent,
    extra?: Partial<ComposerEditSession>,
  ) => {
    const scopeId = createComposerEditScopeId(targetSessionId);
    const parsed = parseComposerPromptContexts(content.text, {
      workspacePath,
      workspaceIdentity,
    });
    const visibleText = parseConversationShareContext(parsed.visibleContent).visibleContent;
    persistV4ComposerDraft(workspacePath, workspaceIdentity, scopeId, {
      text: visibleText,
      ...content.config,
    });
    const attachmentItems = replaceComposerAttachmentsForScope(
      workspacePath,
      workspaceIdentity,
      scopeId,
      content.attachments,
    );
    // Root cause of the bug: session-owned attachments have no local objectUrl, so the edit-mode media card has neither a thumbnail nor a way to open the gallery
    // (VI06/VI07 video preview E2E). Read back by original index like the message row; the video carries a row target,
    // and after deleting earlier attachments the preview is still read by the persisted original index.
    if (readAttachment) {
      content.attachments.forEach((attachment, index) => {
        const isVideo = attachment.mime.startsWith("video/");
        if (!isVideo && !attachment.mime.startsWith("image/")) return;
        const item = attachmentItems[index];
        if (!item) return;
        void readAttachment({
          sessionId: targetSessionId,
          ref: attachment.previewRef ?? attachment.ref,
          ...(isVideo ? { mediaType: attachment.mime } : {}),
          ...(isVideo && target.kind === "userQuery"
            ? {
                target: { rowId: target.rowId, entityId: target.entityId },
                attachmentIndex: index,
              }
            : {}),
        })
          .then((result) => {
            const url =
              "url" in result
                ? result.url
                : URL.createObjectURL(
                    new Blob([Uint8Array.from(result.bytes)], { type: result.mediaType }),
                  );
            const applied = setComposerAttachmentPreviewUrlForScope(
              workspacePath,
              workspaceIdentity,
              scopeId,
              item.id,
              url,
            );
            if (!applied && !("url" in result)) URL.revokeObjectURL(url);
          })
          .catch((error: unknown) =>
            logger.warn("[v4-composer-edit] Failed to read the attachment preview in edit mode", error),
          );
      });
    }
    seedCodeCommentContextsForScope(`${workspaceKey}\0${scopeId}`, parsed.codeComments);
    seedWebElementContextsForScope(workspacePath, workspaceIdentity, scopeId, parsed.webElements);
    seedPptxElementReferencesForScope(
      { workspacePath, workspaceIdentity, remoteSessionId },
      scopeId,
      parsed.pptxElements,
    );
    // Conversation references load as the composer's reference chips, and are carried back as structured quotes on submit.
    // Root cause of the bug: it once read only the structured conversationQuotes; references in the form of a `# userselect:` block at the end of the body were
    // stripped from the visible body by parseComposerPromptContexts and then lost outright (the AL attachment layout E2E showed one chip fewer in edit mode).
    // Same as the original inline editor: use the structured quotes if present, otherwise the references parsed from the body.
    const selections = content.conversationQuotes ?? parsed.conversationSelections;
    setConversationSelectionReferenceScope(
      scopeId,
      workspaceKey,
      selections.map((quote) =>
        isConversationSelectionReference(quote)
          ? quote
          : {
              ...quote,
              id: createUuid(),
              sourceSessionId: targetSessionId,
              sourceRowId: target.kind === "userQuery" ? target.rowId : 0,
              contentType: "user" as const,
            },
      ),
    );
    useComposerEditStore.getState().begin(composerEditSessionKey(workspaceKey, targetSessionId), {
      target,
      scopeId,
      inputKind: content.inputKind,
      loadedText: visibleText,
      lockConfirmed: false,
      ...extra,
    });
  };
}

// Cause of the bug: the projection effect shares a lexical scope with the long-lived reused edit callbacks, so an old callback would retain the whole history along with it.
// The separate scope handles only this round's projection validation and lock sync; event handling still reads the current projection through snapshotRef.
function useComposerEditProjection({
  snapshot,
  sessionId,
  workspaceKey,
  sessionKey,
  editSession,
  editorId,
  editorIdentityConfirmed,
  releaseLock,
}: {
  snapshot: ConversationSnapshot | null;
  sessionId: string | null;
  workspaceKey: string;
  sessionKey: string | null;
  editSession: ComposerEditSession | undefined;
  editorId: string;
  editorIdentityConfirmed: boolean;
  releaseLock: (sessionId: string, queueItemId: string) => Promise<boolean>;
}): ComposerEditInvalidReason | null {
  // Invalidation depends only on the projection: the last message is no longer editable, the queue item no longer exists, or the lock no longer belongs to this editor.
  const invalidReason = useMemo<ComposerEditInvalidReason | null>(() => {
    if (!editSession || !snapshot || snapshot.sessionId !== sessionId) return null;
    const target = editSession.target;
    if (target.kind === "userQuery") {
      const row = snapshot.rows.window.find((candidate) => candidate.rowId === target.rowId);
      return row && row.kind === "userInput" && row.actions?.canEdit ? null : "notLatest";
    }
    const item = snapshot.queue.items.find(
      (candidate) => candidate.queueItemId === target.queueItemId,
    );
    if (!item) return "queueItemRemoved";
    if (editSession.lockConfirmed && item.editLock?.editorId !== editorId) return "editLockLost";
    return null;
  }, [editSession, editorId, sessionId, snapshot]);

  useEffect(() => {
    if (!editSession || editSession.lockConfirmed || !sessionKey || !snapshot) return;
    const target = editSession.target;
    if (target.kind !== "queueItem") return;
    const item = snapshot.queue.items.find(
      (candidate) => candidate.queueItemId === target.queueItemId,
    );
    if (item?.editLock?.editorId === editorId) {
      useComposerEditStore.getState().update(sessionKey, { lockConfirmed: true });
    }
  }, [editSession, editorId, sessionKey, snapshot]);

  // After a refresh or restart: a lock in the projection belonging to this editor with no corresponding edit mode means the originating side lost the edit, so release it immediately.
  // Root cause of the bug: the item was once permanently marked handled the moment the release was sent; after a failed release (disconnect, non-accepted ACK) it was never retried,
  // and the head of the queue stayed frozen. The mark now means only "in progress or release confirmed", and is cleared on failure, retried at the next projection update;
  // before the release completes that row shows a "Release" entry (ConversationQueuePanel), and the user can also handle it manually.
  const releasedOrphanLocksRef = useRef(new Set<string>());
  useEffect(() => {
    if (!editorIdentityConfirmed) return;
    if (!sessionId || !snapshot || snapshot.sessionId !== sessionId) return;
    for (const item of snapshot.queue.items) {
      if (item.editLock?.editorId !== editorId) continue;
      if (lockRequestsInFlight.has(item.queueItemId)) continue;
      const active = getComposerEditSession(composerEditSessionKey(workspaceKey, sessionId));
      if (active?.target.kind === "queueItem" && active.target.queueItemId === item.queueItemId) {
        continue;
      }
      if (releasedOrphanLocksRef.current.has(item.queueItemId)) continue;
      releasedOrphanLocksRef.current.add(item.queueItemId);
      logger.info("[v4-composer-edit] Releasing the queue edit lock left by this editor", {
        queueItemId: item.queueItemId,
        sessionId,
      });
      const queueItemId = item.queueItemId;
      void releaseLock(sessionId, queueItemId).then((released) => {
        if (!released) releasedOrphanLocksRef.current.delete(queueItemId);
      });
    }
  }, [editorId, editorIdentityConfirmed, releaseLock, sessionId, snapshot, workspaceKey]);

  return invalidReason;
}

export function useComposerEditMode(params: {
  sessionId: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceKey: string;
  remoteSessionId?: string;
  snapshot: ConversationSnapshot | null;
  snapshotRef: RefObject<ConversationSnapshot | null>;
  composerDraftStateRef: RefObject<{ hasContent: boolean; busy: boolean }>;
  composerTextRef: RefObject<string>;
  readCurrentDraftConfig: () => DraftConfig;
  /** Read back sent attachments, for the edit-mode media card's thumbnails and preview; defaults to absent when the runtime is not ready. */
  readAttachment?: (
    params: ConversationAttachmentReadParams,
  ) => ReturnType<ConversationTransport["attachmentRead"]>;
  dispatchCommand: DispatchCommand;
  intl: { formatMessage: (descriptor: { id: string }) => string };
}): ComposerEditMode {
  const {
    sessionId,
    workspacePath,
    workspaceIdentity,
    workspaceKey,
    remoteSessionId,
    snapshot,
    snapshotRef,
    composerDraftStateRef,
    composerTextRef,
    readCurrentDraftConfig,
    readAttachment,
    dispatchCommand,
    intl,
  } = params;
  const { editorId, confirmed: editorIdentityConfirmed } = useEditorIdentity();
  const sessionKey = sessionId ? composerEditSessionKey(workspaceKey, sessionId) : null;
  const editSession = useComposerEditStore((state) =>
    sessionKey ? state.sessions[sessionKey] : undefined,
  );
  const [pendingLockQueueItemId, setPendingLockQueueItemId] = useState<string | null>(null);
  const bindingRef = useRef({ sessionId, workspaceKey });
  bindingRef.current = { sessionId, workspaceKey };

  /** Release the edit lock; returns whether the release is confirmed (accepted/noop), so leftover-lock self-healing can tell whether a retry is needed. */
  const releaseLock = useCallback(
    (targetSessionId: string, queueItemId: string): Promise<boolean> =>
      dispatchCommand("releaseQueueItemEdit", { queueItemId }, targetSessionId)
        .then((ack) => {
          if (ack.status === "accepted" || ack.status === "noop") return true;
          logger.warn(`[v4-composer-edit] Failed to release the edit lock: ${ack.status} ${ack.reasonCode ?? ""}`);
          return false;
        })
        .catch((error: unknown) => {
          logger.warn("[v4-composer-edit] Failed to release the edit lock", error);
          return false;
        }),
    [dispatchCommand],
  );

  const enterEditScope = useMemo(
    () =>
      createEnterEditScope({
        readAttachment,
        remoteSessionId,
        workspaceIdentity,
        workspaceKey,
        workspacePath,
      }),
    [readAttachment, remoteSessionId, workspaceIdentity, workspaceKey, workspacePath],
  );

  /**
   * Switching target while already in edit mode: if the edit content is unchanged switch directly (a queued message releases the old lock first), if changed confirm first.
   * What is stashed is always the original draft from before entering edit mode: the original scope was never rewritten by edit mode.
   */
  const runWithSwitchGuard = useCallback(
    (action: () => void) => {
      const current = sessionKey ? getComposerEditSession(sessionKey) : undefined;
      if (!current) {
        action();
        return;
      }
      const dirty = (composerTextRef.current ?? "").trim() !== current.loadedText.trim();
      if (!dirty) {
        action();
        return;
      }
      void useConfirmDialogStore
        .getState()
        .requestConfirmation({
          testId: TID_V4_COMPOSER_EDIT_SWITCH_DIALOG,
          intent: "composer-edit-switch",
          title: intl.formatMessage({ id: "chat.composerEdit.switchTitle" }),
          description: intl.formatMessage({ id: "chat.composerEdit.switchDescription" }),
          confirmLabel: intl.formatMessage({ id: "chat.composerEdit.switchConfirm" }),
          confirmVariant: "destructive",
        })
        .then((confirmed) => {
          if (confirmed) action();
        });
    },
    [composerTextRef, intl, sessionKey],
  );

  const releaseCurrentQueueLock = useCallback(() => {
    if (!sessionKey || !sessionId) return;
    const current = getComposerEditSession(sessionKey);
    if (current?.target.kind === "queueItem")
      void releaseLock(sessionId, current.target.queueItemId);
  }, [releaseLock, sessionId, sessionKey]);

  const busyGuard = useCallback((): boolean => {
    if (!composerDraftStateRef.current?.busy) return false;
    toast(intl.formatMessage({ id: "chat.composerEdit.busy" }));
    return true;
  }, [composerDraftStateRef, intl]);

  const beginUserQueryEdit = useCallback(
    async (target: ConversationRowTarget) => {
      if (!sessionId || busyGuard()) return;
      const current = snapshotRef.current;
      const row = current?.rows.window.find((candidate) => candidate.rowId === target.rowId);
      if (!row || row.kind !== "userInput" || !row.actions?.canEdit || !row.entityId) return;
      const entityId = row.entityId;
      const { body } = splitUserInputEpilogue(row.text, row.epilogueStart);
      runWithSwitchGuard(() => {
        releaseCurrentQueueLock();
        enterEditScope(
          sessionId,
          { kind: "userQuery", rowId: row.rowId, entityId },
          {
            inputKind: "sendText",
            text: body,
            attachments: row.attachments ?? [],
            conversationQuotes: row.conversationQuotes,
            // Load the configuration of that message at submit time; it can be changed again in edit mode, and is carried with editUserQuery on submit.
            config: submittedEditConfig(row, readCurrentDraftConfig()),
          },
        );
      });
    },
    [
      busyGuard,
      enterEditScope,
      readCurrentDraftConfig,
      releaseCurrentQueueLock,
      runWithSwitchGuard,
      sessionId,
      snapshotRef,
    ],
  );

  const beginQueueItemEdit = useCallback(
    async (queueItemId: string) => {
      if (!sessionId || pendingLockQueueItemId || busyGuard()) return;
      const current = snapshotRef.current;
      const item = current?.queue.items.find((candidate) => candidate.queueItemId === queueItemId);
      if (!item || item.kind === "compact") return;
      const proceed = async () => {
        setPendingLockQueueItemId(queueItemId);
        lockRequestsInFlight.add(queueItemId);
        try {
          // Do not take the lock before identity is confirmed: a duplicated Web tab changes to a new id at confirmation.
          const confirmedEditorId = await ensureEditorIdentity();
          const ack = await dispatchCommand(
            "lockQueueItemEdit",
            { queueItemId, editorId: confirmedEditorId },
            sessionId,
          );
          if (ack.status !== "accepted" && ack.status !== "duplicate") {
            const reason =
              ack.reasonCode === "guard.queueItemReserved"
                ? "reserved"
                : ack.reasonCode === "guard.queueItemEditLocked"
                  ? "locked"
                  : "generic";
            toast(intl.formatMessage({ id: `chat.composerEdit.lockFailed.${reason}` }));
            return;
          }
          const binding = bindingRef.current;
          if (binding.sessionId !== sessionId || binding.workspaceKey !== workspaceKey) {
            // Before the ACK returned the pane had already switched task: the old session's content must not be written into the new composer, and the lock must be returned immediately.
            void releaseLock(sessionId, queueItemId);
            return;
          }
          const latest = snapshotRef.current?.queue.items.find(
            (candidate) => candidate.queueItemId === queueItemId,
          );
          const source = latest ?? item;
          enterEditScope(
            sessionId,
            { kind: "queueItem", queueItemId },
            {
              inputKind: source.kind === "sendGoalCommand" ? "sendGoalCommand" : "sendText",
              text: v4QueuedCommandText(
                source.kind === "sendGoalCommand" ? "sendGoalCommand" : "sendText",
                source.text,
              ),
              attachments: source.attachments,
              conversationQuotes: source.conversationQuotes,
              config: submittedEditConfig(source, readCurrentDraftConfig()),
            },
            {
              lockConfirmed: latest?.editLock?.editorId === editorId,
            },
          );
        } catch (error) {
          logger.warn("[v4-composer-edit] Failed to freeze the queue item", error);
          toast(intl.formatMessage({ id: "chat.composerEdit.lockFailed.generic" }));
        } finally {
          lockRequestsInFlight.delete(queueItemId);
          setPendingLockQueueItemId(null);
        }
      };
      runWithSwitchGuard(() => {
        releaseCurrentQueueLock();
        void proceed();
      });
    },
    [
      busyGuard,
      dispatchCommand,
      editorId,
      enterEditScope,
      intl,
      pendingLockQueueItemId,
      readCurrentDraftConfig,
      releaseCurrentQueueLock,
      releaseLock,
      runWithSwitchGuard,
      sessionId,
      snapshotRef,
      workspaceKey,
    ],
  );

  const endEdit = useCallback(
    (releaseQueueLock: boolean) => {
      if (!sessionKey) return;
      const current = getComposerEditSession(sessionKey);
      if (!current) return;
      if (releaseQueueLock && sessionId && current.target.kind === "queueItem") {
        void releaseLock(sessionId, current.target.queueItemId);
      }
      useComposerEditStore.getState().end(sessionKey);
    },
    [releaseLock, sessionId, sessionKey],
  );
  // Cancel does not submit: when the composer leaves the edit scope, attachments in it are cleaned up by the unsent rule, and the original draft's attachments are unaffected.
  const cancelEdit = useCallback(() => endEdit(true), [endEdit]);
  const finishEdit = useCallback(() => endEdit(false), [endEdit]);

  const invalidReason = useComposerEditProjection({
    snapshot,
    sessionId,
    workspaceKey,
    sessionKey,
    editSession,
    editorId,
    editorIdentityConfirmed,
    releaseLock,
  });

  const releaseQueueItemEditLock = useCallback(
    (queueItemId: string) => {
      if (!sessionId) return;
      void releaseLock(sessionId, queueItemId);
    },
    [releaseLock, sessionId],
  );
  const requestEditFocus = useCallback(() => {
    if (sessionKey) useComposerEditStore.getState().requestFocus(sessionKey);
  }, [sessionKey]);

  return {
    editSession,
    invalidReason,
    editorId,
    pendingLockQueueItemId,
    beginUserQueryEdit,
    beginQueueItemEdit,
    cancelEdit,
    finishEdit,
    releaseQueueItemEditLock,
    requestEditFocus,
  };
}
