// Acknowledged workflow runs.
// A finished run row stays hanging until the user opens that session: no timer, no settledAt, only this bounded,
// persisted set of runIds: when a session is opened, all runs finished at that moment are put in as a batch. Desktop uses localStorage,
// and mobile remote control runs the same code in its own browser with its own storage.
import { useMemo, useSyncExternalStore } from "react";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const WORKFLOW_RUN_ACK_STORAGE_KEY = "spark-workflow-run-acknowledged";
/** Set cap; when full, the earliest acknowledged is evicted. 256 is far more than the number of finished runs hanging at once in any session list. */
export const WORKFLOW_RUN_ACK_LIMIT = 256;

export interface WorkflowRunAckStore {
  isAcknowledged(runId: string): boolean;
  acknowledge(runIds: readonly string[]): void;
  subscribe(listener: () => void): () => void;
  /** Version-number snapshot: +1 on every set change, for useSyncExternalStore to compare equality. */
  getVersion(): number;
}

function readStored(storage: StorageLike | null): string[] {
  if (storage === null) return [];
  try {
    const raw = storage.getItem(WORKFLOW_RUN_ACK_STORAGE_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    return [];
  }
}

export function createWorkflowRunAckStore(storage: StorageLike | null): WorkflowRunAckStore {
  // Insertion order = acknowledgement order; the iteration order of Set guarantees the earliest is evicted.
  const acknowledged = new Set<string>(readStored(storage).slice(-WORKFLOW_RUN_ACK_LIMIT));
  const listeners = new Set<() => void>();
  let version = 0;
  const persist = () => {
    if (storage === null) return;
    try {
      storage.setItem(WORKFLOW_RUN_ACK_STORAGE_KEY, JSON.stringify([...acknowledged]));
    } catch {
      // Storage unavailable (private mode, quota): it still takes effect within this session, just not across restarts.
    }
  };
  return {
    isAcknowledged: (runId) => acknowledged.has(runId),
    acknowledge: (runIds) => {
      let changed = false;
      for (const runId of runIds) {
        if (acknowledged.has(runId)) continue;
        acknowledged.add(runId);
        changed = true;
      }
      if (!changed) return;
      while (acknowledged.size > WORKFLOW_RUN_ACK_LIMIT) {
        const oldest = acknowledged.values().next().value;
        if (oldest === undefined) break;
        acknowledged.delete(oldest);
      }
      version += 1;
      persist();
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getVersion: () => version,
  };
}

function getBrowserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

let defaultStore: WorkflowRunAckStore | null = null;

export function getWorkflowRunAckStore(): WorkflowRunAckStore {
  defaultStore ??= createWorkflowRunAckStore(getBrowserStorage());
  return defaultStore;
}

/** For tests: swap out the singleton (including resetting with `null`). */
export function setWorkflowRunAckStoreForTesting(store: WorkflowRunAckStore | null): void {
  defaultStore = store;
}

/** Subscribe to the version of the acknowledged set; the returned predicate changes reference with the version, and the caller recomputes row selection accordingly. */
export function useWorkflowRunAcknowledged(): (runId: string) => boolean {
  const store = getWorkflowRunAckStore();
  const version = useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  // The predicate changes reference with the version: the caller puts it in the useMemo dependencies, and row selection is recomputed whenever the set changes.
  return useMemo(() => (runId: string) => store.isAcknowledged(runId), [store, version]);
}
