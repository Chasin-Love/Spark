import { useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { useShallow } from "zustand/react/shallow";
import {
  getExtensionLogsStore,
  type ExtensionLogsState,
} from "@/extension-slots/app/extensionLogsStore.js";
import { useExtensionsService } from "@/extension-slots/adapters/useExtensionSlots.js";
import type { ExtensionLogsModel } from "@/extension-slots/contract.js";

/** Empty store used when there is no extension facade (Web, mobile remote control): the hook is still called as usual and the result is empty. */
const EMPTY_STORE = createStore<ExtensionLogsState>(() => ({ entries: [], loaded: false }));

/**
 * Render model for the extension logs tab (docs/plugins/extension-host.md §16.8): subscribes to the Renderer log store on mount
 * and releases it on unmount. Null when there is no extension facade.
 */
export function useExtensionLogs(): ExtensionLogsModel | null {
  const service = useExtensionsService();
  const entry = service ? getExtensionLogsStore(service) : null;
  useEffect(() => entry?.retain(), [entry]);
  const { entries, loaded } = useStore(
    entry?.store ?? EMPTY_STORE,
    useShallow((state) => ({ entries: state.entries, loaded: state.loaded })),
  );
  return useMemo(
    () => (entry ? { entries, loaded, clear: entry.clear } : null),
    [entries, entry, loaded],
  );
}
