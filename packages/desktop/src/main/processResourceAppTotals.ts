/**
 * The value "the resource total of a batch of processes at one moment".
 *
 * The device-level `perf_system_window` app total is the sum of two parts: the Chromium-family total main can enumerate precisely,
 * and the total of the latest known samples from external sources like CLI / MCP. Both sides share one value semantics, so there is only this one type and addition logic.
 */

import { roundMetric } from "./resourceMetricsStats.js";

export interface AppResourceTotals {
  /** The CPU sum of this batch of processes (whole-machine normalized percentage). */
  cpuPercent: number;
  rssKbTotal: number;
  processCount: number;
}

export function createEmptyAppResourceTotals(): AppResourceTotals {
  return { cpuPercent: 0, rssKbTotal: 0, processCount: 0 };
}

/** Add two batch totals; CPU rounds only after the addition finishes - rounding each time would accumulate error with the process count. */
export function addAppResourceTotals(
  base: AppResourceTotals,
  extra: AppResourceTotals,
): AppResourceTotals {
  return {
    cpuPercent: roundMetric(base.cpuPercent + extra.cpuPercent),
    rssKbTotal: base.rssKbTotal + extra.rssKbTotal,
    processCount: base.processCount + extra.processCount,
  };
}
