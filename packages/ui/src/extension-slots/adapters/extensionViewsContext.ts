import { createContext, useContext } from "react";
import type { OpenExtensionLogs, OpenExtensionView } from "@/extension-slots/contract.js";

// The entry for opening an extension view tab: provided by the App layer's ExtensionViewsProvider (which holds the sidebar tab's owner callback).
export const OpenExtensionViewContext = createContext<OpenExtensionView | null>(null);

export function useOpenExtensionView(): OpenExtensionView | null {
  return useContext(OpenExtensionViewContext);
}

// The entry for opening the extension log tab (§16.8): provided by the same Provider; null when there is no extension facade.
export const OpenExtensionLogsContext = createContext<OpenExtensionLogs | null>(null);

export function useOpenExtensionLogs(): OpenExtensionLogs | null {
  return useContext(OpenExtensionLogsContext);
}
