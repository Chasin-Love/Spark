import type { IHighspeedCardService, IServiceAccessor } from "@spark/services";
import type { RemoteTarget } from "@spark/shared";

/**
 * High-speed cards and off-peak tasks take effect only locally (product decision of 2026-10-21); a remote workspace must never route to the remote.
 *
 * Bug cause: since 3.16, a recognized Source's remote workspace uses remote services wholesale, and the remote contract has no
 * highspeed-card / off-peak-task channels. The pre-send await prepareTurn waited out the Host ChannelServer's
 * 1000ms unknown-channel timeout before continuing; the off-peak notification polling likewise timed out once every 30s.
 * Fix: the high-speed card injects a no-draw implementation, sending immediately via the ordinary model; off-peak tasks belong only to local projects and always take the local service.
 */
const remoteUnsupportedHighspeedCardService: IHighspeedCardService = {
  prepareTurn: async () => ({ kind: "fallback", reason: "unavailable", nextDrawAt: null }),
  getSnapshot: async () => ({ card: null, nextDrawAt: null, drawing: false }),
  invalidateCard: async () => false,
  // Remote does not support high-speed cards, but the shared SessionPane still queries attribution; a missing implementation throws synchronously at mount.
  getCurrentOwnerKey: async () => null,
  healthy: async () => {
    throw new Error("highspeed.remote-unsupported");
  },
};

function withLocalOnlyAccountServices(
  baseServices: IServiceAccessor,
  services: IServiceAccessor,
): IServiceAccessor {
  return {
    ...services,
    highspeedCardService: remoteUnsupportedHighspeedCardService,
    offPeakTaskService: baseServices.offPeakTaskService,
  };
}

export function buildRemoteWorkspaceSessionServices(
  baseServices: IServiceAccessor,
  remoteServices: IServiceAccessor,
): IServiceAccessor {
  return withLocalOnlyAccountServices(baseServices, {
    ...baseServices,
    fileService: remoteServices.fileService,
    // Root cause: missing this override would validate remote HTML against the local output root, judging legal files out of bounds.
    // File reads go through the executor; useGenUi's state and sandbox still take the desktop base services.
    genUiService: remoteServices.genUiService,
    mediaPreviewService: remoteServices.mediaPreviewService,
    gitService: remoteServices.gitService,
    gitCheckpointService: remoteServices.gitCheckpointService,
    systemService: remoteServices.systemService,
    terminalService: remoteServices.terminalService,
    // Remote attachments must be uploaded by the current workspace host with paths rewritten; keeping the local service would pass
    // desktop-machine absolute paths as-is to the CLI in SSH/WSL/Docker, making attachments unreadable.
    promptAttachmentTransferService: remoteServices.promptAttachmentTransferService,
    // MCP / plugin state checks go through sparkAgentService's control-plane app-server.
    // If an SSH remote kept the local base service, it would check remote MCP config in the local app-server,
    // whose PATH / cwd is not the remote environment, leaving `spawn npx ENOENT` shown even after sync.
    sparkAgentService: remoteServices.sparkAgentService,
    sparkTaskService: remoteServices.sparkTaskService,
    sparkSessionService: remoteServices.sparkSessionService,
    // Sharing uses local login/API, but Rows and files must bind the current remote connection scope.
    conversationShareService: remoteServices.conversationShareService,
    fileWatcherService: remoteServices.fileWatcherService,
    // Provider/Model facts belong to the target Environment; they must not fall back to local because merge expanded baseServices first.
    modelSelectionService: remoteServices.modelSelectionService,
    providerSettingsService: remoteServices.providerSettingsService,
    // SSH/Docker remote projects' skills/plugins/commands directories live on the remote filesystem.
    // This used to keep the local base services, scanning locally with the remote workspacePath, so project-level capabilities could not be read.
    skillsService: remoteServices.skillsService,
    // A remote skill sync's import must write to the SSH host's ~/.spark/skills.
    // Keeping the base service would show sync succeeded in the UI while actually writing the local ~/.spark/skills.
    skillSyncService: remoteServices.skillSyncService,
    // A remote MCP sync's import must write to the SSH host's ~/.spark/cli/config.json.
    // Like skillSyncService, this goes through the remote service, avoiding remote config written back to the local user directory.
    mcpSyncService: remoteServices.mcpSyncService,
    // A remote plugin sync writes to the SSH host's ~/.spark/plugins and plugins.dirs;
    // it must go through the remote service like skills/MCP, never the local base service.
    pluginSyncService: remoteServices.pluginSyncService,
    // Sub-agent / command / hook syncs write to the remote user directory, and likewise must not keep the local base service.
    userConfigSyncService: remoteServices.userConfigSyncService,
    pluginsService: remoteServices.pluginsService,
    // The settings page's plugin management, like pluginsService, must hit the remote (plugin directories live on the remote filesystem).
    pluginManagementService: remoteServices.pluginManagementService,
    commandsService: remoteServices.commandsService,
    // SSH/Docker workspaces' hooks declarations, trust state and pending reviews all live on the remote filesystem.
    // hooksService must override the local service in baseServices, or remote paths would scan the local filesystem
    // and remote pending-review Hooks could never be read.
    // hooks reads/writes (loadHooks/saveHooks) and grantWorkspaceHookTrust authorization must all hit the remote host.
    hooksService: remoteServices.hooksService,
  });
}

export function buildServerRemoteWorkspaceSessionServices(
  baseServices: IServiceAccessor,
  remoteServices: IServiceAccessor,
): IServiceAccessor {
  // A Server remote connects to a full running Spark server; workspace/runtime/model-provider
  // and such state defer to the server, and the local renderer keeps only window and UI shell state.
  return withLocalOnlyAccountServices(baseServices, remoteServices);
}

export function buildRemoteWorkspaceSessionServicesForRegistration(params: {
  baseServices: IServiceAccessor;
  remoteServices: IServiceAccessor;
  targetKind: RemoteTarget["kind"];
  sourceServerId?: string;
}): IServiceAccessor {
  // Bug root cause: a Source Server can be reached over SSH/WSL/Docker transport, and target.kind still describes
  // the line, not the service authority. Once the Host injects sourceServerId, the full remote service set must be used; only legacy attachments not yet
  // recognized as Source keep the desktop-attached mixed services.
  return params.targetKind === "server" || params.sourceServerId?.trim()
    ? buildServerRemoteWorkspaceSessionServices(params.baseServices, params.remoteServices)
    : buildRemoteWorkspaceSessionServices(params.baseServices, params.remoteServices);
}
