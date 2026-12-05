import type { AcknowledgedWebRemoteControlRelayProtocolAdapter } from "@spark/client";
import {
  isWebRemoteControlBridgeableWorkspaceTarget,
  remoteHostIdFromWorkspaceIdentity,
  resolveWebRemoteControlInitialWorkspaceSelection,
  resolveWebRemoteControlWorkspaceKey,
  type WebRemoteControlWindowBootstrapResult,
} from "@spark/shared";

const WEB_REMOTE_CONTROL_BRIDGE_RECOVERY_RETRY_DELAYS_MS = [1_000, 2_000, 5_000] as const;

/** invalidation notices may be re-sent with heartbeats; only the raw adapter's first state transition may start a recovery. */
export function acceptWebRemoteControlBridgeInvalidation(
  protocol: AcknowledgedWebRemoteControlRelayProtocolAdapter | undefined,
  bridgeSessionId: string | undefined,
  reason: string,
): void {
  if (!protocol || protocol.getBridgeSessionId() !== bridgeSessionId || protocol.isDegraded())
    return;
  protocol.markDegraded(reason);
}

export function resolveWebRemoteControlRecoveryTarget(
  snapshot: WebRemoteControlWindowBootstrapResult,
  preferred?: { preferredWorkspaceKey?: string; preferredTaskId?: string },
):
  | (NonNullable<ReturnType<typeof resolveWebRemoteControlInitialWorkspaceSelection>> & {
      taskHostId?: string;
    })
  | null {
  // cold start once misused the hard recovery rule, so a stale navigation blocked a usable workspace from loading.
  // keep the original target only when explicitly recovering the current page; first load and full refresh reuse the initial selection rules.
  if (!preferred?.preferredWorkspaceKey)
    return resolveWebRemoteControlInitialWorkspaceSelection(snapshot);
  const view = {
    activeWorkspaceKey: preferred.preferredWorkspaceKey,
    activeTaskId: preferred.preferredTaskId,
  };
  const workspace = snapshot.workspaces.find(
    (target) => resolveWebRemoteControlWorkspaceKey(target) === view.activeWorkspaceKey,
  );
  if (workspace) {
    return {
      workspaceKey: view.activeWorkspaceKey,
      ...(view.activeTaskId ? { taskId: view.activeTaskId } : {}),
      canBridge: isWebRemoteControlBridgeableWorkspaceTarget(workspace),
    };
  }
  if (view.activeTaskId) {
    // a project opened independently on the phone is added to candidates only by the old bridge; releasing the attachment does not mean the task is gone.
    // re-validate the directory and session along the existing Host task navigation, without caching the old remoteSessionId and without jumping to default.
    return {
      workspaceKey: view.activeWorkspaceKey,
      taskId: view.activeTaskId,
      taskHostId: remoteHostIdFromWorkspaceIdentity(view.activeWorkspaceKey) ?? "local",
      canBridge: true,
    };
  }
  return resolveWebRemoteControlInitialWorkspaceSelection(snapshot);
}

export function getWebRemoteControlBridgeRecoveryRetryDelay(attempt: number): number | null {
  return WEB_REMOTE_CONTROL_BRIDGE_RECOVERY_RETRY_DELAYS_MS[attempt] ?? null;
}

/** the same recovery owner rebuilds bridges serially; a successful reconnect must wait for the old offline snapshot to settle before re-checking the target and resuming. */
export function createWebRemoteControlBridgeRecoveryRunner(
  recover: (reason: string) => Promise<void>,
) {
  let flight: Promise<void> | undefined;
  return async (reason: string, shouldRecoverAfterCurrent?: () => boolean): Promise<void> => {
    if (flight) {
      await flight;
      if (!shouldRecoverAfterCurrent) return;
    }
    if (shouldRecoverAfterCurrent && !shouldRecoverAfterCurrent()) return;
    if (!flight) {
      // register the flight before calling recover, so markDegraded's synchronous callback does not re-enter recovery.
      const next = Promise.resolve()
        .then(() => recover(reason))
        .finally(() => {
          if (flight === next) flight = undefined;
        });
      flight = next;
    }
    await flight;
  };
}
