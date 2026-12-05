/**
 * The bounded aggregation window for process roles.
 *
 * All sources (Chromium family, Node self-sampling, CLI, MCP) feed in "one role's instantaneous facts at one moment",
 * and at flush each window projects into one `perf_process_window`. Pure memory, bounded, no queue, no retries.
 */

import type { ProcessResourceRole, ProcessResourceRuntimeSurface } from "@spark/shared";
import {
  appendBoundedSamples,
  computeAggregateStats,
  roundMetric,
} from "./resourceMetricsStats.js";

/** The sample cap per role per sequence (5 minutes @10 seconds = 30, leaving 2 to tolerate timer drift). */
export const PROCESS_RESOURCE_MAX_SAMPLES_PER_WINDOW = 32;
/**
 * The cap on simultaneous windows (bounded memory).
 * Roles, runtime environments, hardware and MCP IDs each split windows; multiple remote environments share a 64-window budget,
 * and new windows past the cap are dropped outright - no queuing, no persistence.
 */
const PROCESS_RESOURCE_MAX_WINDOWS = 64;

export type ProcessResourceScene = "foreground" | "background";

/** The machine the role actually runs on; the egress fills in the desktop machine's value when absent. */
export interface ProcessResourceHardware {
  platform: NodeJS.Platform;
  arch: string;
  logicalCpuCount: number;
  totalMemoryGb: number;
}

/**
 * The sample's self-reported running-machine info, possibly with only some fields (old CLIs carry no `totalMemoryGb`).
 * The egress overrides the desktop-machine defaults field by field - it is not an all-or-nothing choice.
 */
export type ProcessResourceHardwareOverride = Partial<ProcessResourceHardware>;

/** One role's instantaneous facts at one moment. */
export interface ProcessRoleSample {
  role: ProcessResourceRole;
  /** The Host-injected runtime-environment hash, used only for in-memory grouping, never projected to event properties. */
  environmentKey?: string;
  /** The CPU sum of all processes in the role (whole-machine normalized percentage). */
  cpuPercent: number;
  rssKbTotal: number;
  rssKbMaxProcess: number;
  processCount: number;
  uptimeMinutes: number;
  /** Only for Node roles and renderer_main; absent means this sampling had no heap reading. */
  heapUsedKb?: number;
  runtimeSurface?: ProcessResourceRuntimeSurface;
  /** Only for the mcp role. */
  mcpId?: string;
  hardware?: ProcessResourceHardwareOverride;
}

export interface ProcessRoleWindowReport {
  role: ProcessResourceRole;
  runtimeSurface: ProcessResourceRuntimeSurface;
  mcpId?: string;
  hardware?: ProcessResourceHardwareOverride;
  backgroundRatio: number;
  uptimeMinutes: number;
  cpuPercentMean: number;
  cpuPercentP95: number;
  cpuPercentPeak: number;
  rssKbTotalMean: number;
  rssKbTotalPeak: number;
  rssKbMaxProcessPeak: number;
  heapUsedKbMean?: number;
  heapUsedKbPeak?: number;
  processCountPeak: number;
  sampleCount: number;
}

interface ProcessRoleWindow {
  role: ProcessResourceRole;
  runtimeSurface: ProcessResourceRuntimeSurface;
  mcpId?: string;
  hardware?: ProcessResourceHardwareOverride;
  cpuPercent: number[];
  rssKbTotal: number[];
  rssKbMaxProcess: number[];
  heapUsedKb: number[];
  processCountPeak: number;
  uptimeMinutes: number;
}

/**
 * The hardware-dimension fingerprint describes specs only, not machine identity. Environment identity is injected by the Host into the window key separately,
 * avoiding same-spec remote environments' CPU/RSS being summed; the hardware fingerprint still separates readings of different specs within one environment.
 * Local roles carry no hardware, the fingerprint is an empty string, and the window key is exactly the same as role-only.
 */
export function processResourceHardwareKey(hardware?: ProcessResourceHardwareOverride): string {
  if (!hardware) {
    return "";
  }
  return [
    hardware.platform ?? "",
    hardware.arch ?? "",
    hardware.logicalCpuCount ?? "",
    hardware.totalMemoryGb ?? "",
  ].join("/");
}

function windowKey(sample: ProcessRoleSample): string {
  return [
    sample.role,
    sample.runtimeSurface ?? "local",
    sample.environmentKey ?? "",
    sample.mcpId ?? "",
    processResourceHardwareKey(sample.hardware),
  ].join(":");
}

export class ProcessResourceWindowAggregator {
  private readonly windows = new Map<string, ProcessRoleWindow>();
  private sceneTicks = 0;
  private backgroundTicks = 0;

  /** main records foreground/background once per 10-second tick; the window's ratio is shared by all role events. */
  recordScene(scene: ProcessResourceScene): void {
    this.sceneTicks += 1;
    if (scene === "background") {
      this.backgroundTicks += 1;
    }
  }

  add(sample: ProcessRoleSample): void {
    const key = windowKey(sample);
    let window = this.windows.get(key);
    if (!window) {
      if (this.windows.size >= PROCESS_RESOURCE_MAX_WINDOWS) {
        return;
      }
      window = {
        role: sample.role,
        runtimeSurface: sample.runtimeSurface ?? "local",
        mcpId: sample.mcpId,
        hardware: sample.hardware,
        cpuPercent: [],
        rssKbTotal: [],
        rssKbMaxProcess: [],
        heapUsedKb: [],
        processCountPeak: 0,
        uptimeMinutes: 0,
      };
      this.windows.set(key, window);
    }

    // Both the runtime environment and hardware dimensions enter the window key; one window needs no dimension overwrite.
    window.cpuPercent = appendBounded(window.cpuPercent, sample.cpuPercent);
    window.rssKbTotal = appendBounded(window.rssKbTotal, sample.rssKbTotal);
    window.rssKbMaxProcess = appendBounded(window.rssKbMaxProcess, sample.rssKbMaxProcess);
    if (typeof sample.heapUsedKb === "number" && Number.isFinite(sample.heapUsedKb)) {
      window.heapUsedKb = appendBounded(window.heapUsedKb, sample.heapUsedKb);
    }
    window.processCountPeak = Math.max(window.processCountPeak, sample.processCount);
    window.uptimeMinutes = Math.max(window.uptimeMinutes, sample.uptimeMinutes);
  }

  /**
   * The share of background ticks in the window.
   * Role events and the device-level `perf_system_window` share this one number, so the scene count exists only in this one copy;
   * note `drain()` zeroes the count, so device events must read it before drain.
   */
  get backgroundRatio(): number {
    return this.sceneTicks > 0 ? roundMetric(this.backgroundTicks / this.sceneTicks) : 0;
  }

  /** Take out and clear all windows; `sample_count` truthfully reflects the window's sample count (including partial windows). */
  drain(): ProcessRoleWindowReport[] {
    const backgroundRatio = this.backgroundRatio;
    const reports = [...this.windows.values()]
      .filter((window) => window.cpuPercent.length > 0)
      .map((window) => projectWindow(window, backgroundRatio));
    this.clear();
    return reports;
  }

  clear(): void {
    this.windows.clear();
    this.sceneTicks = 0;
    this.backgroundTicks = 0;
  }
}

/**
 * On overflow, drop the oldest sample: the cap is only ever hit on timer drift (over 30 ticks squeezed into one window),
 * and then the readings at the window's end are the facts of the period to report.
 */
function appendBounded(bucket: number[], value: number): number[] {
  return appendBoundedSamples(bucket, value, PROCESS_RESOURCE_MAX_SAMPLES_PER_WINDOW);
}

function projectWindow(
  window: ProcessRoleWindow,
  backgroundRatio: number,
): ProcessRoleWindowReport {
  const cpu = computeAggregateStats(window.cpuPercent);
  const rssTotal = computeAggregateStats(window.rssKbTotal);
  const rssMaxProcess = computeAggregateStats(window.rssKbMaxProcess);
  const heap = window.heapUsedKb.length > 0 ? computeAggregateStats(window.heapUsedKb) : null;

  return {
    role: window.role,
    runtimeSurface: window.runtimeSurface,
    mcpId: window.mcpId,
    hardware: window.hardware,
    backgroundRatio,
    uptimeMinutes: window.uptimeMinutes,
    cpuPercentMean: cpu.mean,
    cpuPercentP95: cpu.p95,
    cpuPercentPeak: cpu.peak,
    rssKbTotalMean: rssTotal.mean,
    rssKbTotalPeak: rssTotal.peak,
    rssKbMaxProcessPeak: rssMaxProcess.peak,
    heapUsedKbMean: heap?.mean,
    heapUsedKbPeak: heap?.peak,
    processCountPeak: window.processCountPeak,
    sampleCount: cpu.sample_count,
  };
}
