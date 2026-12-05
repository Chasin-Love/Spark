/**
 * Whole-machine normalization of Electron's `percentCPUUsage`.
 *
 * The whole-machine CPU figure the Resource Manager UI shows uniformly goes through this one normalization implementation:
 * on darwin / win32 Chromium has already normalized by whole machine; on linux it is per-core and must be divided by the logical core count.
 */

import os from "node:os";

export function normalizeElectronCpuToMachinePercent(
  cpu: number | null | undefined,
  options: { platform?: NodeJS.Platform; logicalCpuCount?: number } = {},
): number {
  const normalizedCpu = typeof cpu === "number" && Number.isFinite(cpu) ? cpu : 0;
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") {
    return normalizedCpu;
  }
  const logicalCpuCount = options.logicalCpuCount ?? os.cpus().length;
  const scale = Number.isFinite(logicalCpuCount) && logicalCpuCount > 0 ? logicalCpuCount : 1;
  return normalizedCpu / scale;
}
