// Accessibility verification after restarting the Helper: absorb the tccd propagation lag + decide whether to escalate to the "Restart Spark" fallback.
//
// Background: after macOS Accessibility is granted, AXIsProcessTrusted of the running Helper is cached per process, and the Helper must be restarted
// (a new process) to pick it up. When restartHelper returns, the new Helper's broker socket is healthy, but the AX state may still read stale
// (tccd propagation has a lag of a few seconds). With only one refresh, it would likely read stale again, making the user think the restart had no effect.
//
// After the restart this helper polls accessibility: leaving stale (granted/denied/unknown) counts as "resolved" and returns false;
// only if it is still stale at timeout (or always unavailable/throws) does it return true, triggering the UI to escalate to the "Restart Spark" fallback.
import { isCuaPermissionStatusAvailable, type CuaPermissionStatusResult } from "@spark/services";

export interface WaitForAccessibilityNotStaleOptions {
  /** Total timeout (default 6s): covers the tccd propagation lag, and the first round is usually granted immediately. */
  timeoutMs?: number;
  /** Polling interval (default 500ms). */
  intervalMs?: number;
}

export type GetCuaPermissionStatusFn = () => Promise<CuaPermissionStatusResult>;

const DEFAULT_TIMEOUT_MS = 6000;
const DEFAULT_INTERVAL_MS = 500;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Poll accessibility after restarting the Helper, to judge whether it has left stale.
 *
 * @returns `false` -- accessibility left stale (granted/denied/unknown) within the timeout, no escalation needed.
 *          `true`  -- still stale at timeout (or persistently unavailable/throws), escalate to the "Restart Spark" fallback.
 *
 * Semantics:
 *  - `granted` -> the restart picked up the authorization, resolved.
 *  - `denied`/`unknown` -> a real permission gap (the user has not authorized), not a "restart failure", no escalation (left to the authorization guide).
 *  - `stale` persists -> the tccd cache did not refresh / the restart mechanism is stuck -> escalate.
 *  - unavailable / throws -> a transient state mid-restart, keep polling; still unrecovered at timeout -> escalate.
 */
export async function waitForAccessibilityNotStale(
  getStatus: GetCuaPermissionStatusFn,
  options: WaitForAccessibilityNotStaleOptions = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const result = await getStatus();
      if (isCuaPermissionStatusAvailable(result) && result.accessibility !== "stale") {
        return false;
      }
    } catch {
      // getStatus may fail transiently in the middle of a restart (socket switch / Helper just started). Treat it as unresolved and keep polling.
    }
    if (Date.now() >= deadline) return true;
    await sleep(intervalMs);
  }
}
