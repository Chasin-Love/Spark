// sidePaneTerminalSessionRegistry - the module-level singleton that keeps side pane terminal sessions alive across workspaces.
//
// If xterm, the PTY and the subscriptions were held by the TerminalSession component, the unmount triggered by switching workspace
// would close the process and lose history. With the module-level registry holding these resources, the component is responsible only for mounting and display,
// letting terminal sessions stay alive across workspace switches.
//
// Fix approach (symmetric with the bottom-side idea, but different in form):
//   Move the **ownership** of the side pane terminal's xterm instance + PTY association **up to this module-level singleton**,
//   detached from the TerminalSession component effect lifecycle. Any unmount/remount of the component does not touch xterm/PTY,
//   and on remount just fetch the entry back by persistentKey(=tab.id) and physically move hostEl back into the container.
//
// Does not share sessions with the bottom terminal.
// Only SidePaneTerminalPane connects via TerminalSession's persistentKey prop; the bottom side does not pass persistentKey,
// and takes TerminalSession's original effect path, completely unrelated to the registry.

import type { FitAddon } from "@xterm/addon-fit";
import type { ITheme, Terminal as XTerm } from "@xterm/xterm";
import type { ITerminalService } from "@spark/services";
import type { IDisposable } from "@spark/rpc";
import { uiMemoryDiagnosticsRegistry } from "@/lib/memoryDiagnostics.js";

/** The connection binding of the same PTY stays resident with the keep-alive entry, and a proxy generation change does not recreate the terminal. */
export function createSidePaneTerminalConnection(options: {
  id: string;
  service: ITerminalService;
  onData: (data: string) => void;
  onExit: (exitCode: number) => void;
}) {
  let binding: { service: ITerminalService } | undefined;
  let subscriptions: IDisposable[] = [];
  let disposed = false;
  const clearSubscriptions = () => {
    for (const subscription of subscriptions.splice(0)) subscription.dispose();
  };
  const rebind = (service: ITerminalService) => {
    if (disposed || binding?.service === service) return;
    // A phone bridge generation change releases the old RPC. First revoke the old callback's generation identity, then unbind, to prevent late output from leaking in.
    binding = undefined;
    clearSubscriptions();
    const current = { service };
    binding = current;
    subscriptions = [
      service.onDynamicData(options.id)((data) => {
        if (binding === current) options.onData(data);
      }),
      service.onDynamicExit(options.id)((exitCode) => {
        if (binding === current) options.onExit(exitCode);
      }),
    ];
  };
  rebind(options.service);
  return {
    rebind,
    write(data: string): Promise<void> {
      return binding?.service.write({ id: options.id, data }) ?? Promise.resolve();
    },
    dispose(): Promise<void> {
      if (disposed) return Promise.resolve();
      disposed = true;
      const current = binding;
      binding = undefined;
      clearSubscriptions();
      return current?.service.dispose({ id: options.id }) ?? Promise.resolve();
    },
  };
}

/**
 * The resident resources of one side pane terminal session.
 *
 * - term/fitAddon: the xterm instance (including scrollback history) + the fit addon, reusing the same instance across workspaces.
 * - terminalId: the PTY id allocated by terminalService (a root-level shared service; local workspaces share baseServices).
 * - hostEl: the resident container that term.open uses. It physically moves between stashDiv (hidden stash) and the actual render container,
 *           the xterm DOM subtree moves along with it, and the term instance and scrollback are unchanged.
 * - dispose: the real reclaim (called when closing the tab) - kill the PTY + destroy xterm + release subscriptions. Injected by the TerminalSession creator,
 *            and the registry itself does not depend on terminalService (the service goes through dependency injection, not hardcoded here).
 */
export interface SidePaneTerminalSessionEntry {
  key: string;
  term: XTerm;
  fitAddon: FitAddon;
  terminalId: string;
  /** Holds the current connection after PTY creation completes; input, subscriptions and closing do not capture the service proxy of an old React effect. */
  connection?: ReturnType<typeof createSidePaneTerminalConnection>;
  cwd: string;
  /**
   * The workspaceKey this terminal belongs to (= workspaceIdentity?.trim() || workspacePath).
   * Used only for batch reclaim by workspaceKey when a workspace tab is really closed (symmetric with the bottom openWorkspaceKeys reclaim).
   * Switching workspace does not trigger a reclaim; it is reclaimed only when that workspace is removed from openWorkspaceKeys.
   */
  workspaceKey: string;
  /** Reuses the existing client namespace, to distinguish same-named local directories on different devices a phone connects to. */
  clientNamespace: string;
  terminalOwnerId?: string;
  hostEl: HTMLDivElement;
  /**
   * The terminal profile theme (the colors of the user's terminal config) returned by terminalService.create().
   * Bug background: the original implementation wrote only the component-local terminalProfileThemeRef, and the ref was destroyed after the component unmounted;
   * on remount the new component's ref was reset to undefined, and the reused observer merged a base theme with undefined, dropping the profile theme.
   * Ownership moves up to the entry, so the profile theme has the same resident owner as the term/PTY, and is not lost when reused across component lifecycles.
   */
  profileTheme?: ITheme;
  /** Real dispose: kill the PTY + destroy xterm + release subscriptions + remove hostEl. Injected by the creator (the TerminalSession persistentKey path). */
  dispose: () => void;
}

// Module-level state: resident across workspaces and across React component trees.
const sessions = new Map<string, SidePaneTerminalSessionEntry>();
// Memory diagnostic counter: the number of resident xterm instances has no upper bound, so log first.
uiMemoryDiagnosticsRegistry.register("xterm", () => ({ sessions: sessions.size }));

// Hidden stash container: holds the detached hostEl, to avoid destroying the xterm DOM along with it when React unmounts the render container.
let stashDiv: HTMLDivElement | null = null;

function getStashDiv(): HTMLDivElement | null {
  // Compatibility: SSR/web test environments may have no document.
  if (typeof document === "undefined") return null;
  if (!stashDiv) {
    stashDiv = document.createElement("div");
    stashDiv.style.display = "none";
    stashDiv.setAttribute("data-side-pane-terminal-stash", "");
    document.body.appendChild(stashDiv);
  }
  return stashDiv;
}

function releaseEntry(key: string): void {
  const entry = sessions.get(key);
  if (!entry) return;
  sessions.delete(key);
  try {
    entry.dispose();
  } catch (error) {
    // Bug note: dispose internally kills the PTY/destroys xterm and in theory should not throw; but even if it throws it must not block the tab-closing flow,
    // otherwise a single terminal release exception would stall a whole batch close (close others/all). Swallow it and log, symmetric with the bottom side's fault tolerance.
    // Risk: the PTY may remain, and terminalService disposeAll reclaims it as a fallback when the host exits.
    if (typeof console !== "undefined") {
      // eslint-disable-next-line no-console
      console.warn("[sidePaneTerminalSessionRegistry] release dispose failed", error);
    }
  }
  entry.hostEl.remove();
}

/**
 * The side pane terminal session module-level singleton.
 *
 * xterm and the PTY are created and registered by TerminalSession; the entry holds the injected connection binding.
 * The registry is responsible for storage/retrieval, DOM moves and reclaim, and does not create platform services or choose a workspace's execution target.
 */
export const sidePaneTerminalSessionRegistry = {
  has(key: string): boolean {
    return sessions.has(key);
  },

  get(
    key: string,
    scope?: { workspaceKey: string; clientNamespace: string },
  ): SidePaneTerminalSessionEntry | undefined {
    const entry = sessions.get(key);
    if (
      scope &&
      (entry?.workspaceKey !== scope.workspaceKey ||
        entry.clientNamespace !== scope.clientNamespace)
    ) {
      return undefined;
    }
    return entry;
  },

  /** After the TerminalSession persistentKey path creates resources for the first time, store the entry into the registry as resident. */
  register(key: string, entry: SidePaneTerminalSessionEntry): void {
    sessions.set(key, entry);
  },

  /**
   * Physically move entry.hostEl into the host container (attach).
   * The xterm .xterm DOM subtree moves along with hostEl, and the term instance is unchanged; after the move the caller is responsible for fitAddon.fit() to restore the size.
   */
  attachDom(key: string, host: HTMLElement): void {
    const entry = sessions.get(key);
    if (!entry) return;
    if (entry.hostEl.parentElement === host) return;
    host.appendChild(entry.hostEl);
  },

  /**
   * Move entry.hostEl back to stashDiv (detach).
   * Called on component unmount - does not dispose term/PTY/subscriptions, and the resources stay in the registry for reuse on the next remount.
   */
  detachDom(key: string): void {
    const entry = sessions.get(key);
    if (!entry) return;
    const stash = getStashDiv();
    if (!stash) return;
    if (entry.hostEl.parentElement === stash) return;
    stash.appendChild(entry.hostEl);
  },

  /** Called when explicitly closing a side pane terminal tab: real dispose (kill the PTY + destroy xterm + release subscriptions). */
  release(key: string): void {
    releaseEntry(key);
  },

  /**
   * Batch reclaim (filtered by workspaceKey when a workspace tab is closed).
   * Symmetric with the openWorkspaceKeys reclaim logic of the bottom Terminal.tsx.
   */
  releaseByPredicate(pred: (entry: SidePaneTerminalSessionEntry) => boolean): void {
    for (const [key, entry] of sessions) {
      if (pred(entry)) {
        releaseEntry(key);
      }
    }
  },

  /** Clean up the old xterm/id when the Host owner has ended; the owner of a same-page bridge generation change is unchanged, and keeps alive. */
  releaseStaleOwner(clientNamespace: string, terminalOwnerId: string | undefined): void {
    for (const [key, entry] of sessions) {
      if (entry.clientNamespace === clientNamespace && entry.terminalOwnerId !== terminalOwnerId) {
        releaseEntry(key);
      }
    }
  },

  /** Test only: clear all sessions and remove stashDiv. */
  clearForTest(): void {
    for (const key of Array.from(sessions.keys())) {
      releaseEntry(key);
    }
    sessions.clear();
    if (stashDiv && typeof document !== "undefined") {
      stashDiv.remove();
      stashDiv = null;
    }
  },
};
