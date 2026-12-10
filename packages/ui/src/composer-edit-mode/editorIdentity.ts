// Editor identity (docs/ui/composer-edit-mode.md "Lock ownership"): editorId lives in sessionStorage and persists across refresh;
// a browser "duplicate tab" copies sessionStorage along, so two live pages may share the same id, and the duplicated page would release the lock the
// original page is editing as its own leftover lock. Each page holds a same-named Web Lock for its lifetime: failing to acquire it means
// another live page is using it, so take a new id and request again. The lock is released automatically when the page unloads, and no timeout is needed.
import { useSyncExternalStore } from "react";
import { logger } from "@/logger.js";
import { getV4EditorId, regenerateV4EditorId } from "@/v4/commandFactory.js";

interface EditorIdentity {
  editorId: string;
  /** Confirmed that no other live page uses this id; before confirmation no lock commands are sent and no leftover locks are auto-released. */
  confirmed: boolean;
}

const listeners = new Set<() => void>();
let identity: EditorIdentity | null = null;
let ready: Promise<string> | null = null;

function publish(next: EditorIdentity) {
  identity = next;
  for (const listener of listeners) listener();
}

/** Holds a Web Lock named after editorId until the page unloads; returns false if already taken. */
function holdEditorLock(locks: LockManager, editorId: string): Promise<boolean> {
  return new Promise((acquired) => {
    void locks
      .request(`forge-v4-editor:${editorId}`, { ifAvailable: true }, (lock) => {
        acquired(lock !== null);
        // Return a Promise that never ends: the lock is held until the page unloads.
        return lock ? new Promise<never>(() => {}) : undefined;
      })
      .catch((error: unknown) => {
        logger.warn("[v4-composer-edit] The editor identity lock request failed, keeping the current editorId", error);
        acquired(true);
      });
  });
}

async function confirmEditorIdentity(): Promise<string> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  let editorId = getV4EditorId();
  if (locks) {
    while (!(await holdEditorLock(locks, editorId))) {
      const previous = editorId;
      editorId = regenerateV4EditorId();
      logger.info("[v4-composer-edit] The editorId is used by another online page, switching to a new id", {
        previous,
        editorId,
      });
    }
  }
  publish({ editorId, confirmed: true });
  return editorId;
}

/** This page's editorId after confirmation; multiple calls share the same confirmation. */
export function ensureEditorIdentity(): Promise<string> {
  ready ??= confirmEditorIdentity();
  return ready;
}

function getIdentity(): EditorIdentity {
  identity ??= { editorId: getV4EditorId(), confirmed: false };
  return identity;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  void ensureEditorIdentity();
  return () => listeners.delete(listener);
}

export function useEditorIdentity(): EditorIdentity {
  return useSyncExternalStore(subscribe, getIdentity, getIdentity);
}
