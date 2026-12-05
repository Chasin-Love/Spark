/**
 * The device-level sample source.
 *
 * Shares main's 10-second tick with the Chromium family and runs in the second phase of sampling:
 * the diff of adjacent ticks' `os.cpus()` snapshots gives whole-machine CPU, `os.freemem()` gives whole-machine free memory,
 * then the first phase's exact total plus the latest samples from external sources (CLI, MCP) give the app total.
 * All in-process APIs; zero external processes from main.
 */

import os from "node:os";
import { addAppResourceTotals } from "./processResourceAppTotals.js";
import {
  collectExternalAppResourceTotals,
  resetExternalAppResourceSamples,
} from "./processResourceExternalAppSamples.js";
import type { ProcessResourceSampleSource } from "./processResourceSampleSources.js";
import { roundMetric } from "./resourceMetricsStats.js";

/** The cumulative time snapshot of whole-machine CPU; only the diff of two snapshots is whole-machine CPU over a period. */
interface SystemCpuTimesSnapshot {
  busyMs: number;
  totalMs: number;
}

function summarizeSystemCpuTimes(cpus: readonly os.CpuInfo[]): SystemCpuTimesSnapshot {
  let busyMs = 0;
  let idleMs = 0;
  for (const cpu of cpus) {
    const times = cpu.times;
    busyMs += (times?.user ?? 0) + (times?.nice ?? 0) + (times?.sys ?? 0) + (times?.irq ?? 0);
    idleMs += times?.idle ?? 0;
  }
  return { busyMs, totalMs: busyMs + idleMs };
}

/**
 * The diff percentage of two snapshots; returns null when no usable diff is available, and the caller produces no sample this tick.
 * Cases returning null: cumulative time not advancing (empty `os.cpus()` in a container), core-count change or clock rollback making the diff negative.
 */
function diffSystemCpuPercent(
  previous: SystemCpuTimesSnapshot,
  next: SystemCpuTimesSnapshot,
): number | null {
  const totalDeltaMs = next.totalMs - previous.totalMs;
  const busyDeltaMs = next.busyMs - previous.busyMs;
  if (!(totalDeltaMs > 0) || busyDeltaMs < 0) {
    return null;
  }
  return roundMetric(Math.min(100, (busyDeltaMs / totalDeltaMs) * 100));
}

let previousCpuTimes: SystemCpuTimesSnapshot | null = null;

export const systemProcessResourceSampleSource: ProcessResourceSampleSource = {
  id: "system",
  sampleDevice(context) {
    const snapshot = summarizeSystemCpuTimes(os.cpus());
    const baseline = previousCpuTimes;
    previousCpuTimes = snapshot;

    // The first tick has only one snapshot, so no diff is possible and no sample is produced;
    // the same when the first phase has no exact total - a device event rather misses one sample than reports a half-true total.
    if (!baseline || !context.appProcessTotals) {
      return;
    }
    const systemCpuPercent = diffSystemCpuPercent(baseline, snapshot);
    if (systemCpuPercent === null) {
      return;
    }

    const appTotals = addAppResourceTotals(
      context.appProcessTotals,
      collectExternalAppResourceTotals(context.now),
    );
    context.addDeviceSample({
      systemCpuPercent,
      systemFreeMemoryKb: Math.round(os.freemem() / 1024),
      appCpuPercent: appTotals.cpuPercent,
      appRssKbTotal: appTotals.rssKbTotal,
      appProcessCount: appTotals.processCount,
    });
  },
  reset() {
    // Drop the CPU baseline and the external sources' latest samples, avoiding diffs and totals built on facts from the previous sampling session.
    previousCpuTimes = null;
    resetExternalAppResourceSamples();
  },
};
