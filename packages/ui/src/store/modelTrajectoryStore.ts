import { create } from "zustand";

/**
 * The request bridge store for opening the "Model call trace" sidebar.
 *
 * Background: the trigger entries are in the task right-click menu / Header menu, mounted deep; while the sidebar tab state is held by
 * each workspace's useAppPanels. To avoid threading a new callback through the whole task list tree,
 * a lightweight singleton store is used here as the bridge: the menu writes a pending request, and the target workspace's
 * useAppPanels subscribes and consumes it (matched by workspaceKey, to avoid cross-opening among multiple workspace instances).
 */
export interface ModelTrajectoryOpenRequest {
  /** A unique request id, ensuring consecutive clicks on the same task can also trigger consumption. */
  requestId: string;
  taskId: string;
  /** workspaceIdentity?.trim() || workspacePath, used to locate the target workspace sidebar. */
  workspaceKey: string;
  title?: string | null;
}

interface ModelTrajectoryStoreState {
  pendingRequest: ModelTrajectoryOpenRequest | null;
  requestOpen: (request: Omit<ModelTrajectoryOpenRequest, "requestId">) => void;
  consumeRequest: (requestId: string) => void;
}

declare global {
  interface Window {
    __forgeModelTrajectoryStoreE2E?: typeof useModelTrajectoryStore;
  }
}

let requestSeq = 0;

export const useModelTrajectoryStore = create<ModelTrajectoryStoreState>((set) => ({
  pendingRequest: null,
  requestOpen: (request) => {
    requestSeq += 1;
    set({
      pendingRequest: { ...request, requestId: `model-trajectory-open:${requestSeq}` },
    });
  },
  consumeRequest: (requestId) => {
    set((state) =>
      state.pendingRequest?.requestId === requestId ? { pendingRequest: null } : state,
    );
  },
}));

// E2E needs to verify directly, in a dual-workspace shell, the full chain from request bridge -> target workspace side pane.
// The Header menu binds only the current header's activeTaskId, and cannot serve as a stable test entry for the split-pane shell;
// Keep the same pattern as __forgeSessionStoreE2E, exposing the store itself rather than building a separate test-only business implementation.
if (typeof window !== "undefined") {
  window.__forgeModelTrajectoryStoreE2E = useModelTrajectoryStore;
}
