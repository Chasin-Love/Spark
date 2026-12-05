import { useCallback, useEffect, useMemo } from "react";
import type { ICommandsService } from "@spark/services";
import { useCommandsStore } from "@/store/commandsStore.js";
import type {
  CommandAgentSource,
  CommandConfig,
  CommandCreateParams,
  CommandDeleteParams,
  CommandSetEnabledParams,
  CommandUpdateParams,
} from "@spark/shared";

interface UseCommandsOptions {
  // service used to be taken implicitly from useServices(), while workspacePath is passed in by the caller according to the Scope target,
  // so B's path would be sent to A's remote host. It is now required, resolved by the caller according to the target and injected.
  commandsService: ICommandsService;
  workspacePath?: string;
  workspaceIdentity?: string;
  /** The authority of the remote "user"; two devices on the same home are told apart only by it. */
  cacheAuthorityKey?: string;
  enabled?: boolean;
}

export function useCommands(options: UseCommandsOptions) {
  const {
    commandsService,
    workspacePath,
    workspaceIdentity,
    cacheAuthorityKey,
    enabled = true,
  } = options;

  const commands = useCommandsStore((state) => state.commands);
  const userCommands = useCommandsStore((state) => state.userCommands);
  const pluginCommands = useCommandsStore((state) => state.pluginCommands);
  const capability = useCommandsStore((state) => state.capability);
  const loading = useCommandsStore((state) => state.loading);
  const error = useCommandsStore((state) => state.error);
  const operatingCommandId = useCommandsStore((state) => state.operatingCommandId);
  const loadedWorkspacePath = useCommandsStore((state) => state.loadedWorkspacePath);
  const loadedWorkspaceIdentity = useCommandsStore((state) => state.loadedWorkspaceIdentity);
  const loadedAuthorityKey = useCommandsStore((state) => state.loadedAuthorityKey);
  // commandsStore is a singleton, and Scope can switch target on the same page. While the projection is not yet aligned with the current target,
  // the previous host's commands must not be handed to the caller to render: the filePath of those rows belongs to another host, and once
  // deleted/toggled they would execute with the old path on the current target's host. Two remote "users" on the same home
  // have the same path and no identity, so authority must be compared as well.
  const projectionMatchesTarget =
    (loadedAuthorityKey ?? "") === (cacheAuthorityKey?.trim() || "") &&
    (loadedWorkspaceIdentity?.trim() || loadedWorkspacePath || "") ===
      (workspaceIdentity?.trim() || workspacePath || "");
  const initialize = useCommandsStore((state) => state.initialize);
  const refreshStore = useCommandsStore((state) => state.refresh);
  const createStore = useCommandsStore((state) => state.createCommand);
  const updateStore = useCommandsStore((state) => state.updateCommand);
  const deleteStore = useCommandsStore((state) => state.deleteCommand);
  const toggleStore = useCommandsStore((state) => state.toggleCommand);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    void initialize(workspacePath, commandsService, workspaceIdentity, cacheAuthorityKey);
  }, [enabled, workspacePath, workspaceIdentity, cacheAuthorityKey, commandsService, initialize]);

  const refresh = useCallback(() => refreshStore(commandsService), [commandsService, refreshStore]);

  const createCommand = useCallback(
    (
      config: CommandConfig,
      agentSource?: CommandAgentSource,
      params?: Omit<CommandCreateParams, "config" | "agentSource">,
    ) => createStore({ agentSource, config, ...params }, commandsService),
    [commandsService, createStore],
  );

  const updateCommand = useCallback(
    (params: CommandUpdateParams) => updateStore(params, commandsService),
    [commandsService, updateStore],
  );

  const deleteCommand = useCallback(
    (params: CommandDeleteParams) => deleteStore(params, commandsService),
    [commandsService, deleteStore],
  );

  const toggleCommand = useCallback(
    (params: CommandSetEnabledParams) => toggleStore(params, commandsService),
    [commandsService, toggleStore],
  );

  return useMemo(
    () => ({
      commands,
      userCommands,
      pluginCommands,
      capability,
      loading,
      error,
      operatingCommandId,
      projectionMatchesTarget,
      refresh,
      createCommand,
      updateCommand,
      deleteCommand,
      toggleCommand,
    }),
    [
      commands,
      userCommands,
      pluginCommands,
      capability,
      loading,
      error,
      operatingCommandId,
      projectionMatchesTarget,
      refresh,
      createCommand,
      updateCommand,
      deleteCommand,
      toggleCommand,
    ],
  );
}
