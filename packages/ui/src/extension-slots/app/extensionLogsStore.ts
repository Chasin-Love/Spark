import { createStore, type StoreApi } from "zustand/vanilla";
import type { ExtensionLogEntry, ExtensionLogsSnapshot } from "@spark/shared/extension-host";
import type { IExtensionsService } from "@spark/services";
import { logger } from "@/logger.js";
import { appendExtensionLogs } from "@/extension-slots/domain/logSelectors.js";

// The Renderer's extension logs store (docs/plugins/extension-host.md §16.8). The sole owner of the buffer is Main's supervisor,
// and this holds only its latest projection:
// 1. Subscribe to onDynamicLogs first, then getLogs({}) to take the full snapshot; batches that arrive while taking the snapshot are queued and merged after the reply, deduplicated by seq.
// 2. If a batch's first entry is exactly lastSeq + 1, append it; a larger value means something in between is missing (for example the Window Host reconnected),
//    so drop this batch and fill in with getLogs({ sinceSeq: lastSeq }) (the reply includes this batch). The reply is authoritative: entries pushed out by the buffer are not filled in again.
// 3. If taking the snapshot fails, discard the queued batches and fetch again when the next batch arrives. No timed retry.
// One store per IExtensionsService: subscribes when the first log tab mounts and unsubscribes when the last one unmounts.

export interface ExtensionLogsState {
  /** Ascending by seq, at most EXTENSION_LOG_BUFFER_LIMIT entries, excluding the cleared part. */
  entries: ExtensionLogEntry[];
  /** The first snapshot has arrived. */
  loaded: boolean;
}

export interface ExtensionLogsStore {
  readonly store: StoreApi<ExtensionLogsState>;
  /** Returns a release function; when the reference count reaches zero it unsubscribes and discards the entries. */
  retain(): () => void;
  /** Clears the view only: records the current last seq and afterwards keeps only newer entries. Kept across retains until the Renderer reloads. */
  clear(): void;
}

const EMPTY_STATE: ExtensionLogsState = { entries: [], loaded: false };

const stores = new WeakMap<IExtensionsService, ExtensionLogsStore>();

export function getExtensionLogsStore(service: IExtensionsService): ExtensionLogsStore {
  const existing = stores.get(service);
  if (existing) return existing;
  const store = createStore<ExtensionLogsState>(() => EMPTY_STATE);
  let refs = 0;
  let subscription: { dispose(): void } | null = null;
  /** The last merged seq; null means there is no snapshot yet. */
  let lastSeq: number | null = null;
  /** The seq at "Clear". seq increases monotonically over Main's lifetime, so it stays valid across retains. */
  let clearedThroughSeq = 0;
  let fillInFlight = false;
  let queued: ExtensionLogEntry[][] = [];
  /** One generation per subscription: replies that arrive after release are discarded. */
  let epoch = 0;

  const keepVisible = (entries: readonly ExtensionLogEntry[]) =>
    entries.filter((entry) => entry.seq > clearedThroughSeq);

  const receive = (batch: ExtensionLogEntry[]) => {
    if (fillInFlight || lastSeq === null) {
      queued.push(batch);
      if (!fillInFlight) fill();
      return;
    }
    const since = lastSeq;
    const fresh = batch.filter((entry) => entry.seq > since);
    if (fresh.length === 0) return;
    if (fresh[0]!.seq !== since + 1) {
      // Not contiguous: the entries in between were not received (Main does not push while the Window Host reconnects). The fill-in reply includes this batch.
      logger.lifecycle.info("[extension-slots] logs gap; filling", {
        lastSeq: since,
        nextSeq: fresh[0]!.seq,
      });
      fill();
      return;
    }
    lastSeq = fresh[fresh.length - 1]!.seq;
    const visible = keepVisible(fresh);
    if (visible.length > 0) {
      store.setState((state) => ({ entries: appendExtensionLogs(state.entries, visible) }));
    }
  };

  const applySnapshot = (since: number | null, snapshot: ExtensionLogsSnapshot) => {
    if (since === null) {
      store.setState({
        entries: appendExtensionLogs([], keepVisible(snapshot.entries)),
        loaded: true,
      });
      // The snapshot is taken only when opening the tab and when filling gaps, so the frequency is low.
      logger.lifecycle.info("[extension-slots] logs snapshot", {
        entries: snapshot.entries.length,
        lastSeq: snapshot.lastSeq,
      });
    } else {
      const visible = keepVisible(snapshot.entries.filter((entry) => entry.seq > since));
      if (visible.length > 0) {
        store.setState((state) => ({ entries: appendExtensionLogs(state.entries, visible) }));
      }
      logger.lifecycle.info("[extension-slots] logs filled", {
        sinceSeq: since,
        entries: snapshot.entries.length,
        lastSeq: snapshot.lastSeq,
      });
    }
    lastSeq = Math.max(since ?? 0, snapshot.lastSeq);
  };

  function fill() {
    if (fillInFlight) return;
    fillInFlight = true;
    const since = lastSeq;
    const myEpoch = epoch;
    service.getLogs(since === null ? {} : { sinceSeq: since }).then(
      (snapshot) => {
        if (myEpoch !== epoch) return;
        fillInFlight = false;
        applySnapshot(since, snapshot);
        const pending = queued;
        queued = [];
        for (const batch of pending) receive(batch);
      },
      (error: unknown) => {
        if (myEpoch !== epoch) return;
        fillInFlight = false;
        // The reply carries all entries, so the queued batches are no longer useful; fetch again when the next batch arrives.
        queued = [];
        logger.lifecycle.warn("[extension-slots] logs snapshot failed", {
          sinceSeq: since,
          message: error instanceof Error ? error.message : String(error),
        });
      },
    );
  }

  const entry: ExtensionLogsStore = {
    store,
    retain() {
      refs += 1;
      if (refs === 1) {
        epoch += 1;
        // Subscribe first, then take the snapshot: batches during the snapshot are queued, so none are missed.
        subscription = service.onDynamicLogs(undefined)(receive);
        fill();
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        refs -= 1;
        if (refs > 0) return;
        subscription?.dispose();
        subscription = null;
        epoch += 1;
        lastSeq = null;
        fillInFlight = false;
        queued = [];
        store.setState(EMPTY_STATE);
      };
    },
    clear() {
      const entries = store.getState().entries;
      clearedThroughSeq = Math.max(
        clearedThroughSeq,
        lastSeq ?? 0,
        entries[entries.length - 1]?.seq ?? 0,
      );
      store.setState({ entries: [] });
    },
  };
  stores.set(service, entry);
  return entry;
}
