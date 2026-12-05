// Desktop RPC stand-in for device navigation verification; reuses the real frame protocol, does not mock the UI or modify product modules.
import { createAcknowledgedWebRemoteControlRelayProtocol } from "@spark/client";
import * as contracts from "../../../../../../../services/src/index.ts";
import { ChannelServer, Event } from "../../../../../../../rpc/src/index.ts";

export function createDeviceSwitchDesktopBridge(
  socket,
  bridge,
  { locale, theme, responses = {}, events = {}, exposeChannels },
) {
  const adapter = createAcknowledgedWebRemoteControlRelayProtocol({
    bridgeSessionId: bridge.bridgeSessionId,
    bridgeGeneration: bridge.bridgeGeneration,
    sendFrame: (payload) => {
      socket.send(JSON.stringify({ type: "data", payload }));
      return true;
    },
  });
  const server = new ChannelServer(adapter.protocol, "device-switch-e2e");
  const replies = {
    [`${contracts.ISettingService.channelName}:get`]: {
      locale,
      theme,
      recentProjects: [],
      onboardingOccupation: "other",
    },
    [`${contracts.IOAuthService.channelName}:getProviders`]: [],
    [`${contracts.IOAuthService.channelName}:getActiveProvider`]: null,
    [`${contracts.IOAuthService.channelName}:restoreCachedSession`]: null,
    [`${contracts.IOAuthService.channelName}:restoreSession`]: null,
    [`${contracts.IOAuthService.channelName}:restoreCachedSessionState`]: { status: "signed-out" },
  };
  const channels = new Map();
  for (const value of Object.values(contracts)) {
    if (!value || typeof value !== "object" || typeof value.channelName !== "string") continue;
    const channel = value.channelName;
    channels.set(channel, {
      listen: (_ctx, event) => events[`${channel}:${event}`] ?? Event.None,
      call: async (_ctx, command, args) => {
        const key = `${channel}:${command}`;
        if (Object.hasOwn(responses, key)) {
          const response = responses[key];
          return typeof response === "function" ? response(...(args ?? [])) : response;
        }
        if (Object.hasOwn(replies, key)) return replies[key];
        if (["initialize", "initializeWorkspace"].includes(command))
          return { available: false, workspaceKey: bridge.workspaceKey };
        if (
          [
            "listTasks",
            "listPinnedTaskIds",
            "listPinnedTasks",
            "listArchivedTasks",
            "list",
            "getProviders",
            "getMcpServers",
            "getCustomAgents",
            "getCommands",
            "getSkills",
            "getBuiltinCommands",
          ].includes(command)
        )
          return [];
        if (command === "listTaskList") return { items: [], total: 0, hasMore: false };
        // The project sidebar (shared by phone home and wide screens) reads the remote project directory; this case only verifies device switching, so it returns an empty directory.
        if (command === "readDirectory") return { hosts: [], entries: [] };
        if (command === "readTree") return { projects: [], tasks: [] };
        if (
          [
            "getTaskMeta",
            "getTaskSnapshot",
            "load",
            "getActiveProvider",
            "getSelection",
            "shouldOnboard",
          ].includes(command)
        )
          return null;
        if (command === "getView" || command === "refresh") return { revision: 0, providers: [] };
        if (command === "getWorkspaceSummary")
          return {
            workspacePath: bridge.workspacePath,
            isRepository: false,
            isGitAvailable: false,
            autoRefreshWatchPaths: [],
          };
        if (command === "getWorkspacePath") return bridge.workspacePath;
        if (command === "getDeviceId") return "e2e-desktop";
        if (command === "ensureDefaultProject")
          return { path: bridge.workspacePath, created: false };
        if (
          [
            "update",
            "send",
            "track",
            "report",
            "releaseWorkspacePreparation",
            "watch",
            "disposeAll",
          ].includes(command)
        )
          return undefined;
        // Non-navigation initialization is still explicitly rejected, so a missing desktop response is not disguised as a test success.
        throw new Error(`Device switch fixture does not implement ${key}`);
      },
    });
  }
  // Service-boundary cases can reuse the same business stand-in, assembled through the real Host attachment; other cases keep their original behavior.
  if (exposeChannels) exposeChannels(server, channels);
  else for (const [name, channel] of channels) server.registerChannel(name, channel);
  return {
    acceptPayload: (payload) => adapter.acceptPayload(payload),
    onDegraded: adapter.onDegraded,
    dispose: () => {
      server.dispose();
      adapter.dispose();
    },
  };
}
