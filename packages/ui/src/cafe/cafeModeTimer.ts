/**
 * Cafe mode timer (pure logic). Cafe mode is OFF unless the user sets a number of minutes.
 * expiresAt is a millisecond timestamp, 0 = not running.
 */
export const CAFE_WARNING_MS = 5 * 60_000;
export const CAFE_EXTEND_MINUTES = 30;

export type CafeModeState = "off" | "active" | "warning" | "expired";

export function cafeModeState(nowMs: number, expiresAt: number | undefined): CafeModeState {
  if (!expiresAt || expiresAt <= 0) return "off";
  if (nowMs >= expiresAt) return "expired";
  return expiresAt - nowMs <= CAFE_WARNING_MS ? "warning" : "active";
}

export function startCafeDeadline(nowMs: number, minutes: number): number {
  return Number.isInteger(minutes) && minutes > 0 ? nowMs + minutes * 60_000 : 0;
}

/** Extend from now when time is up, or from the current end while still running. */
export function extendCafeDeadline(nowMs: number, expiresAt: number | undefined): number {
  const base = expiresAt && expiresAt > nowMs ? expiresAt : nowMs;
  return base + CAFE_EXTEND_MINUTES * 60_000;
}

export function cafeMinutesLeft(nowMs: number, expiresAt: number): number {
  return Math.max(0, Math.ceil((expiresAt - nowMs) / 60_000));
}
