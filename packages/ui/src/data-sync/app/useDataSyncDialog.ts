import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IServiceAccessor } from "@spark/services";
import type {
  DataSyncImportItem,
  DataSyncImportResultItem,
  DataSyncListItem,
  DataSyncWorkspaceMapping,
  DeviceSyncResult,
  SourceServerWorkspaceHistoryEntry,
} from "@spark/shared";
import { logger } from "@/logger.js";
import type {
  DataSyncAfterPushContext,
  DataSyncCategoryAdapter,
} from "@/data-sync/app/categories.js";
import type { DataSyncCategoryId } from "@/data-sync/contract.js";
import type { DataSyncPushControl } from "@/data-sync/app/marketplacePluginSync.js";
import {
  aggregateDeviceSyncResult,
  chunkDataSyncRows,
  compareDataSyncItems,
  selectDataSyncHashRequests,
  type DataSyncRow,
} from "@/data-sync/domain/compare.js";

/** Write-permission preflight timeout, the same as the old sync dialog. */
export const DATA_SYNC_PREFLIGHT_TIMEOUT_MS = 15_000;

export type DataSyncPushState = "idle" | "pushing" | "done" | "failed";

export interface DataSyncItemError {
  status: "failed" | "conflict";
  message?: string;
}

export interface DataSyncCategoryView {
  id: DataSyncCategoryId;
  phase: "loading" | "ready" | "error";
  error?: string;
  rows: DataSyncRow[];
  localCount: number;
  remoteCount: number;
  /** The entry keys of both sides from the latest load (including each side's own items), for other categories' dependency hints; valid only when phase is ready. */
  sourceKeys: ReadonlySet<string>;
  targetKeys: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  push: DataSyncPushState;
  /** The reason a whole category failed (preflight, RPC, disconnect); `offline` means the device disconnected mid-push. */
  pushError?: string;
  itemErrors: Readonly<Record<string, DataSyncItemError>>;
  failedCount: number;
  /** The item that can currently be "stopped" during a push (the remote add / install phase of a marketplace plugin). */
  stoppable: ReadonlySet<string>;
}

export type DataSyncPushAllState = "idle" | "pushing" | "done";

interface PushOutcome {
  succeeded: number;
  failed: number;
}

/** One push (a single category or push all). Voided on disconnect, and late results are discarded by session identity. */
interface PushSession {
  kind: "category" | "all";
  outcomes: PushOutcome[];
  activeCategory?: DataSyncCategoryId;
}

class StalePushError extends Error {}

export const DATA_SYNC_OFFLINE_ERROR = "offline";
export const DATA_SYNC_PREFLIGHT_TIMEOUT_ERROR = "preflight-timeout";

function createInitialView(id: DataSyncCategoryId): DataSyncCategoryView {
  return {
    id,
    phase: "loading",
    rows: [],
    localCount: 0,
    remoteCount: 0,
    sourceKeys: new Set(),
    targetKeys: new Set(),
    selected: new Set(),
    push: "idle",
    itemErrors: {},
    failedCount: 0,
    stoppable: new Set(),
  };
}

function signatureOf(item: DataSyncListItem): string {
  return item.signature ? `${item.signature.fileCount}:${item.signature.totalBytes}` : "";
}

type HashCache = Map<string, { signature: string; hash: string }>;

/**
 * In-dialog cache (performance measure 5): items with unchanged signatures reuse the last hash; target items involved in a push are invalidated after the push.
 * Entries with no signature (JSON kinds, e.g. MCP) have cheap hashes and stay out of the cache: otherwise the signature is always empty, and after a local edit it would still hit an old hash.
 * Returns the hashes that hit the cache and the keys that still need to be requested from the service.
 */
function readHashCache(
  cache: HashCache,
  items: readonly DataSyncListItem[],
  keys: readonly string[],
): { hashes: Record<string, string>; missing: string[] } {
  const signatureByKey = new Map(items.map((item) => [item.key, signatureOf(item)]));
  const hashes: Record<string, string> = {};
  const missing: string[] = [];
  for (const key of keys) {
    const signature = signatureByKey.get(key);
    const cached = signature ? cache.get(key) : undefined;
    if (cached && cached.signature === signature) hashes[key] = cached.hash;
    else missing.push(key);
  }
  return { hashes, missing };
}

function writeHashCache(
  cache: HashCache,
  items: readonly DataSyncListItem[],
  hashes: Readonly<Record<string, string>>,
): void {
  const signatureByKey = new Map(items.map((item) => [item.key, signatureOf(item)]));
  for (const [key, hash] of Object.entries(hashes)) {
    const signature = signatureByKey.get(key);
    if (signature) cache.set(key, { signature, hash });
  }
}

function toImportItem(row: DataSyncRow): DataSyncImportItem {
  return {
    key: row.key,
    mode: row.importMode ?? "createOnly",
    ...(row.expectedTargetHash ? { expectedTargetHash: row.expectedTargetHash } : {}),
  };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(DATA_SYNC_PREFLIGHT_TIMEOUT_ERROR)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function workspaceParam(workspace: DataSyncWorkspaceMapping | undefined): {
  workspace?: DataSyncWorkspaceMapping;
} {
  return workspace ? { workspace } : {};
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The owner of the data sync dialog's state.
 *
 * generation: one connection of the device the dialog is bound to. When `online && targetServices` changes generation (disconnect, reconnect, attachment re-generation)
 * it increments generation: on disconnect it disables operations and marks the in-progress push as failed; on reconnect it clears the target-side hash cache and reloads.
 * All async results are checked against generation / push session before landing in state, and late results from an old connection are always discarded.
 */
export function useDataSyncDialog(params: {
  categories: readonly DataSyncCategoryAdapter[];
  sourceServerId: string;
  sourceServices: IServiceAccessor | undefined;
  targetServices: IServiceAccessor | undefined;
  online: boolean;
  workspaceHistory?: readonly SourceServerWorkspaceHistoryEntry[];
  workspaceTabs?: DataSyncAfterPushContext["workspaceTabs"];
  /** Passed only to the source side (hash and export); unchanged while the dialog is open. */
  workspace?: DataSyncWorkspaceMapping;
  onPushFinished(result: DeviceSyncResult): void | Promise<void>;
  /** Per-plugin sync terminal-state reporting; not passed when there is no platform (e.g. tests). */
  reportPluginSyncResult?: DataSyncPushControl["reportPluginSyncResult"];
}) {
  const { categories, sourceServices } = params;
  const connection = params.online ? params.targetServices : undefined;
  const [views, setViews] = useState<Record<string, DataSyncCategoryView>>(() =>
    Object.fromEntries(categories.map((category) => [category.id, createInitialView(category.id)])),
  );
  const [pushAllState, setPushAllState] = useState<DataSyncPushAllState>("idle");
  const viewsRef = useRef(views);
  viewsRef.current = views;
  const generationRef = useRef(0);
  const connectionRef = useRef(connection);
  const sessionRef = useRef<PushSession | null>(null);
  /** The stop callback of the stoppable item in the currently pushing category; cleared when the push ends or is voided. */
  const stoppersRef = useRef<Map<string, () => void> | null>(null);
  /** The serial queue of post-push refreshes: executed in push order, not part of the push session, and the push does not wait for it. */
  const afterPushQueueRef = useRef<Promise<void>>(Promise.resolve());
  const sourceCacheRef = useRef(new Map<DataSyncCategoryId, HashCache>());
  const targetCacheRef = useRef(new Map<DataSyncCategoryId, HashCache>());
  const latestParamsRef = useRef(params);
  latestParamsRef.current = params;

  const updateView = useCallback(
    (id: DataSyncCategoryId, update: (view: DataSyncCategoryView) => DataSyncCategoryView) => {
      setViews((current) => {
        const view = current[id];
        return view ? { ...current, [id]: update(view) } : current;
      });
    },
    [],
  );

  const cacheFor = (store: Map<DataSyncCategoryId, HashCache>, id: DataSyncCategoryId) => {
    let cache = store.get(id);
    if (!cache) {
      cache = new Map();
      store.set(id, cache);
    }
    return cache;
  };

  const loadCategory = useCallback(
    async (category: DataSyncCategoryAdapter, mode: "initial" | "refresh") => {
      const generation = generationRef.current;
      const target = connectionRef.current;
      if (!sourceServices || !target) return;
      const sourceService = category.getService(sourceServices);
      const targetService = category.getService(target);
      if (mode === "initial") {
        updateView(category.id, (view) => ({ ...view, phase: "loading", error: undefined }));
      }
      try {
        // Both sides in parallel (performance measure 4); the overview shows loading state row by row per category.
        const [sourceList, targetList] = await Promise.all([
          sourceService.listSyncItems(),
          targetService.listSyncItems(),
        ]);
        if (generation !== generationRef.current) return;
        const requests = selectDataSyncHashRequests(
          sourceList.items,
          targetList.items,
          targetList.importBlockedReason,
        );
        const sourceCache = cacheFor(sourceCacheRef.current, category.id);
        const targetCache = cacheFor(targetCacheRef.current, category.id);
        const sourceCached = readHashCache(sourceCache, sourceList.items, requests.sourceKeys);
        const targetCached = readHashCache(targetCache, targetList.items, requests.targetKeys);
        const [sourceHashes, targetHashes] = await Promise.all([
          sourceCached.missing.length > 0
            ? // The source side carries the target-side home: categories needing path rewriting (MCP) are computed by the target-side path and then compared.
              sourceService.getSyncContentHashes({
                keys: sourceCached.missing,
                targetHomeDir: targetList.homeDir,
                ...workspaceParam(latestParamsRef.current.workspace),
              })
            : Promise.resolve({ hashes: {} }),
          targetCached.missing.length > 0
            ? targetService.getSyncContentHashes({ keys: targetCached.missing })
            : Promise.resolve({ hashes: {} }),
        ]);
        if (generation !== generationRef.current) return;
        writeHashCache(sourceCache, sourceList.items, sourceHashes.hashes);
        writeHashCache(targetCache, targetList.items, targetHashes.hashes);
        const rows = compareDataSyncItems({
          sourceItems: sourceList.items,
          targetItems: targetList.items,
          sourceHashes: { ...sourceCached.hashes, ...sourceHashes.hashes },
          targetHashes: { ...targetCached.hashes, ...targetHashes.hashes },
          targetBlockedReason: targetList.importBlockedReason,
        });
        const selectable = new Set(rows.filter((row) => row.selectable).map((row) => row.key));
        updateView(category.id, (view) => ({
          ...view,
          phase: "ready",
          error: undefined,
          rows,
          localCount: sourceList.items.length,
          remoteCount: targetList.items.length,
          sourceKeys: new Set(sourceList.items.map((item) => item.key)),
          targetKeys: new Set(targetList.items.map((item) => item.key)),
          // First load uses the default ticks; a refresh after a push keeps selections the user can still tick (failed items stay, to ease "sync again").
          selected:
            mode === "initial"
              ? new Set(rows.filter((row) => row.defaultSelected).map((row) => row.key))
              : new Set([...view.selected].filter((key) => selectable.has(key))),
        }));
      } catch (error) {
        if (generation !== generationRef.current) return;
        logger.warn("[DataSync] Failed to load categories", {
          category: category.id,
          error: errorMessage(error),
        });
        updateView(category.id, (view) => ({
          ...view,
          phase: "error",
          error: errorMessage(error),
        }));
      }
    },
    [sourceServices, updateView],
  );

  /**
   * Disconnect or generation change: void the in-progress push, mark the current category as failed, and write the device sync state as one push ending.
   * Fix: it used to count a disconnect as 1 failed item of the current category and then summarize by entries, writing partial when earlier categories succeeded;
   * the spec says a mid-push device disconnect is written as failure, so failed is written directly here.
   */
  const abandonActiveSession = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    sessionRef.current = null;
    stoppersRef.current = null;
    if (session.activeCategory) {
      updateView(session.activeCategory, (view) =>
        view.push === "pushing"
          ? { ...view, push: "failed", pushError: DATA_SYNC_OFFLINE_ERROR, stoppable: new Set() }
          : view,
      );
    }
    setPushAllState("idle");
    logger.info("[DataSync] The device disconnected during the push, result discarded", {
      sourceServerId: latestParamsRef.current.sourceServerId,
    });
    void latestParamsRef.current.onPushFinished("failed");
  }, [updateView]);

  useEffect(() => {
    generationRef.current += 1;
    connectionRef.current = connection;
    abandonActiveSession();
    if (!connection) return;
    targetCacheRef.current.clear();
    for (const category of categories) void loadCategory(category, "initial");
  }, [abandonActiveSession, categories, connection, loadCategory]);

  const runCategoryPush = useCallback(
    async (category: DataSyncCategoryAdapter, session: PushSession): Promise<PushOutcome> => {
      // Reason for the fix: after a disconnect voids the session, the old loop of push-all would still enter the next category once the old RPC ended,
      // mark that category "pushing" over the new connection and then get interrupted by assertAlive, leaving the dialog stuck on pushing forever. The entry now checks the session first.
      if (sessionRef.current !== session) throw new StalePushError();
      const view = viewsRef.current[category.id];
      const target = connectionRef.current;
      if (!view || !sourceServices || !target) return { succeeded: 0, failed: 0 };
      const rows = view.rows.filter((row) => row.selectable && view.selected.has(row.key));
      if (rows.length === 0) return { succeeded: 0, failed: 0 };
      const stoppers = new Map<string, () => void>();
      stoppersRef.current = stoppers;
      const control: DataSyncPushControl = {
        setStoppable(key, stop) {
          if (sessionRef.current !== session || stoppersRef.current !== stoppers) return;
          if (stop) stoppers.set(key, stop);
          else stoppers.delete(key);
          const keys = new Set(stoppers.keys());
          updateView(category.id, (current) => ({ ...current, stoppable: keys }));
        },
        reportPluginSyncResult(outcome) {
          latestParamsRef.current.reportPluginSyncResult?.(outcome);
        },
      };
      const sourceService = category.getService(sourceServices);
      const targetService = category.getService(target, control);
      const assertAlive = () => {
        if (sessionRef.current !== session) throw new StalePushError();
      };
      session.activeCategory = category.id;
      updateView(category.id, (current) => ({
        ...current,
        push: "pushing",
        pushError: undefined,
        itemErrors: {},
        failedCount: 0,
      }));
      try {
        const access = await withTimeout(
          targetService.checkSyncWriteAccess(),
          DATA_SYNC_PREFLIGHT_TIMEOUT_MS,
        );
        assertAlive();
        if (!access.ok)
          throw new Error(access.error ? `${access.path}: ${access.error}` : access.path);
        const results: DataSyncImportResultItem[] = [];
        // The same category exports and imports serially by batch; the target side imports once per batch. When parent and child skills are both selected they go in the same batch, parent first.
        // Reason for the fix: all batches used to share the category's outer catch, so when a later batch threw, the results already written by earlier batches were discarded,
        // the whole category was recorded as all failed, and hash invalidation and the post-push refresh were also skipped. Fix: an in-batch exception marks only that batch's items as failed,
        // continues with the next batch, and summarizes everything at the end; an exception from an old session is still rethrown as expired.
        for (const batch of chunkDataSyncRows(rows, category.maxBatchBytes, view.rows)) {
          try {
            const payload = await sourceService.exportSyncItems({
              keys: batch.map((row) => row.key),
              ...workspaceParam(latestParamsRef.current.workspace),
            });
            assertAlive();
            const imported = await targetService.importSyncItems({
              payload,
              items: batch.map(toImportItem),
            });
            assertAlive();
            results.push(...imported.results);
          } catch (error) {
            if (error instanceof StalePushError || sessionRef.current !== session) {
              throw new StalePushError();
            }
            const message = errorMessage(error);
            logger.warn("[DataSync] Batch push failed", {
              category: category.id,
              keys: batch.map((row) => row.key),
              error: message,
            });
            for (const row of batch)
              results.push({ key: row.key, status: "failed", error: message });
          }
        }
        const resultByKey = new Map(results.map((result) => [result.key, result]));
        const itemErrors: Record<string, DataSyncItemError> = {};
        let succeeded = 0;
        for (const row of rows) {
          const result = resultByKey.get(row.key);
          if (result && result.status !== "failed" && result.status !== "conflict") {
            succeeded += 1;
          } else {
            itemErrors[row.key] = {
              status: result?.status === "conflict" ? "conflict" : "failed",
              ...(result?.error ? { message: result.error } : {}),
            };
          }
        }
        const failed = rows.length - succeeded;
        // After a push recompute only the affected items: the target-side hash cache for these keys is voided (conflicting items too, to avoid repeated conflicts).
        const targetCache = cacheFor(targetCacheRef.current, category.id);
        for (const row of rows) targetCache.delete(row.key);
        updateView(category.id, (current) => ({
          ...current,
          push: failed > 0 ? "failed" : "done",
          itemErrors,
          failedCount: failed,
        }));
        logger.info("[DataSync] Category push finished", {
          sourceServerId: latestParamsRef.current.sourceServerId,
          category: category.id,
          succeeded,
          failed,
        });
        // Reason for the fix: this used to return only after await afterPush, and when the refresh never finished the push session could not wrap up:
        // onPushFinished was not called (device sync state not written), sessionRef stayed occupied, and later pushes were silently ignored by the entry.
        // afterPush only refreshes runtime state and is not a condition of import success. Fix: put it in the in-dialog serial queue, not blocking the push;
        // serial to keep the order of the categories' refreshes, avoiding an earlier refresh arriving late and overwriting the result of a later one.
        const context: DataSyncAfterPushContext = {
          sourceServerId: latestParamsRef.current.sourceServerId,
          targetServices: target,
          workspaceHistory: latestParamsRef.current.workspaceHistory,
          workspaceTabs: latestParamsRef.current.workspaceTabs,
        };
        afterPushQueueRef.current = afterPushQueueRef.current
          .then(() => category.afterPush?.(context))
          .catch((error: unknown) =>
            logger.warn("[DataSync] Failed to refresh after the push", {
              category: category.id,
              error: errorMessage(error),
            }),
          );
        void loadCategory(category, "refresh");
        return { succeeded, failed };
      } catch (error) {
        // Reason for the fix: when an old session's RPC rejected only after reconnect, it used to be handled as an ordinary failure, overwriting the new session's
        // "pushing" and releasing close. Late results are always discarded, and an exception from an old session is likewise treated as expired.
        if (error instanceof StalePushError || sessionRef.current !== session) {
          throw new StalePushError();
        }
        logger.warn("[DataSync] Category push failed", {
          category: category.id,
          error: errorMessage(error),
        });
        updateView(category.id, (current) => ({
          ...current,
          push: "failed",
          pushError: errorMessage(error),
          failedCount: rows.length,
        }));
        return { succeeded: 0, failed: rows.length };
      } finally {
        if (stoppersRef.current === stoppers) {
          stoppersRef.current = null;
          updateView(category.id, (current) => ({ ...current, stoppable: new Set() }));
        }
      }
    },
    [loadCategory, sourceServices, updateView],
  );

  const runSession = useCallback(
    async (kind: PushSession["kind"], targets: readonly DataSyncCategoryAdapter[]) => {
      if (sessionRef.current || !connectionRef.current) return;
      const session: PushSession = { kind, outcomes: [] };
      sessionRef.current = session;
      if (kind === "all") setPushAllState("pushing");
      try {
        for (const category of targets) {
          session.outcomes.push(await runCategoryPush(category, session));
        }
      } catch (error) {
        if (error instanceof StalePushError) return;
        throw error;
      }
      if (sessionRef.current !== session) return;
      sessionRef.current = null;
      const result = aggregateDeviceSyncResult(session.outcomes);
      if (kind === "all") setPushAllState(result === "success" ? "done" : "idle");
      await latestParamsRef.current.onPushFinished(result);
    },
    [runCategoryPush],
  );

  const pushCategory = useCallback(
    (id: DataSyncCategoryId) => {
      const category = categories.find((candidate) => candidate.id === id);
      if (category) void runSession("category", [category]);
    },
    [categories, runSession],
  );

  /** Push all: run only categories that have ticked items, serially by category. */
  const pushAll = useCallback(() => {
    const targets = categories.filter(
      (category) => (viewsRef.current[category.id]?.selected.size ?? 0) > 0,
    );
    if (targets.length > 0) void runSession("all", targets);
  }, [categories, runSession]);

  /** Per-row "Stop": acts only on that item in the currently pushing category that is in the remote add / install phase. */
  const stopItem = useCallback((id: DataSyncCategoryId, key: string) => {
    if (sessionRef.current?.activeCategory !== id) return;
    stoppersRef.current?.get(key)?.();
  }, []);

  const setSelection = useCallback(
    (id: DataSyncCategoryId, keys: Iterable<string>) => {
      setPushAllState((state) => (state === "done" ? "idle" : state));
      updateView(id, (view) => {
        const selectable = new Set(view.rows.filter((row) => row.selectable).map((row) => row.key));
        return { ...view, selected: new Set([...keys].filter((key) => selectable.has(key))) };
      });
    },
    [updateView],
  );

  const pushing = useMemo(
    () =>
      Object.values(views).some((view) => view.push === "pushing") || pushAllState === "pushing",
    [pushAllState, views],
  );

  return {
    views,
    /** online and the attachment is ready; otherwise disable operations (the offline hint is shown by the caller by online). */
    connected: Boolean(connection),
    pushing,
    pushAllState,
    setSelection,
    pushCategory,
    pushAll,
    stopItem,
  };
}
