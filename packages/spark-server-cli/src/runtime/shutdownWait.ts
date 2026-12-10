import { SOURCE_SERVER_STOP_FAILED_ERROR_CODE } from "@spark/shared";
import { SERVER_STOP_WAIT_TIMEOUT_MS, type ServerStatus } from "../contracts.js";
import { isControlEndpointUnavailable, requestControl } from "../ipc/controlClient.js";
import { DataRootLock } from "./lock.js";
import type { ServerLayout } from "./paths.js";
import { readPersistedStatusDetailed } from "./statusSnapshot.js";
import { describeLockInspection } from "./uninstallGuard.js";

/**
 * stop-failed written by the state snapshot: after failing to stop Core, Supervisor keeps the lock and will not stop on its own.
 * the failure fact comes from the status file, not a control reply, so it does not borrow `ControlRequestError`;
 * `code` is still a public error code, read structurally by the CLI top level and passed verbatim to the desktop.
 */
class ServerStopFailedError extends Error {
  public readonly code = SOURCE_SERVER_STOP_FAILED_ERROR_CODE;

  public constructor(lastExitReason: string | null) {
    super(`Server stop failed${lastExitReason ? `: ${lastExitReason}` : ""}`);
    this.name = "ServerStopFailedError";
  }
}

/** whether the snapshot shows Supervisor finished stop settling; uninstalled is the stopped state inside the uninstall flow. */
export function isStoppedServerStatus(status: ServerStatus | null | undefined): boolean {
  return status?.state === "stopped" || status?.state === "uninstalled";
}

export async function waitForServerStopped(
  layout: ServerLayout,
  minUpdatedAt = 0,
  requireFreshSnapshot = false,
): Promise<void> {
  // Bug cause: the old 6-second cap was shorter than Supervisor's 5-second grace + force-kill wait; when Core went down the SIGKILL path,
  // Supervisor still ended up stopped normally, but the waiter timed out first, and update handoff misreported failure.
  const deadline = Date.now() + SERVER_STOP_WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const persisted = await readPersistedStatusDetailed(layout);
    if (persisted.state === "invalid" || persisted.state === "unreadable") {
      throw new Error("Cannot verify Server shutdown status");
    }
    const lockInspection = await new DataRootLock(layout.lockFile).inspect();
    if (lockInspection.state === "invalid" || lockInspection.state === "unreadable") {
      throw new Error(`Cannot verify Server shutdown (${describeLockInspection(lockInspection)})`);
    }
    const lockReleased = lockInspection.state === "missing" || lockInspection.state === "stale";
    const stopped = isStoppedServerStatus(persisted.status);
    const freshSnapshot = persisted.status !== null && persisted.status.updatedAt > minUpdatedAt;
    // a stop-failed written after this stop is terminal: Supervisor keeps holding the lock and will not stop on its own,
    // so further polling only drags a clear failure into a 20-second timeout.
    if (requireFreshSnapshot && freshSnapshot && persisted.status?.state === "stop-failed") {
      throw new ServerStopFailedError(persisted.status.lastExitReason);
    }
    // stopped is persisted before lock.release, so a stale stopped snapshot cannot justify immediately registering a new service.
    // migration must confirm both a new snapshot and a released lock; only an offline uninstall with no snapshot at all may proceed on a missing lock alone.
    if (
      lockReleased &&
      ((stopped && (!requireFreshSnapshot || freshSnapshot)) ||
        (!requireFreshSnapshot && persisted.state === "missing"))
    )
      return;
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for Server shutdown (${layout.statusFile})`);
}

/**
 * fallback for repeated stops when control is unreachable; the CLI's only implementation (shared by ack-type `stop` and stop-wait).
 *
 * Supervisor's settling order is "persist stopped -> close control -> release lock". control unreachable plus a snapshot already
 * stopped/uninstalled means another stop has completed or is finishing, so a vanished socket must not turn a repeated stop into a failure.
 * returns the snapshot at that moment; null when it is missing (state never written). Everything else rethrows the control error as-is.
 */
export async function readStatusForStopWithoutControl(
  layout: ServerLayout,
  controlError: unknown,
): Promise<ServerStatus | null> {
  if (!isControlEndpointUnavailable(controlError)) throw controlError;
  const persisted = await readPersistedStatusDetailed(layout);
  if (persisted.state === "invalid" || persisted.state === "unreadable") throw controlError;
  if (persisted.status !== null && !isStoppedServerStatus(persisted.status)) throw controlError;
  return persisted.status;
}

/**
 * stops the existing Supervisor and waits for completion; the CLI's only "stop and wait" implementation.
 *
 * reads pre-stop status as the baseline -> a missing or stale lock counts as already stopped -> sends stop to control ->
 * waits until the data-root lock is released and status is a stopped newer than the baseline. `operation` is only for error wording.
 */
export async function stopSupervisorAndWait(
  layout: ServerLayout,
  operation: string,
): Promise<void> {
  const persisted = await readPersistedStatusDetailed(layout);
  if (persisted.state === "invalid" || persisted.state === "unreadable") {
    throw new Error(`Cannot verify Server status before ${operation}`);
  }
  const baselineUpdatedAt = persisted.status?.updatedAt ?? 0;
  const lockInspection = await new DataRootLock(layout.lockFile).inspect();
  if (lockInspection.state === "invalid" || lockInspection.state === "unreadable") {
    throw new Error(
      `Cannot verify Server lock before ${operation} (${describeLockInspection(lockInspection)})`,
    );
  }
  // with no living lock holder there is no Supervisor to stop; a leftover control socket is cleaned by the next Supervisor.
  if (lockInspection.state === "missing" || lockInspection.state === "stale") return;
  try {
    await requestControl(layout.controlEndpoint, { command: "stop" });
  } catch (error) {
    // the lock is held by a living process yet no snapshot exists: Supervisor is still in first startup (lock first, then control listen, then persist),
    // not a finishing stop, so fail with the original control error. When another stop is finishing, only the lock release needs waiting.
    if ((await readStatusForStopWithoutControl(layout, error)) === null) throw error;
    await waitForServerStopped(layout);
    return;
  }
  await waitForServerStopped(layout, baselineUpdatedAt, true);
}
