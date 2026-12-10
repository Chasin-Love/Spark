import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  WEB_ELEMENT_CONTEXT_ADD_TO_CHAT_EVENT,
  WEB_ELEMENT_CONTEXT_REMOVE_FROM_CHAT_EVENT,
  WEB_ELEMENT_CONTEXT_UPDATE_ONLY,
  dispatchWebElementContextsRemoved,
  createWebElementContextId,
  getWebElementContextWorkspaceKey,
  isWebElementContextAddToChatEvent,
  isWebElementContextPayload,
  isWebElementContextRemoveFromChatEvent,
  type WebElementContextComposerAttachment,
} from "@/lib/webElementContext.js";
import { isComposerEditScopeId } from "@/composer-edit-mode/contract.js";

interface WebElementContextRemovePayload {
  id: string;
  workspacePath: string;
  workspaceIdentity?: string;
}

export interface UseWebElementContextsOptions {
  workspacePath: string;
  workspaceIdentity?: string;
  listenAddToChatEvents?: boolean;
  scopeId?: string | null;
}

export interface UseWebElementContextsResult {
  contexts: readonly WebElementContextComposerAttachment[];
  hasContexts: boolean;
  removeContext: (id: string) => void;
  clearContexts: () => void;
  /** The user deleted it in the input box (the browser is notified to deselect) */
  removeContextByUser: (id: string) => void;
  clearContextsByUser: () => void;
  /** Cleared after being sent with the message (the browser is notified to forget these references) */
  removeSentContexts: (ids: string[]) => void;
}

function isRemovePayload(payload: unknown): payload is WebElementContextRemovePayload {
  const candidate = payload as WebElementContextRemovePayload;
  return (
    typeof payload === "object" &&
    payload !== null &&
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.workspacePath === "string" &&
    candidate.workspacePath.length > 0 &&
    (candidate.workspaceIdentity === undefined || typeof candidate.workspaceIdentity === "string")
  );
}

function toComposerAttachment(
  payload: Parameters<typeof isWebElementContextPayload>[0],
): Omit<WebElementContextComposerAttachment, "ordinal"> | null {
  if (!isWebElementContextPayload(payload)) {
    return null;
  }
  return {
    ...payload,
    id: payload.id ?? createWebElementContextId(),
  };
}

// Cache unsent web element context by composer draft scope; restored as is after switching task or entering/leaving the edit state and switching back.
const scopedWebElementContexts = new Map<string, readonly WebElementContextComposerAttachment[]>();

function webElementScopeKey(workspaceKey: string, scopeId: string | null) {
  return `${workspaceKey}\0${scopeId ?? ""}`;
}

/** Before entering the edit state, preset the web element context of the message to be edited into the edit scope. */
export function seedWebElementContextsForScope(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  scopeId: string,
  contexts: readonly WebElementContextComposerAttachment[],
) {
  const key = webElementScopeKey(
    getWebElementContextWorkspaceKey(workspacePath, workspaceIdentity),
    scopeId,
  );
  if (contexts.length > 0) scopedWebElementContexts.set(key, [...contexts]);
  else scopedWebElementContexts.delete(key);
}

/**
 * Reason for the fix: the prompt used to number `## Element N` by position at send time, while screenshots were named element-N.png by position at add time,
 * and after deleting an earlier chip the two went out of step, so the model would match a screenshot to another element. Changed to assign a stable number at add time, shared by both sides.
 */
function withOrdinal(
  items: readonly WebElementContextComposerAttachment[],
  attachment: Omit<WebElementContextComposerAttachment, "ordinal">,
): readonly WebElementContextComposerAttachment[] {
  const existing = items.find((item) => item.id === attachment.id);
  if (existing) {
    return items.map((item) =>
      item.id === attachment.id ? { ...attachment, ordinal: existing.ordinal } : item,
    );
  }
  const ordinal = items.reduce((max, item) => Math.max(max, item.ordinal), 0) + 1;
  return [...items, { ...attachment, ordinal }];
}

export function useWebElementContexts({
  workspacePath,
  workspaceIdentity,
  listenAddToChatEvents = true,
  scopeId = null,
}: UseWebElementContextsOptions): UseWebElementContextsResult {
  const [contexts, setContexts] = useState<readonly WebElementContextComposerAttachment[]>([]);
  const workspaceKey = getWebElementContextWorkspaceKey(workspacePath, workspaceIdentity);
  const scopeKey = webElementScopeKey(workspaceKey, scopeId);
  const contextsRef = useRef(contexts);
  contextsRef.current = contexts;
  const scopeKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const previousKey = scopeKeyRef.current;
    if (previousKey === scopeKey) return;
    if (previousKey !== null) {
      // The edit scope of the composer edit state is disposable and not cached.
      if (contextsRef.current.length > 0 && !isComposerEditScopeId(previousKey))
        scopedWebElementContexts.set(previousKey, contextsRef.current);
      else scopedWebElementContexts.delete(previousKey);
    }
    scopeKeyRef.current = scopeKey;
    const restored = scopedWebElementContexts.get(scopeKey) ?? [];
    scopedWebElementContexts.delete(scopeKey);
    setContexts(restored);
  }, [scopeKey]);
  useEffect(
    () => () => {
      // When the composer unmounts (closing a split screen and so on), keep the current scope's unsent context.
      const key = scopeKeyRef.current;
      if (key !== null && contextsRef.current.length > 0 && !isComposerEditScopeId(key))
        scopedWebElementContexts.set(key, contextsRef.current);
    },
    [],
  );

  const removeContext = useCallback((id: string) => {
    setContexts((items) => items.filter((item) => item.id !== id));
  }, []);

  const clearContexts = useCallback(() => {
    setContexts([]);
  }, []);

  useEffect(() => {
    if (!listenAddToChatEvents || typeof window === "undefined") {
      return;
    }

    const handleAdd = (event: Event) => {
      if (!isWebElementContextAddToChatEvent(event)) {
        return;
      }
      const updateOnly =
        (event.detail as unknown as Record<string, unknown>)[WEB_ELEMENT_CONTEXT_UPDATE_ONLY] ===
        true;
      const { [WEB_ELEMENT_CONTEXT_UPDATE_ONLY]: _marker, ...detail } =
        event.detail as unknown as Record<string, unknown>;
      const attachment = toComposerAttachment(detail as unknown as typeof event.detail);
      if (!attachment) {
        return;
      }
      // An update such as adding a screenshot applies only to the reference with the same id already in this input box (!3450 SG-04):
      // if the session was switched before the screenshot came back, the new session's input box does not have this one, and it must not be accepted as a new reference
      if (updateOnly && !contextsRef.current.some((item) => item.id === attachment.id)) {
        return;
      }
      const eventWorkspaceKey = getWebElementContextWorkspaceKey(
        attachment.workspacePath,
        attachment.workspaceIdentity,
      );
      if (eventWorkspaceKey !== workspaceKey) {
        return;
      }
      event.preventDefault();
      setContexts((items) => withOrdinal(items, attachment));
    };

    const handleRemove = (event: Event) => {
      if (!isWebElementContextRemoveFromChatEvent(event)) {
        return;
      }
      if (!isRemovePayload(event.detail)) {
        return;
      }
      const eventWorkspaceKey = getWebElementContextWorkspaceKey(
        event.detail.workspacePath,
        event.detail.workspaceIdentity,
      );
      if (eventWorkspaceKey !== workspaceKey) {
        return;
      }
      event.preventDefault();
      removeContext(event.detail.id);
    };

    window.addEventListener(WEB_ELEMENT_CONTEXT_ADD_TO_CHAT_EVENT, handleAdd);
    window.addEventListener(WEB_ELEMENT_CONTEXT_REMOVE_FROM_CHAT_EVENT, handleRemove);
    return () => {
      window.removeEventListener(WEB_ELEMENT_CONTEXT_ADD_TO_CHAT_EVENT, handleAdd);
      window.removeEventListener(WEB_ELEMENT_CONTEXT_REMOVE_FROM_CHAT_EVENT, handleRemove);
    };
  }, [listenAddToChatEvents, removeContext, workspaceKey]);

  // The user deleted the reference in the input box / it was sent with the message: tell the browser (the design tool deselects or forgets the reference accordingly).
  // A withdrawal requested by the browser (handleRemove) does not go through here, to avoid triggering back and forth.
  const broadcastRemoved = useCallback(
    (ids: string[], reason: "user" | "sent") =>
      dispatchWebElementContextsRemoved({
        ids,
        reason,
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      }),
    [workspaceIdentity, workspacePath],
  );
  const removeContextByUser = useCallback(
    (id: string) => {
      removeContext(id);
      broadcastRemoved([id], "user");
    },
    [broadcastRemoved, removeContext],
  );
  const clearContextsByUser = useCallback(() => {
    broadcastRemoved(
      contextsRef.current.map((item) => item.id),
      "user",
    );
    clearContexts();
  }, [broadcastRemoved, clearContexts]);
  const removeSentContexts = useCallback(
    (ids: string[]) => {
      for (const id of ids) removeContext(id);
      broadcastRemoved(ids, "sent");
    },
    [broadcastRemoved, removeContext],
  );

  return useMemo(
    () => ({
      contexts,
      hasContexts: contexts.length > 0,
      removeContext,
      clearContexts,
      removeContextByUser,
      clearContextsByUser,
      removeSentContexts,
    }),
    [
      clearContexts,
      clearContextsByUser,
      contexts,
      removeContext,
      removeContextByUser,
      removeSentContexts,
    ],
  );
}
