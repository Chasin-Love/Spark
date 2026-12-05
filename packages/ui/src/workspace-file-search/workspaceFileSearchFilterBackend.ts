import type { WorkspaceFileEntry } from "@spark/shared";
import { logger } from "@/logger.js";
import { unpackWorkspaceFileEntries } from "@spark/shared/workspaceFileEntriesCodec";
import {
  filterWorkspaceFileSearchCandidates,
  mapWorkspaceFileEntriesToSearchCandidates,
  type FilterWorkspaceFileSearchCandidatesOptions,
} from "./workspaceFileSearch.js";

/**
 * Abstraction of the workspace file search filter backend: where candidate scoring + top-K sorting executes.
 *
 * Background: after directories such as node_modules were opened up the candidate cardinality
 * can reach hundreds of thousands, and main-thread synchronous scoring at 50-300ms per key would block input - scoring has moved into a Web Worker.
 * Data movement likewise cannot go through structured clone: a postMessage clone of 370 thousand entries was measured at ~471ms
 * of synchronous main-thread blocking (one of the main causes of the whole window freezing for several seconds when opening the @ panel), so the worker transfer uses
 * a columnar packed string (measured ~31ms), and the worker decodes and builds the candidates.
 *
 * The synchronous implementation is kept for two purposes: (1) the degraded path when the Worker is unavailable/fails to run, with behavior consistent with the historical version;
 * (2) injection in the unit test environment (no Web Worker under Node).
 */
export interface WorkspaceFileSearchFilterBackend {
  /** Full candidate update (columnar packed string + rootPath to piece name/path back together); after the call any existing filter result is voided. */
  setPacked(packed: string, rootPath: string): void;
  /**
   * Filter by query and return an ordered entry list (already mapped back to the original objects, <= limit entries).
   * The Promise never rejects: a stale result (after setEntries or a newer filter) resolves to null,
   * and the caller drops it accordingly.
   */
  filter(
    query: string,
    options: FilterWorkspaceFileSearchCandidatesOptions,
  ): Promise<WorkspaceFileEntry[] | null>;
  dispose(): void;
}

export function createSyncWorkspaceFileSearchFilterBackend(): WorkspaceFileSearchFilterBackend {
  let candidates: ReturnType<typeof mapWorkspaceFileEntriesToSearchCandidates> = [];
  let byId: Map<string, WorkspaceFileEntry> = new Map();
  return {
    setPacked(packed, rootPath) {
      const entries = unpackWorkspaceFileEntries(packed, rootPath);
      candidates = mapWorkspaceFileEntriesToSearchCandidates(entries);
      byId = new Map(entries.map((entry) => [entry.relativePath, entry]));
    },
    filter(query, options) {
      return Promise.resolve(
        filterWorkspaceFileSearchCandidates(candidates, query, options)
          .map((candidate) => byId.get(candidate.id) ?? null)
          .filter((entry): entry is WorkspaceFileEntry => entry !== null),
      );
    },
    dispose() {
      candidates = [];
      byId = new Map();
    },
  };
}

export function createWorkerWorkspaceFileSearchFilterBackend(): WorkspaceFileSearchFilterBackend {
  // The Node test environment (the vitest node project) has no module worker runtime and goes straight to the synchronous path;
  // environments such as jsdom that have document but no Worker implementation are covered by the try/catch below, degrading.
  if (typeof document === "undefined") {
    return createSyncWorkspaceFileSearchFilterBackend();
  }
  let worker: Worker;
  try {
    worker = new Worker(new URL("./workspaceFileSearchFilter.worker.ts", import.meta.url), {
      type: "module",
      name: "zcode-workspace-file-search",
    });
  } catch (error) {
    // Degraded path: when a very old event loop/test environment does not support module workers, fall back to synchronous scoring.
    logger.warn("[workspace-file-search] Failed to create the Worker, falling back to synchronous filtering on the main thread", {
      error: error instanceof Error ? error.message : String(error),
    });
    return createSyncWorkspaceFileSearchFilterBackend();
  }

  let seq = 0;
  const pending = new Map<
    number,
    { resolve: (entries: WorkspaceFileEntry[] | null) => void }
  >();

  worker.onmessage = (
    event: MessageEvent<{ type: string; seq?: number; entries?: WorkspaceFileEntry[] }>,
  ) => {
    const data = event.data;
    if (data.type !== "result" || typeof data.seq !== "number") {
      return;
    }
    const waiter = pending.get(data.seq);
    if (!waiter) {
      return;
    }
    pending.delete(data.seq);
    waiter.resolve(Array.isArray(data.entries) ? data.entries : null);
  };

  worker.onerror = (event) => {
    // Run-time failure: expire all in-flight requests (null), and later filters will still retry;
    // persistent failure is perceived by the caller through empty results, and does not affect input.
    logger.warn("[workspace-file-search] The Worker failed, dropping this round's filter result", {
      message: event.message,
    });
    for (const [, waiter] of pending) {
      waiter.resolve(null);
    }
    pending.clear();
  };

  return {
    setPacked(packed, rootPath) {
      seq += 1;
      for (const [, waiter] of pending) {
        waiter.resolve(null);
      }
      pending.clear();
      // packed is produced directly by the Host-side listWorkspaceFiles (the RPC returns a string, memcpy-level transfer),
      // the renderer never builds entry objects - 370 thousand entries measured to save 11-14s of structured clone.
      worker.postMessage({ type: "entries", packed, rootPath });
    },
    filter(query, options) {
      seq += 1;
      const currentSeq = seq;
      return new Promise<WorkspaceFileEntry[] | null>((resolve) => {
        pending.set(currentSeq, { resolve });
        worker.postMessage({
          type: "filter",
          seq: currentSeq,
          query,
          options,
        });
      });
    },
    dispose() {
      seq += 1;
      for (const [, waiter] of pending) {
        waiter.resolve(null);
      }
      pending.clear();
      worker.terminate();
    },
  };
}
