import { MessagePortProtocol, ChannelClient } from "@spark/rpc";
import type { IServiceAccessor } from "@spark/services";
import { RemoteServiceAccess } from "./remoteServiceAccess.js";
import { isRendererProductionBuild } from "./rendererLoggingEnv.js";

function logMessagePortDebug(message: string): void {
  // In production builds the renderer connection log is not printed, avoiding synchronous console cost on window start and reconnect paths.
  if (isRendererProductionBuild()) {
    return;
  }
  console.log(message);
}

export interface MessagePortServiceConnection {
  services: IServiceAccessor;
  dispose: (reason?: Error) => void;
}

/**
 * Creates a MessagePort service connection with an explicit lifecycle.
 *
 * When a scoped remote session changes generation, both the ChannelClient and the underlying port must be released,
 * or pending RPCs on the old attachment cannot settle and keep occupying upper-layer dedup state.
 */
export function createMessagePortServiceConnection(
  port: MessagePort,
  options: {
    sourceServerManagementService?: boolean;
    deviceSyncStateService?: boolean;
    extensionsService?: boolean;
    managedWorktreeService?: boolean;
  } = {},
): MessagePortServiceConnection {
  logMessagePortDebug("[messageport] creating protocol and client...");
  const protocol = new MessagePortProtocol(port);
  const client = new ChannelClient(protocol);
  client.onDidInitialize(() => {
    logMessagePortDebug("[messageport] ChannelClient received Initialize from server");
  });
  logMessagePortDebug("[messageport] client created, waiting for Initialize...");

  const services = new RemoteServiceAccess(client, options);
  let disposed = false;
  return {
    services,
    dispose: (reason?: Error) => {
      if (disposed) {
        return;
      }
      disposed = true;
      client.dispose(reason);
      protocol.disconnect();
    },
  };
}

/**
 * Connects to a service over MessagePort.
 *
 * In Desktop mode the utilityProcess (or the main process's remote proxy) exposes a ChannelServer
 * over MessagePort, and the renderer uses this function to build the ChannelClient connection.
 */
export function connectViaMessagePort(
  port: MessagePort,
  options: {
    sourceServerManagementService?: boolean;
    deviceSyncStateService?: boolean;
    extensionsService?: boolean;
    managedWorktreeService?: boolean;
  } = {},
): IServiceAccessor {
  return createMessagePortServiceConnection(port, options).services;
}
