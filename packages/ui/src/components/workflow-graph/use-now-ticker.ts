import { useEffect, useState } from "react";

/** The natural granularity of a countdown: second-level copy cannot change faster than one tick anyway. */
export const NOW_TICKER_INTERVAL_MS = 1_000;

/**
 * A "now" that only ticks while `active`.
 *
 * Why not recompute alongside projection updates: an ask waiting on a provider in backoff **emits exactly no events**, so an
 * event-driven reading would stay frozen at the second it was received. The timer exists only while there is a countdown to show; when
 * `active` turns true it re-reads "now" once, not starting with the previous segment's drift. Same orientation as
 * WorkflowRunPendingQuestionsSection's wait duration, just with granularity tightened from 30 seconds to 1 - seconds are displayed here.
 */
export function useNowTicker(active: boolean, intervalMs: number = NOW_TICKER_INTERVAL_MS): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}
