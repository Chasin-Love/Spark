import type {
  WebRemoteControlExternalWorkspaceBridge,
  WebRemoteControlMobileTaskView,
  WebRemoteControlMobileTaskViewUpdatePayload,
} from "@spark/shared";
import type { WebRemoteControlTerminalTransportState } from "#src/web-remote-control/contract.js";

/** keeps only the Reporter's current projection for transport recovery to re-assert; task read state is still committed by the desktop as sole writer. */
export function createWebRemoteControlTaskViewPublisher(
  send: (payload: WebRemoteControlMobileTaskViewUpdatePayload) => boolean,
) {
  let bridge: WebRemoteControlExternalWorkspaceBridge | undefined;
  let view: WebRemoteControlMobileTaskView | null = null;
  let epoch: string | undefined;
  let seq = 0;
  let dirty = false;
  const matches = (target: WebRemoteControlExternalWorkspaceBridge) =>
    bridge?.bridgeSessionId === target.bridgeSessionId &&
    bridge?.bridgeGeneration === target.bridgeGeneration;
  const flush = () => {
    if (!bridge || !epoch || !dirty) return;
    dirty = !send({
      forge_type: "mobile-task-view-update",
      epoch,
      seq: ++seq,
      bridgeSessionId: bridge.bridgeSessionId,
      ...(bridge.bridgeGeneration !== undefined
        ? { bridgeGeneration: bridge.bridgeGeneration }
        : {}),
      view,
    });
  };
  const request = (nextEpoch: string) => {
    if (epoch !== nextEpoch) seq = 0;
    epoch = nextEpoch;
    dirty = true;
    flush();
  };
  const disconnected = () => {
    epoch = undefined;
    dirty = true;
  };
  return {
    request,
    seed(nextEpoch: string | undefined) {
      // a pairing request may return before bootstrap; a late bootstrap must not roll the newer epoch back.
      if (!epoch && nextEpoch) request(nextEpoch);
    },
    disconnected,
    suspend() {
      // the lifecycle listener predates the React Reporter; it must be revoked before transport stops sending, not wait for later-installed listeners.
      view = null;
      dirty = true;
      flush();
    },
    transportStateChanged(
      next: WebRemoteControlTerminalTransportState,
      previous: WebRemoteControlTerminalTransportState,
    ) {
      if (next === "paired") {
        flush();
      } else if (next !== "suspended" && !(next === "reconnecting" && previous === "suspended")) {
        // suspension and original-socket probing do not change Main's epoch and must not reset seq; real auth/connect still needs a fresh declaration.
        disconnected();
      }
    },
    setBridge(next: WebRemoteControlExternalWorkspaceBridge) {
      if (matches(next)) return;
      bridge = next;
      // a new bridge's initial task is only a navigation intent; wait for the new Root's actually visible Reporter.
      view = null;
      dirty = true;
      flush();
    },
    update(
      source: WebRemoteControlExternalWorkspaceBridge,
      next: WebRemoteControlMobileTaskView | null,
    ) {
      // the old Root's unmount callback may fire after the new Root mounts; it must not clear the new bridge's visibility fact.
      if (!matches(source)) return;
      view = next;
      dirty = true;
      flush();
    },
    flush,
  };
}
