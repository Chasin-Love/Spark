/**
 * TabStoreProvider - initializes the Tab Zustand store and provides it through React Context
 *
 * Mounted independently per window, and tab state is not broadcast across windows.
 */
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { useStore } from "zustand";
import { shouldExposeE2EStoreBridge } from "@/lib/e2eStoreBridge.js";
import { createTabStore, type TabStore, type TabStoreState } from "./tabStore.js";

declare global {
  interface Window {
    __zcodeTabStoreE2E?: TabStore;
  }
}

const TabStoreContext = createContext<TabStore | null>(null);
const fallbackTabStore = createTabStore(null);

export function TabStoreProvider({ children }: { children: ReactNode }) {
  // Create the store only on first render, to avoid duplicate creation under HMR
  const storeRef = useRef<TabStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = createTabStore();
  }

  useEffect(() => {
    if (!shouldExposeE2EStoreBridge() || !storeRef.current) {
      return;
    }

    const store = storeRef.current;
    // A V4 draft has no taskId; if E2E looks up the workspace by activeTaskId=null,
    // with multiple workspaces it would hit an arbitrary draft bucket. Expose the current window's navigation store only in the E2E build, for the helper
    // to read the current draft exactly by workspaceIdentity?.trim() || workspacePath.
    window.__zcodeTabStoreE2E = store;
    return () => {
      if (window.__zcodeTabStoreE2E === store) {
        delete window.__zcodeTabStoreE2E;
      }
    };
  }, []);

  return <TabStoreContext.Provider value={storeRef.current}>{children}</TabStoreContext.Provider>;
}

/**
 * The hook that consumes the Tab store
 *
 * Usage:
 *   const tabs = useTabStore(s => s.tabs);
 *   const addTab = useTabStore(s => s.addTab);
 */
export function useTabStore<T>(selector: (state: TabStoreState) => T): T {
  const store = useContext(TabStoreContext);
  if (!store) {
    throw new Error("useTabStore must be used inside TabStoreProvider");
  }
  return useStore(store, selector);
}

/** For display components that can render independently to read; falls back to an empty tab state when there is no Root provider. */
export function useOptionalTabStore<T>(selector: (state: TabStoreState) => T): T {
  const store = useContext(TabStoreContext);
  return useStore(store ?? fallbackTabStore, selector);
}

/**
 * Get the raw reference of the tab store (for non-React contexts, such as a subscription in useEffect)
 */
export function useTabStoreApi(): TabStore {
  const store = useContext(TabStoreContext);
  if (!store) {
    throw new Error("useTabStoreApi must be used inside TabStoreProvider");
  }
  return store;
}
