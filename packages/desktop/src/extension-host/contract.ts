import type { UtilityProcess } from "electron";

// Public contract of the extension-host module (docs/plugins/extension-host.md sections 4 and 12.1).
// The extension process itself (index.ts) is loaded only via utilityProcess.fork and is not imported by other modules;
// Main interacts with it only through the supervisor. Cross-process message shapes are defined in extension-host-protocol.

/**
 * Network egress for the settings page (docs/plugins/extension-host.md sections 12.1 and 18.1 H3): HTTP proxy, No Proxy, custom CA path.
 * The owner is the settings file (AppSettings' httpProxy, httpProxyNoProxy, httpProxyCaCertPath); the supervisor reads it once before each extension process start.
 */
export interface ExtensionHostNetworkSettings {
  httpProxy?: string;
  noProxy?: string;
  caCertPath?: string;
}

export interface ExtensionHostSupervisorDeps {
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
  /** Read the settings page network egress; by default, use only the allowlisted variables in Main's environment. */
  readNetworkSettings?: () => Promise<ExtensionHostNetworkSettings>;
}

export interface ExtensionHostSupervisor {
  /**
   * Register a Window Host. Wire it up after its window-ready arrives; the first ready Window Host launches the extension process.
   * Only one Window Host is wired at a time; after it exits, the next ready Window Host is wired.
   */
  trackWindowHost(host: UtilityProcess): void;
  /** App exit: send dispose; the extension's deactivate shares 1 second, and it is force-killed after 1.5 seconds. */
  dispose(): Promise<void>;
}
