import { randomBytes } from "node:crypto";
import { availableParallelism, totalmem } from "node:os";
import {
  SPARK_CLI_RESOURCE_SAMPLE_INTERVAL_MS,
  type SparkProcessResourceSample,
} from "@spark/shared";

/** The sampling period shares the same constant in shared with the app-side aggregation, keeping the two beats from drifting apart. */
export const SPARK_PROCESS_RESOURCE_SAMPLE_INTERVAL_MS = SPARK_CLI_RESOURCE_SAMPLE_INTERVAL_MS;

let processInstanceToken: string | undefined;

/**
 * The instance identity of this CLI process: generated once at first sampling, unchanged for the whole process lifetime (unchanged across sampler rebuilds too).
 *
 * Only for the app-side main to count how many CLI processes are alive at once and the max single-process RSS.
 *
 * Contains no pid and never leaves the machine; a random token instead of pid is a privacy red-line requirement.
 */
function resolveProcessInstanceToken(): string {
  processInstanceToken ??= randomBytes(8).toString("hex");
  return processInstanceToken;
}

interface CpuUsageSnapshot {
  user: number;
  system: number;
}

/** Same shape as Node `process.memoryUsage()`; local memory diagnostic logs need the heap breakdown, protocol samples only take rss. */
export interface ProcessMemoryUsageSnapshot {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
}

interface ResourceSamplerTimerHandle {
  unref?(): void;
}

interface ResourceSamplerTimer {
  setInterval(callback: () => void, intervalMs: number): ResourceSamplerTimerHandle;
  clearInterval(handle: ResourceSamplerTimerHandle): void;
}

interface CreateSparkProcessResourceSamplerOptions {
  /**
   * The second argument is the full memory snapshot of this period, for in-process local diagnostic logs;
   * the protocol sample itself only carries rss and heapUsed memory fields.
   */
  onSample(sample: SparkProcessResourceSample, memoryUsage: ProcessMemoryUsageSnapshot): void;
  platform?: SparkProcessResourceSample["platform"];
  arch?: SparkProcessResourceSample["arch"];
  logicalCpuCount?: number;
  readCpuUsage?: () => CpuUsageSnapshot;
  readMonotonicTimeNs?: () => bigint;
  readMemoryUsage?: () => ProcessMemoryUsageSnapshot;
  /** Physical memory of the running machine, read once at construction (unchanged within the same process). */
  readTotalMemoryBytes?: () => number;
  /** Uptime of this process; the platform side buckets by uptime to find memory growing over time. */
  readUptimeSeconds?: () => number;
  /** Only for unit tests to inject a predictable instance identity; production takes the process-level random token. */
  instanceToken?: string;
  timer?: ResourceSamplerTimer;
}

export interface SparkProcessResourceSampler {
  start(): void;
  stop(): void;
}

interface ResourceSamplerBaseline {
  cpu: CpuUsageSnapshot;
  monotonicTimeNs: bigint;
}

const defaultTimer: ResourceSamplerTimer = {
  setInterval(callback, intervalMs) {
    return setInterval(callback, intervalMs);
  },
  clearInterval(handle) {
    clearInterval(handle as ReturnType<typeof setInterval>);
  },
};

function roundResourceMetric(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * The field is simply absent when the reading is unavailable (both are optional in the protocol); no faking with 0.
 * A throwing read is caught by the outer sampling try/catch (red line 6, drop on failure).
 */
function toRoundedUnit(value: number, divisor: number): number | undefined {
  return Number.isFinite(value) && value >= 0 ? Math.round(value / divisor) : undefined;
}

export function createSparkProcessResourceSampler(
  options: CreateSparkProcessResourceSamplerOptions,
): SparkProcessResourceSampler {
  const platform = options.platform ?? (process.platform as SparkProcessResourceSample["platform"]);
  const arch = options.arch ?? (process.arch as SparkProcessResourceSample["arch"]);
  const logicalCpuCount = Math.max(
    1,
    Math.min(4_096, Math.trunc(options.logicalCpuCount ?? availableParallelism())),
  );
  const readCpuUsage = options.readCpuUsage ?? (() => process.cpuUsage());
  const readMonotonicTimeNs = options.readMonotonicTimeNs ?? (() => process.hrtime.bigint());
  // One memoryUsage() gets rss and the heap breakdown together; a separate memoryUsage.rss() also reads
  // /proc on Linux, so merging into one call adds no cost.
  const readMemoryUsage = options.readMemoryUsage ?? (() => process.memoryUsage());
  const readUptimeSeconds = options.readUptimeSeconds ?? (() => process.uptime());
  const instanceToken = options.instanceToken ?? resolveProcessInstanceToken();
  // Physical memory of the running machine is read once at construction: a remote CLI sample uses it to override the desktop machine total_memory_gb.
  const totalMemoryGb = toRoundedUnit(
    (options.readTotalMemoryBytes ?? (() => totalmem()))(),
    1024 ** 3,
  );
  const timer = options.timer ?? defaultTimer;
  let baseline: ResourceSamplerBaseline | undefined;
  let timerHandle: ResourceSamplerTimerHandle | undefined;

  const readBaseline = (): ResourceSamplerBaseline => ({
    cpu: readCpuUsage(),
    monotonicTimeNs: readMonotonicTimeNs(),
  });

  const sample = (): void => {
    try {
      const nextBaseline = readBaseline();
      if (!baseline) {
        baseline = nextBaseline;
        return;
      }
      const elapsedNs = nextBaseline.monotonicTimeNs - baseline.monotonicTimeNs;
      const cpuDeltaUs =
        nextBaseline.cpu.user - baseline.cpu.user + (nextBaseline.cpu.system - baseline.cpu.system);
      if (elapsedNs <= 0n || cpuDeltaUs < 0) {
        baseline = nextBaseline;
        return;
      }
      const intervalMs = Math.round(Number(elapsedNs) / 1_000_000);
      if (intervalMs <= 0) {
        baseline = nextBaseline;
        return;
      }
      const cpuCores = cpuDeltaUs / (Number(elapsedNs) / 1_000);
      const memoryUsage = readMemoryUsage();
      const rssKb = memoryUsage.rss / 1_024;
      const uptimeMinutes = toRoundedUnit(readUptimeSeconds(), 60);
      baseline = nextBaseline;
      const resourceSample: SparkProcessResourceSample = {
        platform,
        arch,
        logicalCpuCount,
        intervalMs,
        cpuCores: roundResourceMetric(cpuCores),
        cpuPercent: roundResourceMetric((cpuCores / logicalCpuCount) * 100),
        rssKb: roundResourceMetric(rssKb),
        heapUsedKb: roundResourceMetric(memoryUsage.heapUsed / 1_024),
        instanceToken,
        ...(uptimeMinutes === undefined ? {} : { uptimeMinutes }),
        ...(totalMemoryGb === undefined ? {} : { totalMemoryGb }),
      };
      try {
        options.onSample(resourceSample, memoryUsage);
      } catch {
        // When the reporting end is closed or back-pressured, only the current sample is dropped; the exception must not reach the Agent main loop.
      }
    } catch {
      // A process metrics API exception only skips the current period, keeping the latest successful baseline for later recovery.
    }
  };

  return {
    start() {
      if (timerHandle) {
        return;
      }
      try {
        baseline = readBaseline();
      } catch {
        baseline = undefined;
      }
      try {
        timerHandle = timer.setInterval(sample, SPARK_PROCESS_RESOURCE_SAMPLE_INTERVAL_MS);
      } catch {
        timerHandle = undefined;
        return;
      }
      try {
        timerHandle.unref?.();
      } catch {
        // When unref is unavailable, still keep the timer owner, ensuring stop can reclaim the timer.
      }
    },
    stop() {
      if (!timerHandle) {
        return;
      }
      const handle = timerHandle;
      timerHandle = undefined;
      baseline = undefined;
      try {
        timer.clearInterval(handle);
      } catch {
        // A sampler cleanup failure must not block the existing CLI exit flow.
      }
    },
  };
}
