import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type {
  DockerContainerInfo,
  RemoteAssetInstallMode,
  RemoteTarget,
  SSHConfigAliasOption,
  WSLDistro,
} from "@spark/shared";
import { DEFAULT_REMOTE_ASSET_INSTALL_MODE } from "@spark/shared";
import { usePlatform } from "@/hooks/usePlatform.js";
import {
  loadRemoteConnectionDockerOptions,
  resolveDockerContainerSelectionAfterRefresh,
} from "@/lib/remoteConnectionDockerOptions.js";

type RemoteKind = RemoteTarget["kind"];
export type SSHAuthMethod = "password" | "privateKey";

export function buildAvailableKinds(options: {
  isWindowsDesktop: boolean;
  isLocalDevelopmentRuntime: boolean;
}): RemoteKind[] {
  const kinds: RemoteKind[] = ["ssh"];
  // Bugfix: Server remote is currently only a local development capability. It used to be put into the selectable list unconditionally,
  // so a production-mode build would also expose an entry that is not publicly available.
  if (options.isLocalDevelopmentRuntime) {
    kinds.push("server");
  }
  // Bugfix: in the remote connection entry, WSL and SSH both belong to host-type connections.
  // On Windows WSL is put first and then Docker, so WSL is not separated from SSH by Docker and made to look far from SSH on the selection page.
  if (options.isWindowsDesktop) {
    kinds.push("wsl");
  }
  // The Docker entry used to depend entirely on the pre-probe result to decide whether to show it.
  // When the probe capability is temporarily unavailable, or the user has not yet switched to Docker, the entry would simply disappear,
  // and the user would not even know Docker connections are supported here. It is now always shown, and the probe result is lazy-loaded after switching.
  kinds.push("docker");
  return kinds;
}

export function useRemoteConnectionForm({
  open,
  isWindowsDesktop,
  preferredKind,
  preferredWslDistro,
  savedSshConfigAlias,
  preserveDraftOnOpen = false,
  discoverAll = false,
}: {
  open: boolean;
  isWindowsDesktop: boolean;
  preferredKind?: RemoteKind;
  preferredWslDistro?: string;
  /** When editing an existing connection, keep the historical alias and allow the user to clear it explicitly. */
  savedSshConfigAlias?: string;
  preserveDraftOnOpen?: boolean;
  discoverAll?: boolean;
}) {
  const platform = usePlatform();
  const [kind, setKind] = useState<RemoteKind>("ssh");
  const [host, setHostState] = useState("");
  const [port, setPortState] = useState("22");
  const [username, setUsernameState] = useState("");
  const [sshAuthMethod, setSshAuthMethod] = useState<SSHAuthMethod>("password");
  const [assetInstallMode, setAssetInstallMode] = useState<RemoteAssetInstallMode>(
    DEFAULT_REMOTE_ASSET_INSTALL_MODE,
  );
  const [password, setPassword] = useState("");
  const [privateKeyPath, setPrivateKeyPathState] = useState("");
  const [privateKeyPassphrase, setPrivateKeyPassphrase] = useState("");
  const [wslDistro, setWslDistro] = useState("");
  const [wslUser, setWslUser] = useState("");
  const [dockerContainer, setDockerContainer] = useState("");
  const [manualDockerContainer, setManualDockerContainer] = useState("");
  const [serverUrl, setServerUrl] = useState("");
  const [serverName, setServerName] = useState("");
  const [serverToken, setServerToken] = useState("");
  const [serverWorkspacePath, setServerWorkspacePath] = useState("");
  const [sshConfigAliases, setSshConfigAliases] = useState<SSHConfigAliasOption[]>([]);
  const [sshConfigAliasesLoading, setSshConfigAliasesLoading] = useState(false);
  const [sshConfigAliasesLoaded, setSshConfigAliasesLoaded] = useState(false);
  const [sshConfigAliasesError, setSshConfigAliasesError] = useState("");
  const [selectedSshConfigAlias, setSelectedSshConfigAlias] = useState<string | null>(null);
  const [dockerAvailable, setDockerAvailable] = useState<boolean | null>(null);
  const [wslDistros, setWslDistros] = useState<WSLDistro[]>([]);
  const [dockerContainers, setDockerContainers] = useState<DockerContainerInfo[]>([]);
  const [wslOptionsLoading, setWslOptionsLoading] = useState(false);
  const [wslOptionsLoaded, setWslOptionsLoaded] = useState(false);
  const [wslOptionsError, setWslOptionsError] = useState("");
  const [dockerOptionsLoading, setDockerOptionsLoading] = useState(false);
  const [dockerOptionsLoaded, setDockerOptionsLoaded] = useState(false);
  const [dockerOptionsError, setDockerOptionsError] = useState("");
  const applyingSshAliasRef = useRef(false);
  const dockerOptionsActiveLoadIdRef = useRef(0);
  const dockerOptionsInFlightLoadIdRef = useRef<number | null>(null);
  const isLocalDevelopmentRuntime =
    platform.isLocalDevelopmentRuntime === true || import.meta.env.DEV === true;

  const availableKinds = useMemo(
    () => buildAvailableKinds({ isWindowsDesktop, isLocalDevelopmentRuntime }),
    [isLocalDevelopmentRuntime, isWindowsDesktop],
  );

  const resetAssetInstallModeForNewFlow = useEffectEvent(() => {
    // Opening does not necessarily mean creating a new one: restoring after collapse must keep the current route's download choice.
    if (!preserveDraftOnOpen) setAssetInstallMode(DEFAULT_REMOTE_ASSET_INSTALL_MODE);
  });

  useEffect(() => {
    if (availableKinds.includes(kind)) {
      return;
    }

    setKind(availableKinds[0] ?? "ssh");
  }, [availableKinds, kind]);

  useEffect(() => {
    dockerOptionsActiveLoadIdRef.current += 1;
    dockerOptionsInFlightLoadIdRef.current = null;

    if (!open) {
      return;
    }

    // Product decision: the resource download method belongs only to the current SSH route, and no longer forms a global or "last choice" preference.
    // The dialog stays mounted, and only a new flow restores the defaults; after collapsing, the same route keeps using the current choice.
    resetAssetInstallModeForNewFlow();
    setSshConfigAliasesLoading(false);
    setSshConfigAliasesLoaded(false);
    setSshConfigAliasesError("");
    if (!preserveDraftOnOpen) setSelectedSshConfigAlias(null);
    setWslOptionsLoaded(false);
    setWslOptionsLoading(false);
    setWslOptionsError("");
    setWslDistros([]);
    setDockerAvailable(null);
    setDockerOptionsLoaded(false);
    setDockerOptionsLoading(false);
    setDockerOptionsError("");
    setDockerContainers([]);
    if (!preserveDraftOnOpen && preferredKind && availableKinds.includes(preferredKind)) {
      setKind(preferredKind);
    }
    if (!preserveDraftOnOpen && preferredWslDistro !== undefined) {
      setWslDistro(preferredWslDistro);
    }
  }, [availableKinds, open, preferredKind, preferredWslDistro]);

  const refreshDockerContainers = useCallback(
    ({ clearContainersOnError = true }: { clearContainersOnError?: boolean } = {}) => {
      if (
        dockerOptionsInFlightLoadIdRef.current != null &&
        dockerOptionsInFlightLoadIdRef.current === dockerOptionsActiveLoadIdRef.current
      ) {
        return;
      }

      const loadId = dockerOptionsActiveLoadIdRef.current + 1;
      dockerOptionsActiveLoadIdRef.current = loadId;
      dockerOptionsInFlightLoadIdRef.current = loadId;
      setDockerOptionsLoading(true);
      setDockerOptionsError("");

      void (async () => {
        const result = await loadRemoteConnectionDockerOptions(platform);
        if (dockerOptionsActiveLoadIdRef.current !== loadId) {
          return;
        }

        setDockerAvailable(result.dockerAvailable);
        setDockerOptionsLoaded(true);
        setDockerOptionsError(result.error);

        if (!result.error) {
          setDockerContainers(result.dockerContainers);
          // After a dropdown refresh the old container may have stopped. It used to update only the list without clearing the selected value,
          // so the trigger would still show a container that no longer exists; after a successful refresh the selected value must be constrained by the latest running list.
          setDockerContainer((currentContainer) =>
            resolveDockerContainerSelectionAfterRefresh({
              currentContainer,
              dockerContainers: result.dockerContainers,
            }),
          );
          return;
        }

        if (clearContainersOnError) {
          setDockerContainers(result.dockerContainers);
        }
      })().finally(() => {
        if (dockerOptionsInFlightLoadIdRef.current === loadId) {
          dockerOptionsInFlightLoadIdRef.current = null;
        }
        if (dockerOptionsActiveLoadIdRef.current === loadId) {
          setDockerOptionsLoading(false);
        }
      });
    },
    [platform],
  );

  useEffect(() => {
    if (!open || (!discoverAll && kind !== "ssh") || sshConfigAliasesLoaded) {
      return;
    }

    let cancelled = false;
    setSshConfigAliasesLoading(true);
    setSshConfigAliasesError("");

    void (async () => {
      try {
        const aliases = await platform.listSSHConfigAliases();
        if (cancelled) {
          return;
        }

        setSshConfigAliases(aliases);
        setSshConfigAliasesLoaded(true);
      } catch (runtimeError) {
        if (cancelled) {
          return;
        }

        setSshConfigAliases([]);
        setSshConfigAliasesLoaded(true);
        setSshConfigAliasesError(String(runtimeError));
      } finally {
        if (!cancelled) {
          setSshConfigAliasesLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [discoverAll, kind, open, platform, sshConfigAliasesLoaded]);

  useEffect(() => {
    if (
      !sshConfigAliasesLoaded ||
      Boolean(sshConfigAliasesError) ||
      !selectedSshConfigAlias ||
      selectedSshConfigAlias === savedSshConfigAlias
    ) {
      return;
    }

    if (sshConfigAliases.some((option) => option.alias === selectedSshConfigAlias)) {
      return;
    }

    setSelectedSshConfigAlias(null);
  }, [
    selectedSshConfigAlias,
    sshConfigAliases,
    savedSshConfigAlias,
    sshConfigAliasesLoaded,
    sshConfigAliasesError,
  ]);

  useEffect(() => {
    if (!open || (!discoverAll && kind !== "wsl") || !isWindowsDesktop || wslOptionsLoaded) {
      return;
    }

    let cancelled = false;
    setWslOptionsLoading(true);
    setWslOptionsError("");

    void (async () => {
      try {
        const nextWslDistros = await platform.listWSLDistros();
        if (cancelled) {
          return;
        }

        setWslDistros(nextWslDistros);
        setWslOptionsLoaded(true);
      } catch (runtimeError) {
        if (cancelled) {
          return;
        }

        setWslDistros([]);
        setWslOptionsLoaded(true);
        setWslOptionsError(String(runtimeError));
      } finally {
        if (!cancelled) {
          setWslOptionsLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [discoverAll, isWindowsDesktop, kind, open, platform, wslOptionsLoaded]);

  useEffect(() => {
    if (!open || (!discoverAll && kind !== "docker") || dockerOptionsLoaded) {
      return;
    }

    refreshDockerContainers({ clearContainersOnError: true });
  }, [discoverAll, dockerOptionsLoaded, kind, open, refreshDockerContainers]);

  useEffect(() => {
    return () => {
      if (!discoverAll) {
        // A refresh of the list may happen after the first discovery completes; the invalidation boundary must follow the type, not loaded.
        // Otherwise a late response of a manual refresh would still clear the container the user selected in the next form.
        dockerOptionsActiveLoadIdRef.current += 1;
        dockerOptionsInFlightLoadIdRef.current = null;
        setDockerOptionsLoading(false);
      }
    };
  }, [discoverAll, kind, open]);

  const clearCredentials = () => {
    setPassword("");
    setPrivateKeyPassphrase("");
  };
  const setHost = (value: string) => {
    // Credentials belong to the current target; changing the address, user or port must not carry the old target's secret into the new connection.
    if (value.trim() !== host.trim()) clearCredentials();
    if (!applyingSshAliasRef.current && selectedSshConfigAlias && value !== host) {
      setSelectedSshConfigAlias(null);
    }
    setHostState(value);
  };

  const setPort = (value: string) => {
    if (value !== port) clearCredentials();
    if (!applyingSshAliasRef.current && selectedSshConfigAlias && value !== port) {
      setSelectedSshConfigAlias(null);
    }
    setPortState(value);
  };

  const setUsername = (value: string) => {
    if (value.trim() !== username.trim()) clearCredentials();
    if (!applyingSshAliasRef.current && selectedSshConfigAlias && value !== username) {
      setSelectedSshConfigAlias(null);
    }
    setUsernameState(value);
  };

  const setPrivateKeyPath = (value: string) => {
    if (value !== privateKeyPath) setPrivateKeyPassphrase("");
    if (!applyingSshAliasRef.current && selectedSshConfigAlias && value !== privateKeyPath) {
      setSelectedSshConfigAlias(null);
    }
    setPrivateKeyPathState(value);
  };

  const applySshConfigAlias = (aliasOption: SSHConfigAliasOption) => {
    applyingSshAliasRef.current = true;
    try {
      setSelectedSshConfigAlias(aliasOption.alias);
      const nextHost = aliasOption.host?.trim() || aliasOption.alias;
      const nextPort =
        aliasOption.port != null && Number.isFinite(aliasOption.port)
          ? String(aliasOption.port)
          : "";
      const nextUsername = aliasOption.username?.trim() ?? "";
      const nextPrivateKeyPath = aliasOption.privateKeyPath?.trim() ?? "";

      // When switching alias it used to overwrite only the "fields with values", and missing fields would keep the previous alias/manually entered values.
      // It now overwrites everything: all SSH fields are rebuilt from the current alias, and missing values are uniformly emptied, to avoid state mixing.
      setHostState(nextHost);
      setPortState(nextPort);
      setUsernameState(nextUsername);
      setPassword("");
      setPrivateKeyPathState(nextPrivateKeyPath);
      setPrivateKeyPassphrase("");
      setSshAuthMethod(nextPrivateKeyPath ? "privateKey" : "password");
    } finally {
      applyingSshAliasRef.current = false;
    }
  };

  const clearSelectedSshConfigAlias = () => {
    setSelectedSshConfigAlias(null);
  };

  const resetDraft = () => {
    setKind("ssh");
    setHostState("");
    setPortState("22");
    setUsernameState("");
    setSshAuthMethod("password");
    setAssetInstallMode(DEFAULT_REMOTE_ASSET_INSTALL_MODE);
    setPassword("");
    setPrivateKeyPathState("");
    setPrivateKeyPassphrase("");
    setSelectedSshConfigAlias(null);
    setWslDistro("");
    setWslUser("");
    setDockerContainer("");
    setManualDockerContainer("");
    setServerUrl("");
    setServerName("");
    setServerToken("");
    setServerWorkspacePath("");
  };

  return {
    resetDraft,
    discoveryLoading: sshConfigAliasesLoading || wslOptionsLoading || dockerOptionsLoading,
    discoveryError: sshConfigAliasesError || wslOptionsError || dockerOptionsError,
    kind,
    host,
    port,
    username,
    sshAuthMethod,
    assetInstallMode,
    password,
    privateKeyPath,
    privateKeyPassphrase,
    wslDistro,
    wslUser,
    dockerContainer,
    manualDockerContainer,
    serverUrl,
    serverName,
    serverToken,
    serverWorkspacePath,
    sshConfigAliases,
    sshConfigAliasesLoading,
    sshConfigAliasesError,
    selectedSshConfigAlias,
    dockerAvailable,
    wslDistros,
    dockerContainers,
    availableKinds,
    setKind,
    setHost,
    setPort,
    setUsername,
    setSshAuthMethod,
    setAssetInstallMode,
    setPassword,
    setPrivateKeyPath,
    setPrivateKeyPassphrase,
    setWslDistro,
    setWslUser,
    setDockerContainer,
    setManualDockerContainer,
    setServerUrl,
    setServerName,
    setServerToken,
    setServerWorkspacePath,
    // Bugfix: the Docker container list is runtime data, and it used to be pulled only once when entering the Docker page.
    // Each time the dropdown opens it refreshes on demand through this callback, so the user does not see an expired container list.
    refreshDockerContainers: () => refreshDockerContainers({ clearContainersOnError: false }),
    applySshConfigAlias,
    clearSelectedSshConfigAlias,
    currentRuntimeOptionsLoading:
      kind === "wsl" ? wslOptionsLoading : kind === "docker" ? dockerOptionsLoading : false,
    currentRuntimeOptionsError:
      kind === "wsl" ? wslOptionsError : kind === "docker" ? dockerOptionsError : "",
  };
}
