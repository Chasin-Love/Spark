/**
 * StoreProvider - initializes the Zustand store and provides it through React Context
 *
 * Mounted at the app root, connecting broadcastService to implement cross-window state sync.
 */
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import type { IBroadcastService } from "@spark/services";
import { createSparkStore, type SparkStore, type SparkState } from "./index.js";

// Export the Context for tests to inject an already-constructed store instance directly (such as the cross-window broadcast suppression case).
export const StoreContext = createContext<SparkStore | null>(null);

export function StoreProvider({
  broadcastService,
  initialIsRestoringOAuthSession = false,
  children,
}: {
  broadcastService: IBroadcastService;
  initialIsRestoringOAuthSession?: boolean;
  children: ReactNode;
}) {
  // Create the store only on first render, to avoid duplicate subscriptions under HMR
  const storeRef = useRef<SparkStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = createSparkStore(broadcastService, {
      initialIsRestoringOAuthSession,
    });
  }

  return <StoreContext.Provider value={storeRef.current}>{children}</StoreContext.Provider>;
}

/**
 * The hook that consumes the Zustand store
 *
 * Usage:
 *   const theme = useSparkStore(s => s.theme);
 *   const setTheme = useSparkStore(s => s.setTheme);
 */
export function useSparkStore<T>(selector: (state: SparkState) => T): T {
  const store = useContext(StoreContext);
  if (!store) {
    throw new Error("useSparkStore must be used inside StoreProvider");
  }
  return useStore(store, selector);
}

/**
 * A fault-tolerant version of useSparkStore with a default value (paired with store coupling stripping).
 *
 * Use case: host components (PermissionDialog / the various markdown dialogs etc.) are responsible for taking
 * theme / codePreviewSettings from the store, then injecting them into pure display components through props. In unit tests these hosts are often
 * renderToStaticMarkup'd directly without a Provider, and here defaultValue is returned instead of throwing,
 * consistent with the constraint that "display components do not touch the store"; the real app Root always mounts StoreProvider and takes the real value.
 *
 * Note: both the selector's return value and defaultValue must be reference-stable, otherwise infinite re-rendering results.
 */
export function useSparkStoreWithDefault<T>(
  selector: (state: SparkState) => T,
  defaultValue: T,
): T {
  const store = useContext(StoreContext);
  const subscribe = useCallback(
    (onStoreChange: () => void) => (store ? store.subscribe(onStoreChange) : () => {}),
    [store],
  );
  const getSnapshot = () => (store ? selector(store.getState()) : defaultValue);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
