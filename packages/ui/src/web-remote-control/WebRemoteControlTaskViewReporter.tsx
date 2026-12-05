import { useEffect, useLayoutEffect, useRef } from "react";
import type {
  WebRemoteControlMobileTaskView,
  WebRemoteControlTaskViewSwitcher,
} from "@/web-remote-control/contract.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { logger } from "@/logger.js";

/** Wide and narrow screens reuse the actual chat surface; the navigation position and the current viewing are reported separately, and no second copy of navigation state is saved. */
export function WebRemoteControlTaskViewReporter({
  enabled,
  activeTaskId,
  workspacePath,
  workspaceIdentity,
  switcher,
}: {
  enabled: boolean;
  activeTaskId: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
  switcher?: WebRemoteControlTaskViewSwitcher;
}) {
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const navigationCommitted = useSparkSessionStore((state) => {
    const route = state.taskNavHistory.entries[state.taskNavHistory.cursor];
    return (
      route?.kind === "task" &&
      route.taskId === activeTaskId &&
      (route.workspaceIdentity?.trim() || route.workspacePath) === workspaceKey &&
      state.getWorkspaceState(workspacePath, workspaceIdentity).activeTaskId === activeTaskId
    );
  });
  const viewing = enabled && navigationCommitted && activeTaskId !== null;
  const viewKey = viewing ? JSON.stringify([workspaceKey, activeTaskId]) : null;
  const updateNavigation = switcher?.updateMobileViewState;
  const updateView = switcher?.updateMobileTaskView;
  const hasViewReporter = Boolean(updateView);
  const committed = useRef<{
    view: WebRemoteControlMobileTaskView | null;
    updateView: WebRemoteControlTaskViewSwitcher["updateMobileTaskView"];
  }>({ view: null, updateView: undefined });
  useLayoutEffect(() => {
    // Publish only the display address that has already been committed; writing a ref during render would let events of an old page read a new target that has not yet been committed.
    committed.current = {
      view: viewing
        ? {
            workspacePath,
            ...(workspaceIdentity ? { workspaceIdentity } : {}),
            taskId: activeTaskId,
          }
        : null,
      updateView,
    };
  });

  useEffect(() => {
    if (!updateNavigation) return;
    // Bug root cause: the draft-promotion report was originally installed only in the narrow-screen Shell, and a wide screen would keep the old task navigation position forever.
    void updateNavigation(workspaceKey, activeTaskId ?? undefined).catch((error: unknown) => {
      logger.warn("[WebRemoteControlTaskViewReporter] Failed to sync the navigation position", {
        workspaceKey,
        activeTaskId,
        error,
      });
    });
  }, [activeTaskId, workspaceKey, updateNavigation]);

  useEffect(() => {
    const initialReporter = committed.current.updateView;
    if (!initialReporter) return;
    let lastReported: string | null | undefined;
    const publish = (view: WebRemoteControlMobileTaskView | null) => {
      const key = view
        ? JSON.stringify([view.workspaceIdentity?.trim() || view.workspacePath, view.taskId])
        : null;
      if (lastReported === key) return;
      lastReported = key;
      void (committed.current.updateView ?? initialReporter)(view).catch((error: unknown) => {
        if (lastReported === key) lastReported = undefined;
        logger.warn("[WebRemoteControlTaskViewReporter] Failed to sync the view state", { view, error });
      });
    };
    const sync = () =>
      publish(document.visibilityState === "visible" ? committed.current.view : null);
    const hide = () => publish(null);
    // Bug root cause: being mounted and an activeTaskId do not mean the user sees the chat; Home, overlays and the background must explicitly cancel viewing.
    sync();
    document.addEventListener("visibilitychange", sync);
    // freeze/resume is not necessarily accompanied by visibilitychange; on resume re-read the actual visible address, and do not replay the old report.
    document.addEventListener("freeze", hide);
    document.addEventListener("resume", sync);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      document.removeEventListener("freeze", hide);
      document.removeEventListener("resume", sync);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", sync);
      hide();
    };
    // A callback changing reference is not a view; only changes of the actually displayed target and capability rebuild the subscription, to avoid erasing manual unread.
  }, [viewKey, hasViewReporter]);
  return null;
}
