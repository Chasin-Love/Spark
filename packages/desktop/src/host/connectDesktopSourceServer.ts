import type { IBotsService, ServiceCollection } from "@spark/services";
import type { DynamicWorkflowMode, WindowHostAttachmentScope } from "@spark/shared";
import {
  connectServerRemoteOverDuplex,
  type ServerRemoteConnection,
  type ServerRemoteDuplexConnectionOptions,
} from "./serverRemoteConnection.js";
import { createWindowTopicResourceRelay } from "./windowTopicResourceRelay.js";

/** Desktop-private rechecks and settings initialization follow the physical Source connection and are re-established on every reconnect. */
export async function connectDesktopSourceServer(
  options: ServerRemoteDuplexConnectionOptions,
  deps: {
    connectServer?: typeof connectServerRemoteOverDuplex;
    resolveServices(scope: WindowHostAttachmentScope): ServiceCollection;
    getBots(): IBotsService | undefined;
    readDynamicWorkflowMode(): Promise<DynamicWorkflowMode | undefined>;
    onModeSyncError(error: unknown): void;
  },
): Promise<ServerRemoteConnection> {
  let connection: ServerRemoteConnection | undefined;
  const relay = createWindowTopicResourceRelay({
    getPeerAgentService: () => connection?.services.sparkAgentService,
    resolveServices: deps.resolveServices,
    getBots: deps.getBots,
  });
  try {
    connection = await (deps.connectServer ?? connectServerRemoteOverDuplex)({
      ...options,
      topicResourceChannel: relay.channel,
      onClose(event) {
        relay.dispose();
        options.onClose?.(event);
      },
    });
    // The old path pushed when the logical handle was first built; after the migration it must sync before each physical-connection generation is published,
    // otherwise the manager's automatic reconnect swaps services directly and Desktop's current user selection is lost.
    try {
      const mode = await deps.readDynamicWorkflowMode().catch(() => undefined);
      await connection.services.sparkAgentService.syncDynamicWorkflowUserMode(mode ? { mode } : {});
    } catch (error) {
      // Stay connectable when an old Source does not know this method, matching the existing workflow sync compatibility policy.
      deps.onModeSyncError(error);
    }
    const connected = connection;
    return {
      serverInfo: connected.serverInfo,
      services: connected.services,
      dispose() {
        relay.dispose();
        connected.dispose();
      },
    };
  } catch (error) {
    relay.dispose();
    connection?.dispose();
    throw error;
  }
}
