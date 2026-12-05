// macOS permission state of the Computer Use Helper. The state comes from the Helper's current runtime preflight,
// historical TCC rows take no part in the decision; for the display basis see isCuaPermissionTccGranted of cuaPermissionStatusStore.
//
// The refresh strategy **no longer polls on a timer** and is event-driven, pulling once at each of these three moments:
// - Mount (entering the settings page / first render of the composer entry);
// - The window regains focus (the user just came back after granting in macOS System Settings);
// - The caller explicitly refreshes (plugin toggle, Helper restart, authorization return recovery chain).
//
// The reason for removing polling: authorization state is a low-frequency event, and second-level polling not only loads the host RPC but also keeps the UI jittering:
// each query round has to reset fresh to false at the start, and the authorization button on the settings page would flip back and forth between "Open System Settings" and "Verifying...".
// The state itself lives in the in-process shared cache of lib/cuaPermissionStatusStore,
// the settings page and the composer entry read the same copy, and when re-entering the page the last authorization state is rendered first, no longer flashing up from "unknown".
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { CuaPermissionStatusQueryOptions, CuaPermissionStatusResult } from "@spark/services";
import {
  cuaPermissionStatusKey,
  fetchCuaPermissionStatus,
  getCuaPermissionStatusSnapshot,
  subscribeCuaPermissionStatus,
} from "@/lib/cuaPermissionStatusStore.js";
import { useOptionalServices } from "./useServices.js";

export function useCuaPermissionStatus(
  workspacePath: string | null,
  workspaceIdentity?: string,
): {
  status: CuaPermissionStatusResult | null;
  fresh: boolean;
  /** A stable flag for display: true once there is displayable content, and it does not fall back on every query. See the comment in the store. */
  settled: boolean;
  refresh: (options?: CuaPermissionStatusQueryOptions) => void;
} {
  const services = useOptionalServices();
  // cuaPermissionService is an optional field in main (a remote host has no CUA). When missing there is no query,
  // and the snapshot is always empty; the caller shows "Unknown" accordingly.
  const cuaPermissionService = services?.cuaPermissionService;
  const key =
    workspacePath && cuaPermissionService
      ? cuaPermissionStatusKey(workspacePath, workspaceIdentity)
      : null;

  const snapshot = useSyncExternalStore(
    subscribeCuaPermissionStatus,
    useCallback(() => getCuaPermissionStatusSnapshot(key), [key]),
  );

  const query = useCallback(
    (mode: "refresh" | "ensure", options?: CuaPermissionStatusQueryOptions): void => {
      if (!workspacePath || !cuaPermissionService) return;
      fetchCuaPermissionStatus({
        service: cuaPermissionService,
        workspacePath,
        mode,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        ...(options ? { options } : {}),
      });
    },
    [cuaPermissionService, workspaceIdentity, workspacePath],
  );

  const refresh = useCallback(
    (options?: CuaPermissionStatusQueryOptions): void => query("refresh", options),
    [query],
  );

  useEffect(() => {
    if (!workspacePath || !cuaPermissionService) return;
    // Pull once when entering the page. The settings page and the composer entry may mount one after the other, so ensure lets the latter join the former's in-flight query.
    query("ensure");
    // The user just came back after granting in macOS System Settings: the state may have changed, so a forced re-query is a must.
    const onFocus = (): void => query("refresh");
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [cuaPermissionService, query, workspacePath]);

  return {
    status: snapshot.status,
    fresh: snapshot.fresh,
    settled: snapshot.settled,
    refresh,
  };
}
