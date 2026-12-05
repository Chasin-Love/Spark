import type {
  WebRemoteControlExternalWorkspaceBridge,
  WebRemoteControlWorkspaceBridge,
} from "@spark/shared";
import {
  connectViaProtocol,
  type AcknowledgedWebRemoteControlRelayProtocolAdapter,
} from "@spark/client";
import {
  bindRemoteWorkspaceIdentity,
  bindRemoteWorkspacePath,
  getRemoteWorkspaceSession,
  registerRemoteWorkspaceSession,
  unregisterRemoteWorkspaceSession,
  type RemoteWorkspaceSession,
} from "@spark/ui/remote-workspace-session-store";

type WebRemoteControlBridgeWithRemoteSession =
  | WebRemoteControlExternalWorkspaceBridge
  | WebRemoteControlWorkspaceBridge;

export interface WebRemoteControlWorkspaceBridgeServiceRegistration {
  dispose: () => void;
}

export function replayWebRemoteControlWorkspaceBridgeFrames(params: {
  activeRelayProtocol?: AcknowledgedWebRemoteControlRelayProtocolAdapter;
  pendingRelayProtocol?: AcknowledgedWebRemoteControlRelayProtocolAdapter;
}): void {
  // before capability validation completes, the new bridge is still pending; replaying only active makes dropped-frame requests wait until degradation.
  // restore pending first, so a degraded old active does not block the new bridge; replays are still deduplicated and time-bounded by their own adapters.
  params.pendingRelayProtocol?.replayUnacknowledged();
  if (params.activeRelayProtocol?.isDegraded()) return;
  // a same-socket matched may also have lost only the last batch of data/ACK; replay along the original sequence with dedupe and the original 45-second deadline.
  params.activeRelayProtocol?.replayUnacknowledged();
}

/** attaches to the pending bridge's frame-receive path first; the caller publishes services only after capability validation. */
export async function connectWebRemoteControlWorkspaceBridgeServices(params: {
  relayProtocol: AcknowledgedWebRemoteControlRelayProtocolAdapter;
  windowProjectDirectory: boolean;
  activateTransport(): () => void;
  isCurrent(): boolean;
  signal?: AbortSignal;
}) {
  const superseded = () => new Error("Workspace bridge request was superseded.");
  if (params.signal?.aborted || !params.isCurrent()) {
    params.relayProtocol.dispose();
    throw superseded();
  }
  const releaseTransport = params.activateTransport();
  let interrupt!: (error: Error) => void;
  const interrupted = new Promise<never>((_, reject) => {
    interrupt = reject;
  });
  const onAbort = () => interrupt(superseded());
  params.signal?.addEventListener("abort", onAbort, { once: true });
  const degraded = params.relayProtocol.onDegraded(() =>
    interrupt(new Error("Workspace bridge degraded before directory readiness.")),
  );
  try {
    const services = connectViaProtocol(params.relayProtocol.protocol, {
      windowProjectDirectory: params.windowProjectDirectory,
      signal: params.relayProtocol.signal,
    });
    // the event listener has no ready reply. If RPC were awaited before attaching the receive path, the reply would land on the old bridge and wait forever.
    // a new navigation or connection termination cancels the wait too; a late reply must not resurrect the old service nor fall back to the Source directory.
    const capability = services.windowProjectDirectory
      ? services.windowProjectDirectory.changesService.getCapabilities().then((result) => {
          if (result?.version !== 1) throw new Error("window-project-directory.unsupported");
        })
      : Promise.resolve();
    await Promise.race([capability, interrupted]);
    if (!params.isCurrent() || params.signal?.aborted) throw superseded();
    return services;
  } catch (error) {
    releaseTransport();
    params.relayProtocol.dispose();
    throw error;
  } finally {
    params.signal?.removeEventListener("abort", onAbort);
    degraded.dispose();
  }
}

export function registerWebRemoteControlWorkspaceBridgeServices(params: {
  bridge: WebRemoteControlBridgeWithRemoteSession;
  services: RemoteWorkspaceSession["services"];
}): WebRemoteControlWorkspaceBridgeServiceRegistration {
  const { bridge, services } = params;
  if (bridge.kind !== "remote") {
    return { dispose: () => {} };
  }

  // Bugfix: the phone web relay's remote bridge was connected to host but never wrote into the remote session store.
  // that left hooks unable to resolve a session by workspaceIdentity, falling to the disconnected proxy and reporting SPARK_REMOTE_WORKSPACE_DISCONNECTED.
  registerRemoteWorkspaceSession({
    sessionId: bridge.remoteSessionId,
    services,
  });
  bindRemoteWorkspaceIdentity(bridge.workspaceIdentity, bridge.remoteSessionId);
  bindRemoteWorkspacePath(bridge.workspacePath, bridge.remoteSessionId);

  return {
    dispose: () => {
      // Bugfix: a phone hard recovery recreates the bridge for the same SSH session, and remoteSessionId may stay the same.
      // when the old bridge's dispose lands after the new bridge registers, cleanup must not key on sessionId alone, or it would delete the new services
      // and identity/path mappings, and hooks would then misjudge it as SPARK_REMOTE_WORKSPACE_DISCONNECTED.
      if (getRemoteWorkspaceSession(bridge.remoteSessionId)?.services !== services) {
        return;
      }
      unregisterRemoteWorkspaceSession(bridge.remoteSessionId);
    },
  };
}
