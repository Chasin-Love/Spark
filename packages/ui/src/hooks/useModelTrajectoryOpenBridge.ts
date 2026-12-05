import { useEffect } from "react";
import { useModelTrajectoryStore } from "@/store/modelTrajectoryStore.js";

/**
 * Subscribes to the "open model call trajectory" request and hands it to the current workspace's sidebar controller.
 *
 * The trigger entry is deep in the task right-click menu / Header menu and raises the request through a singleton store; here, after matching by workspaceKey,
 * onOpen is called to open the sidebar tab and then the request is consumed, to avoid multiple workspace instances opening it by mistake.
 */
export function useModelTrajectoryOpenBridge(
  ownWorkspaceKey: string,
  onOpen: (params: { taskId: string; title?: string | null }) => void,
): void {
  useEffect(() => {
    const handlePending = (
      pendingRequest: ReturnType<typeof useModelTrajectoryStore.getState>["pendingRequest"],
    ) => {
      if (!pendingRequest || pendingRequest.workspaceKey !== ownWorkspaceKey) {
        return;
      }
      onOpen({ taskId: pendingRequest.taskId, title: pendingRequest.title });
      useModelTrajectoryStore.getState().consumeRequest(pendingRequest.requestId);
    };

    // A pending request may already exist during the subscription (click and mount race), so handle the current value once first.
    handlePending(useModelTrajectoryStore.getState().pendingRequest);
    return useModelTrajectoryStore.subscribe((state) => {
      handlePending(state.pendingRequest);
    });
  }, [onOpen, ownWorkspaceKey]);
}
