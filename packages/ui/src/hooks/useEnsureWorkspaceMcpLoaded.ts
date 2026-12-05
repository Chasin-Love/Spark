import { useEffect } from "react";
import { useServices } from "@/hooks/useServices.js";
import { useMcpStore } from "@/store/mcpStore.js";

export function useEnsureWorkspaceMcpLoaded(
  workspaceAbsPath: string,
  workspaceIdentity: string | undefined,
  rpcReady: boolean,
) {
  const services = useServices();

  // Fix note: this used to set the current tab's mcpSyncService as the store's global catalog service, and when the settings page Scope
  // selected another device, writes still landed on the device of the current tab. The catalog service is now bound together with the target through
  // ensureLoadedForWorkspace, and there is no global service any more.
  useEffect(() => {
    if (!rpcReady) {
      // When a remote tab is restored the App first gets a disconnected proxy; if it immediately
      // read the MCP catalog, the store would only swallow the disconnect error and would not respect the workspace
      // RPC isolation boundary. Wait until the real services are registered before running, with no caching and no replay across transports.
      return;
    }
    void useMcpStore
      .getState()
      .ensureLoadedForWorkspace(workspaceAbsPath, services.mcpSyncService, workspaceIdentity);
  }, [rpcReady, services.mcpSyncService, workspaceAbsPath, workspaceIdentity]);
}
