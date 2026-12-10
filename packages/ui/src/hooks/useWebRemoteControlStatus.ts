import { useEffect, useRef, useState } from "react";
import type { WebRemoteControlStatus } from "@spark/shared";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { logger } from "@/logger.js";

function isSameWebRemoteControlStatus(
  left: WebRemoteControlStatus,
  right: WebRemoteControlStatus,
): boolean {
  return (
    left.status === right.status &&
    left.sessionId === right.sessionId &&
    left.windowControlSessionId === right.windowControlSessionId &&
    left.mobileConnected === right.mobileConnected &&
    left.mobileViewState?.activeWorkspaceKey === right.mobileViewState?.activeWorkspaceKey &&
    left.mobileViewState?.activeTaskId === right.mobileViewState?.activeTaskId &&
    left.mobileViewState?.updatedAt === right.mobileViewState?.updatedAt &&
    left.mobileTaskView?.taskId === right.mobileTaskView?.taskId &&
    left.mobileTaskView?.workspacePath === right.mobileTaskView?.workspacePath &&
    left.mobileTaskView?.workspaceIdentity === right.mobileTaskView?.workspaceIdentity &&
    left.mobileTaskView?.remoteSessionId === right.mobileTaskView?.remoteSessionId &&
    left.mobileDeviceInfo?.updatedAt === right.mobileDeviceInfo?.updatedAt &&
    left.mobileDeviceInfo?.userAgent === right.mobileDeviceInfo?.userAgent &&
    left.mobileDeviceInfo?.viewport?.width === right.mobileDeviceInfo?.viewport?.width &&
    left.mobileDeviceInfo?.viewport?.height === right.mobileDeviceInfo?.viewport?.height &&
    left.error === right.error &&
    left.failure?.reason === right.failure?.reason &&
    left.failure?.message === right.failure?.message
  );
}

export function useWebRemoteControlStatus({
  enabled = true,
  intervalMs = 1000,
}: {
  enabled?: boolean;
  intervalMs?: number;
} = {}): WebRemoteControlStatus {
  const platform = useOptionalPlatform();
  const [status, setStatus] = useState<WebRemoteControlStatus>({
    status: "idle",
  });
  const publishedStatusRef = useRef(status);

  useEffect(() => {
    let disposed = false;

    const applyStatus = (nextStatus: WebRemoteControlStatus) => {
      if (disposed || isSameWebRemoteControlStatus(publishedStatusRef.current, nextStatus)) {
        return;
      }
      // An updater with the same value does not trigger a render, but still stays in React's pending queue; idle polling would keep accumulating them.
      // Compare with the last published value before enqueueing, and advance it immediately, so A→B→A in the same batch of events is not wrongly filtered by an old render value.
      publishedStatusRef.current = nextStatus;
      setStatus(nextStatus);
    };

    if (!enabled || !platform) {
      applyStatus({ status: "idle" });
      return;
    }

    const syncStatus = async () => {
      try {
        const nextStatus = await platform.getWebRemoteControlStatus();
        applyStatus(nextStatus);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Bugfix: the remote-control connection state comes from main/relay, and the desktop UI must poll to notice a task opened on the phone.
        // A polling failure is high-frequency diagnostic information and goes only to debug, so production logs do not grow with the refresh rate.
        logger.debug("[useWebRemoteControlStatus] Failed to sync the Web remote control state", {
          error: message,
        });
      }
    };

    void syncStatus();
    const disposeStatusChanged = platform.onWebRemoteControlStatusChanged?.((nextStatus) => {
      // Bugfix: if after start/refresh it only waited for the 1s poll, when the phone scanned the code right away main had not yet received the task snapshot synced by the renderer.
      // main is already the source of truth for the remote-control session/transport state, so event pushes are consumed first here, and polling is kept only as a fallback for old platforms.
      applyStatus(nextStatus);
    });
    const intervalId = window.setInterval(() => {
      void syncStatus();
    }, intervalMs);

    return () => {
      disposed = true;
      disposeStatusChanged?.();
      window.clearInterval(intervalId);
    };
  }, [enabled, intervalMs, platform]);

  return status;
}
