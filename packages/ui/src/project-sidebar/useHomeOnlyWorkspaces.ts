import { useCallback, useEffect, useRef, useState } from "react";
import type { WebRemoteControlWorkspaceTarget } from "@spark/shared";
import { getErrorMessage } from "@/lib/errorMessage.js";
import { logger } from "@/logger.js";
import type { WebRemoteControlWorkspaceSwitcherApi } from "@/root/types.js";

/**
 * home-only has no project contract, and workspace rows project only the desktop listWorkspaces and pushes; no polling, and no separate connection state is stored.
 * Both a push and a new request invalidate an in-flight old response, and a late list cannot overwrite newer connection facts.
 */
export function useHomeOnlyWorkspaces(switcher: WebRemoteControlWorkspaceSwitcherApi) {
  const [state, setState] = useState<{
    workspaces: WebRemoteControlWorkspaceTarget[] | null;
    error: string | null;
  }>({ workspaces: null, error: null });
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const request = ++generation.current;
    try {
      const result = await switcher.listWorkspaces();
      if (request === generation.current) setState({ workspaces: result.workspaces, error: null });
    } catch (cause) {
      if (request !== generation.current) return;
      const error = getErrorMessage(cause);
      logger.warn("[project-sidebar] Failed to read the home-only workspace list", { error });
      setState((current) => ({ ...current, error }));
    }
  }, [switcher]);
  useEffect(() => {
    void reload();
    const unsubscribe = switcher.onWorkspaceListUpdated?.((result) => {
      generation.current += 1;
      setState({ workspaces: result.workspaces, error: null });
    });
    return () => {
      generation.current += 1;
      unsubscribe?.();
    };
  }, [switcher, reload]);
  return { ...state, reload };
}
