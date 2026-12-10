import { createContext, useContext } from "react";
import type { RemoteTarget } from "@spark/shared";

/**
 * State and handlers the sidebar workspace actions menu needs. Provided by WorkspaceShellLayout; when no provider is
 * mounted (for example Settings), the menu renders nothing.
 */
export interface SidebarWorkspaceState {
  onOpenGit: () => void;
  readOnlyReason?: string;
  workspaceAbsPath: string;
  workspaceIdentity?: string;
  remoteTarget?: RemoteTarget;
}

export const SidebarWorkspaceContext =
  createContext<SidebarWorkspaceState | null>(null);

export function useSidebarWorkspace(): SidebarWorkspaceState | null {
  return useContext(SidebarWorkspaceContext);
}
