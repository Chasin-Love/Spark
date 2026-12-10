import { useEffect, useRef, useState } from "react";
import type { WorkspaceFileEntry } from "@spark/shared";
import {
  createWorkerWorkspaceFileSearchFilterBackend,
  type WorkspaceFileSearchFilterBackend,
} from "./workspaceFileSearchFilterBackend.js";

interface UseWorkspaceFileSearchFilterOptions {
  requireQuery?: boolean;
  limit?: number;
}

interface WorkspaceFileSearchFilterState {
  /** The original entry list (in order) filtered by query and mapped back. */
  items: WorkspaceFileEntry[];
  /**
   * Whether the filtering of the current query is still in flight (Worker async). In scenarios such as miss judgment the caller
   * should treat the in-flight state as "result unknown", to avoid triggering a wrong action with a brief empty list.
   */
  filtering: boolean;
}

/**
 * The shared entry of workspace file search filtering: candidate scoring runs in a Web Worker (degrading to synchronous on the main thread),
 * returning the entry list mapped back. The @ file candidates and the file tree search share the same semantics.
 *
 * Timing contract:
 * - when entries change (index rebuild), items is cleared first and then filtered asynchronously, so old results do not leak into the new index;
 * - stale results triggered by a query change are dropped by the backend's seq mechanism (resolve null);
 * - the main thread does no full Map/candidate construction (a ~630ms synchronous block was measured with 370 thousand entries,
 *   all moved into the worker), and the component unmount disposes the worker.
 */
export function useWorkspaceFileSearchFilterEntries(
  packed: string,
  query: string,
  options: UseWorkspaceFileSearchFilterOptions,
  rootPath: string,
): WorkspaceFileSearchFilterState {
  const backendRef = useRef<WorkspaceFileSearchFilterBackend | null>(null);
  if (backendRef.current === null) {
    backendRef.current = createWorkerWorkspaceFileSearchFilterBackend();
  }
  const [items, setItems] = useState<WorkspaceFileEntry[]>([]);
  const [filtering, setFiltering] = useState(false);

  useEffect(() => {
    const backend = backendRef.current;
    if (!backend) {
      return;
    }
    // Index rebuild: clear old results (filtering for the new index has not yet happened), then push the full candidates (packed passed straight through).
    setItems([]);
    backend.setPacked(packed, rootPath);
  }, [backendRef, packed, rootPath]);

  useEffect(() => {
    const backend = backendRef.current;
    if (!backend) {
      return;
    }
    let cancelled = false;
    setFiltering(true);
    void backend.filter(query, options).then((result) => {
      if (cancelled) {
        return;
      }
      setFiltering(false);
      if (result === null) {
        // A stale result (after an index rebuild or a newer filter): keep the current items untouched.
        return;
      }
      setItems(result);
    });
    return () => {
      cancelled = true;
    };
    // entries must be in the dependencies: after the index is rebuilt (setEntries) the filter must be issued again, otherwise the result
    // stays at the empty list of the old index (this trigger chain was once deleted by mistake when entryMap was removed).
    // options is a new object literal on every render; spreading it into field-level dependencies avoids refiltering on every frame.
  }, [backendRef, options.limit, options.requireQuery, packed, query, rootPath]);

  useEffect(() => {
    return () => {
      backendRef.current?.dispose();
      backendRef.current = null;
    };
  }, [backendRef]);

  return { items, filtering };
}
