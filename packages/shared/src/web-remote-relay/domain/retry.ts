export function webRemoteControlV2PairState(status: "waiting" | "matched") {
  return status === "matched" ? "paired" : "waiting_terminal";
}

/**
 * The spread window for the first reconnect after a connection is established, shared by the computer and the phone.
 * The window plus the connection time must be less than the desktop's 3-second phone disconnect grace (MOBILE_DISCONNECT_STATUS_GRACE_MS),
 * otherwise a short disconnect would be treated as a confirmed disconnect, closing the phone terminal and invalidating the bridge.
 */
export const WEB_REMOTE_CONTROL_V2_RECONNECT_SPREAD_MS = 1_500;

/** Exclusive to each transport instance; auth_ack clears only the backoff, not the KICKED window. */
export class WebRemoteControlV2RetryPolicy {
  private failures = 0;
  private spreadNext = false;
  private lastKickAt?: number;
  constructor(
    private readonly random: () => number = Math.random,
    private readonly backoff = {
      initialMs: 1000,
      maxMs: 30_000,
      jitter: 0.2,
      spreadMs: WEB_REMOTE_CONTROL_V2_RECONNECT_SPREAD_MS,
    },
  ) {}
  /** A user-triggered connection (start, return to foreground): clears the backoff and reconnects as soon as possible on the original curve, without spreading. */
  reset(): void {
    this.failures = 0;
    this.spreadNext = false;
  }
  /** The connection is established: clears the backoff, and the next reconnect may happen at the same time as other devices on the same relay. */
  acknowledged(): void {
    this.failures = 0;
    this.spreadNext = true;
  }
  nextDelay(): number {
    // Bugfix: every reconnect requests a one-time token. When the relay restarts all devices disconnect at once, and the original backoff for the 1st attempt was only
    // +-20% (phone 0.4-0.6 seconds), so token requests piled up at the same moment. The 1st reconnect after the connection is established is
    // random across the whole spread window; only this one is spread, and after a failure it returns to the original curve, so recovery time is not stretched after the relay is briefly unavailable.
    // Bugfix: the window was once 10 seconds for the computer and 5 seconds for the phone, larger than the desktop's 3-second phone disconnect grace, so a short disconnect also ended the phone terminal
    // owner (closing the PTY, invalidating the bridge). Now both ends share WEB_REMOTE_CONTROL_V2_RECONNECT_SPREAD_MS.
    if (this.spreadNext) {
      this.spreadNext = false;
      return Math.floor(this.random() * this.backoff.spreadMs);
    }
    const base = Math.min(
      this.backoff.maxMs,
      this.backoff.initialMs * 2 ** Math.min(this.failures++, 16),
    );
    return Math.min(
      this.backoff.maxMs,
      Math.round(base * (1 - this.backoff.jitter + this.random() * this.backoff.jitter * 2)),
    );
  }
  kickedDelay(now = Date.now()): number | null {
    if (this.lastKickAt !== undefined && now - this.lastKickAt < 60_000) return null;
    this.lastKickAt = now;
    return 2000 + Math.floor(this.random() * 3001);
  }
}
