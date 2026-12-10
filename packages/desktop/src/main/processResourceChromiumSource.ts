/**
 * The resource sample source of the Chromium family (main / renderer / gpu / utility).
 *
 * Reads `app.getAppMetrics()` once every 10 seconds, aggregates by role and feeds the window aggregator.
 * Zero external processes from main; only in-process APIs here.
 */

import { app, type ProcessMetric } from "electron";
import os from "node:os";
import { normalizeElectronCpuToMachinePercent } from "./electronCpuNormalization.js";
import {
  aggregateChromiumProcessRoles,
  sumChromiumRoleAggregates,
  type ChromiumProcessMetricSample,
} from "./processResourceRoleClassifier.js";
import { collectChromiumProcessRolePids } from "./resourceManagerWindow.js";
import type { ProcessResourceSampleSource } from "./processResourceSampleSources.js";

function toNormalizedSample(
  metric: ProcessMetric,
  logicalCpuCount: number,
): ChromiumProcessMetricSample {
  return {
    pid: metric.pid,
    type: metric.type,
    cpuPercent: normalizeElectronCpuToMachinePercent(metric.cpu.percentCPUUsage, {
      logicalCpuCount,
    }),
    // getAppMetrics' memory.workingSetSize is in KB.
    rssKb: metric.memory.workingSetSize ?? 0,
    creationTime: metric.creationTime,
  };
}

export const chromiumProcessResourceSampleSource: ProcessResourceSampleSource = {
  id: "chromium",
  sample(context) {
    const metrics = app.getAppMetrics();
    const logicalCpuCount = os.cpus().length;
    const aggregates = aggregateChromiumProcessRoles({
      processes: metrics.map((metric) => toNormalizedSample(metric, logicalCpuCount)),
      pids: collectChromiumProcessRolePids(),
      now: context.now,
    });

    // ChromiumRoleAggregate is exactly ProcessRoleSample's Chromium subset (no heap / mcpId / hardware),
    // and field-by-field copying would only fail silently when the two sides' field names drift.
    for (const aggregate of aggregates) {
      context.addRoleSample(aggregate);
    }
    // The device-level event's app total wants this tick's exact total; when sampling throws, this line does not run,
    // that tick has no device sample, and an old reading is never passed off as a current fact.
    context.addAppProcessTotals(sumChromiumRoleAggregates(aggregates));
  },
};
