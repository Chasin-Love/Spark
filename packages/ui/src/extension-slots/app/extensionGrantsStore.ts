import { createStore, type StoreApi } from "zustand/vanilla";
import type { ExtensionGrantsSnapshot } from "@spark/shared/extension-host";
import type { IExtensionGrantsService } from "@spark/services";
import { logger } from "@/logger.js";

// The Renderer side holds only the latest copy of the grant state (docs/plugins/extension-host.md §17.7). The owner is the Window Host's
// extensions-service (grants.json): the first copy of each subscription replaces everything, and after that only a larger rev is accepted.
// One store per IExtensionGrantsService; the first user subscribes and the last one to release unsubscribes.

export interface ExtensionGrantsState {
  snapshot: ExtensionGrantsSnapshot | null;
}

const EMPTY_STATE: ExtensionGrantsState = { snapshot: null };

export interface ExtensionGrantsStore {
  readonly store: StoreApi<ExtensionGrantsState>;
  /** Returns a release function; unsubscribes when the reference count reaches zero. */
  retain(): () => void;
}

const stores = new WeakMap<IExtensionGrantsService, ExtensionGrantsStore>();

export function getExtensionGrantsStore(service: IExtensionGrantsService): ExtensionGrantsStore {
  const existing = stores.get(service);
  if (existing) return existing;
  const store = createStore<ExtensionGrantsState>(() => EMPTY_STATE);
  let refs = 0;
  let subscription: { dispose(): void } | null = null;
  const entry: ExtensionGrantsStore = {
    store,
    retain() {
      refs += 1;
      if (refs === 1) {
        let first = true;
        subscription = service.onDynamicGrants(undefined)((snapshot) => {
          const current = store.getState().snapshot;
          if (!first && current && snapshot.rev <= current.rev) return;
          first = false;
          // The grant state updates only on grant, revoke and plugin manifest changes, so the frequency is low. Log only counts, not plugin names.
          logger.lifecycle.info("[extension-slots] grants", {
            rev: snapshot.rev,
            plugins: snapshot.plugins.length,
            needsConsent: snapshot.plugins.filter((plugin) => plugin.status === "needs-consent")
              .length,
          });
          store.setState({ snapshot });
        });
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        refs -= 1;
        if (refs > 0) return;
        subscription?.dispose();
        subscription = null;
        store.setState(EMPTY_STATE);
      };
    },
  };
  stores.set(service, entry);
  return entry;
}
