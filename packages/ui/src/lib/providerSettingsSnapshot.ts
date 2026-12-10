import type { IProviderSettingsService, ProviderSettingsView } from "@spark/services";

type ProviderSettingsSnapshotListener = () => void;

export type ProviderSettingsState =
  | { status: "loading" }
  | { status: "ready"; view: ProviderSettingsView }
  | { status: "error"; error: Error };

let snapshot: ProviderSettingsState = { status: "loading" };
let connectionGeneration = 0;
let activeReload: (() => Promise<void>) | null = null;
const listeners = new Set<ProviderSettingsSnapshotListener>();

export interface ProviderSettingsSnapshotConnection {
  readonly ready: Promise<void>;
  reload(): Promise<void>;
  dispose(): void;
}

export function getProviderSettingsSnapshot(): ProviderSettingsState {
  return snapshot;
}

export function subscribeProviderSettingsSnapshot(
  listener: ProviderSettingsSnapshotListener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function reloadProviderSettingsSnapshot(): Promise<void> {
  return activeReload?.() ?? Promise.reject(new Error("Provider Settings Service is not connected yet"));
}

export function connectProviderSettingsSnapshot(
  service: IProviderSettingsService,
): ProviderSettingsSnapshotConnection {
  connectionGeneration += 1;
  const generation = connectionGeneration;
  snapshot = { status: "loading" };
  publish();

  const commit = (view: ProviderSettingsView): void => {
    if (generation !== connectionGeneration) return;
    if (snapshot.status === "ready" && view.revision < snapshot.view.revision) return;
    if (snapshot.status === "ready" && snapshot.view.revision === view.revision) return;
    snapshot = { status: "ready", view };
    publish();
  };

  const read = async (): Promise<void> => {
    try {
      // Spark: do not wait forever; a first load that never answers becomes a retryable error.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const view = await Promise.race([
        service.getView(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Loading the provider list timed out. Try again.")), 30_000);
        }),
      ]).finally(() => {
        if (timer !== undefined) clearTimeout(timer);
      });
      commit(view);
    } catch (cause) {
      if (generation !== connectionGeneration) throw cause;
      const error = cause instanceof Error ? cause : new Error(String(cause));
      // With an existing successful snapshot, keep the Last Known Good; only a first failure enters the retryable error.
      if (snapshot.status !== "ready") {
        snapshot = { status: "error", error };
        publish();
      }
      throw error;
    }
  };

  // Subscribe before reading, so no event is lost between getView and the Registry update.
  const subscription = service.onDidChange(commit);
  const ready = read();
  activeReload = read;

  return {
    ready,
    reload: read,
    dispose() {
      subscription.dispose();
      if (generation === connectionGeneration) activeReload = null;
    },
  };
}

export function resetProviderSettingsSnapshotForTest(): void {
  connectionGeneration += 1;
  snapshot = { status: "loading" };
  activeReload = null;
  listeners.clear();
}

function publish(): void {
  for (const listener of listeners) listener();
}
