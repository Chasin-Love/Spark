import { useCallback } from "react";
import type { IServiceAccessor } from "@spark/services";
import { TerminalSession } from "@/terminal/TerminalSession.js";

export function SidePaneTerminalPane({
  services,
  sessionId,
  workspaceKey,
  cwd,
  isVisible,
  isWindowsDesktop = false,
  onOpenBrowserUrl,
}: {
  services: IServiceAccessor;
  /**
   * Keepalive: sessionId reuses tab.id (stable across workspaces) and doubles as TerminalSession's persistentKey.
   * xterm+PTY ownership goes into the sidePaneTerminalSessionRegistry module-level singleton,
   * component unmount only detaches, never disposes; remount reuses by key, and scrollback stays alive across workspaces.
   */
  sessionId: string;
  /**
   * The workspace identity isolation key (= workspaceIdentity?.trim() || workspacePath).
   * Written to registry entry.workspaceKey; PTYs are batch-reclaimed by it when a workspace tab closes.
   */
  workspaceKey?: string;
  cwd?: string;
  isVisible: boolean;
  isWindowsDesktop?: boolean;
  onOpenBrowserUrl: (url: string) => void;
}) {
  const handleShellLabelChange = useCallback(() => {
    // Business note: the outer tab of the side pane already carries the terminal title, so only a single shell instance is needed here,
    // and a second layer of terminal tab titles is no longer shown or synced, to avoid nested tabs.
  }, []);

  return (
    <section className="h-full min-h-0 overflow-hidden bg-background p-3">
      <TerminalSession
        sessionId={sessionId}
        persistentKey={sessionId}
        workspaceKey={workspaceKey}
        services={services}
        cwd={cwd}
        isVisible={isVisible}
        isWindowsDesktop={isWindowsDesktop}
        onShellLabelChange={handleShellLabelChange}
        onOpenBrowserUrl={onOpenBrowserUrl}
      />
    </section>
  );
}
