import { useCallback, useEffect, useRef, useState } from "react";
import {
  clearConversationSelectionReferenceLimitReason,
  getConversationSelectionReferenceScope,
  getConversationSelectionReferenceLimitReason,
  getConversationSelectionAddEventName,
  isConversationSelectionAddEvent,
  subscribeConversationSelectionReferenceScopes,
  retainSelectionCommentsWithLiveSource,
  setConversationSelectionReferenceScope,
  type ConversationSelectionLimitReason,
  type ConversationSelectionReference,
} from "@/lib/conversationSelectionReference.js";

export function useConversationSelectionReferences(options: {
  sessionId: string | null;
  workspaceKey: string;
  draftScopeKey?: string;
  /** The authoritative rows of the current session; when provided, annotations with comments from a source row deleted by rewind are removed in sync. */
  liveSourceRows?: Parameters<typeof retainSelectionCommentsWithLiveSource>[2] | null;
}) {
  const [references, setReferencesState] = useState<readonly ConversationSelectionReference[]>(() =>
    getConversationSelectionReferenceScope(
      options.sessionId,
      options.workspaceKey,
      options.draftScopeKey,
    ),
  );
  const [limitReason, setLimitReason] = useState<ConversationSelectionLimitReason | null>(() =>
    getConversationSelectionReferenceLimitReason(
      options.sessionId,
      options.workspaceKey,
      options.draftScopeKey,
    ),
  );

  useEffect(() => {
    setReferencesState(
      getConversationSelectionReferenceScope(
        options.sessionId,
        options.workspaceKey,
        options.draftScopeKey,
      ),
    );
    setLimitReason(
      getConversationSelectionReferenceLimitReason(
        options.sessionId,
        options.workspaceKey,
        options.draftScopeKey,
      ),
    );
  }, [options.sessionId, options.workspaceKey, options.draftScopeKey]);

  const setReferences = useCallback(
    (
      update:
        | readonly ConversationSelectionReference[]
        | ((
            current: readonly ConversationSelectionReference[],
          ) => readonly ConversationSelectionReference[]),
    ) => {
      setReferencesState((current) => {
        const next = typeof update === "function" ? update(current) : update;
        setConversationSelectionReferenceScope(
          options.sessionId,
          options.workspaceKey,
          next,
          options.draftScopeKey,
        );
        return next;
      });
    },
    [options.sessionId, options.workspaceKey, options.draftScopeKey],
  );

  useEffect(() => {
    const handleAdd = (event: Event) => {
      if (!isConversationSelectionAddEvent(event)) return;
      if (
        event.detail.targetSessionId !== options.sessionId ||
        event.detail.workspaceKey !== options.workspaceKey ||
        (options.sessionId === null && event.detail.draftScopeKey !== options.draftScopeKey)
      ) {
        return;
      }
      setReferencesState(
        getConversationSelectionReferenceScope(
          options.sessionId,
          options.workspaceKey,
          options.draftScopeKey,
        ),
      );
      setLimitReason(
        getConversationSelectionReferenceLimitReason(
          options.sessionId,
          options.workspaceKey,
          options.draftScopeKey,
        ),
      );
    };
    window.addEventListener(getConversationSelectionAddEventName(), handleAdd);
    return () => window.removeEventListener(getConversationSelectionAddEventName(), handleAdd);
  }, [options.sessionId, options.workspaceKey, options.draftScopeKey]);

  const liveSourceRowsRef = useRef(options.liveSourceRows);
  liveSourceRowsRef.current = options.liveSourceRows;

  // The body annotation markers can also edit/delete annotations (writing the scope store directly), without going through setReferences,
  // so the store changes must be subscribed to keep the chip and the body markers on the same data.
  useEffect(
    () =>
      subscribeConversationSelectionReferenceScopes(() => {
        const latest = getConversationSelectionReferenceScope(
          options.sessionId,
          options.workspaceKey,
          options.draftScopeKey,
        );
        // Undoing a deletion puts the annotation back as is; if rewind has meanwhile deleted the source row, an annotation with a comment must not come back to life.
        // The pruning effect below does not rerun when rows are unchanged, so on a store change also prune once by the latest rows.
        const rows = liveSourceRowsRef.current;
        if (options.sessionId && rows) {
          const pruned = retainSelectionCommentsWithLiveSource(latest, options.sessionId, rows);
          if (pruned !== latest) {
            setConversationSelectionReferenceScope(
              options.sessionId,
              options.workspaceKey,
              pruned,
              options.draftScopeKey,
            );
            return;
          }
        }
        setReferencesState((current) =>
          current === latest || (current.length === 0 && latest.length === 0) ? current : latest,
        );
      }),
    [options.sessionId, options.workspaceKey, options.draftScopeKey],
  );

  const { sessionId, workspaceKey, draftScopeKey, liveSourceRows } = options;
  useEffect(() => {
    if (!sessionId || !liveSourceRows) return;
    const current = getConversationSelectionReferenceScope(sessionId, workspaceKey, draftScopeKey);
    const next = retainSelectionCommentsWithLiveSource(current, sessionId, liveSourceRows);
    // rows changes reference on every streaming delta; write back only when an annotation was really deleted, to avoid clearing the over-limit hint.
    if (next !== current) setReferences(next);
  }, [sessionId, workspaceKey, draftScopeKey, liveSourceRows, setReferences]);

  const removeReference = useCallback(
    (id: string) => {
      setReferences((current) => current.filter((reference) => reference.id !== id));
      setLimitReason(null);
    },
    [setReferences],
  );
  const clearReferences = useCallback(() => {
    setReferences([]);
    setLimitReason(null);
  }, [setReferences]);
  const dismissLimitReason = useCallback(() => {
    clearConversationSelectionReferenceLimitReason(
      options.sessionId,
      options.workspaceKey,
      options.draftScopeKey,
    );
    setLimitReason(null);
  }, [options.sessionId, options.workspaceKey, options.draftScopeKey]);

  return {
    references,
    limitReason,
    dismissLimitReason,
    removeReference,
    clearReferences,
  };
}
