/**
 * Spark session UI state store
 *
 * One tab corresponds to one workspace, so chat-related state must also be saved in buckets by workspace.
 * This way, when switching tabs, the current task, the in-progress draft state and the initialization state will not cross over.
 */
import { create } from "zustand";
import { shouldExposeE2EStoreBridge } from "@/lib/e2eStoreBridge.js";
import { type SparkSessionStoreState } from "./sparkSessionStoreTypes.js";
import { getWorkspaceState } from "./sparkSessionStoreSelectors.js";
import { createNavigationSlice } from "./sparkSessionStoreNavigation.js";
import { createTaskSlice } from "./sparkSessionStoreTaskSlice.js";
import { createWorkspaceSlice } from "./sparkSessionStoreWorkspaceSlice.js";
import { uiMemoryDiagnosticsRegistry } from "@/lib/memoryDiagnostics.js";

export const useSparkSessionStore = create<SparkSessionStoreState>()((set, get) => ({
  workspaces: {},
  ...createNavigationSlice(set, get),
  ...createWorkspaceSlice(set),
  ...createTaskSlice(set),
  getWorkspaceState: (workspacePath: string, workspaceIdentity?: string) =>
    getWorkspaceState(get(), workspacePath, workspaceIdentity),
}));

type SparkSessionStoreE2EBridge = typeof useSparkSessionStore;

declare global {
  interface Window {
    __zcodeSessionStoreE2E?: SparkSessionStoreE2EBridge;
  }
}

if (shouldExposeE2EStoreBridge()) {
  // The E2E diagnostic entry must be explicitly turned on by WDIO, and must not reuse SPARK_ENV=test, to avoid the product test environment exposing a mutable global store.
  window.__zcodeSessionStoreE2E = useSparkSessionStore;
}

// ────────────────────────────────────────────
// Re-exports: keep the external `from '@/store/sparkSessionStore'` import path working
// ────────────────────────────────────────────
export * from "./sparkSessionStoreTypes.js";
export * from "./sparkSessionStoreSelectors.js";
// Re-export navigation types used externally:
export type {
  TaskNavigationHistory,
  TaskNavEntry,
  WorkspaceNavEntry,
} from "@/lib/taskNavigationHistory.js";

// Memory diagnostic counter: the workspace bucket has no delete path anywhere in the repo, so log first.
uiMemoryDiagnosticsRegistry.register("sessionStore", () => ({
  workspaces: Object.keys(useSparkSessionStore.getState().workspaces).length,
}));
