/**
 * The resource sample source of the zcode-cli roles (`cli_chat` / `cli_aux`) (registry row five).
 *
 * Each CLI process self-samples every 60 seconds, hands it to services via a protocol notification (which stamps the lane by the owning process manager),
 * and the Host forwards it to main. Here the latest reading of each process is kept by "role x runtime_surface x process instance",
 * and every 60 seconds the current live processes' total is handed to the window aggregator:
 *
 * - Why not hand over every 10-second tick: the CLI is on a 60-second basis, and handing per tick would count the same reading into statistics repeatedly,
 *   with `sample_count` becoming 30 instead of the expected 5.
 * - Why not "deliver on arrival, clear on delivery" (the host / renderer heap approach): multiple CLI processes' 60-second timers
 *   each have their own phase, and one tick usually receives only some processes' readings, which would understate `process_count_peak` and the totals.
 *   The role event wants exactly "how many processes are alive at once and their total", so each process's latest reading must be kept.
 * - The expiry criterion matches the device-level external samples: no new reading for over two sampling periods means the process has exited and is no longer counted.
 *   Rather undercount than pass an old value off as a current fact.
 * - Deliver only when "there is a new reading", so the same reading is never double-counted by two deliveries.
 * - Normal exit goes through `flushPending`: readings already received that missed the 60-second delivery point are handed to the window
 *   (only moving existing facts, no new sampling).
 *
 * Privacy boundary: `instanceToken` is used only in this module's memory to tell processes apart, enters no ARMS property, and samples carry no pid.
 */

import {
  agentLaneResourceSampleSchema,
  resolveCliProcessResourceRole,
  SPARK_CLI_RESOURCE_SAMPLE_INTERVAL_MS,
  type AgentLaneResourceSample,
  type ProcessResourceRole,
  type ProcessResourceRuntimeSurface,
} from "@spark/shared";
import { recordExternalAppResourceSample } from "./processResourceExternalAppSamples.js";
import type {
  ProcessResourceSampleContext,
  ProcessResourceSampleSource,
} from "./processResourceSampleSources.js";
import {
  processResourceHardwareKey,
  type ProcessResourceHardwareOverride,
  type ProcessRoleSample,
} from "./processResourceWindowAggregator.js";
import { roundMetric } from "./resourceMetricsStats.js";

/**
 * The cap on simultaneously tracked CLI processes (bounded memory).
 * The normal shape is one chat process per workspace plus three control-plane lanes, and 64 is far beyond reality; new processes past the cap are dropped outright.
 */
const PROCESS_RESOURCE_MAX_CLI_INSTANCES = 64;

/** Old CLI samples without an instanceToken share one bucket: the processes cannot be told apart and count as one. */
const LEGACY_INSTANCE_KEY = "legacy";

interface StoredCliSample {
  role: ProcessResourceRole;
  runtimeSurface: ProcessResourceRuntimeSurface;
  environmentKey?: string;
  sample: AgentLaneResourceSample;
  /** The arrival moment, used only for expiry judgment. */
  receivedAt: number;
  /**
   * Whether this reading has already been handed to the window aggregator.
   * An explicit flag, not a timestamp comparison: when a reading and a delivery land on the same millisecond, comparing timestamps would misjudge it as delivered and drop it forever.
   */
  delivered: boolean;
}

const latestSamplesByInstance = new Map<string, StoredCliSample>();

/**
 * The main-side trust boundary: the payload arrives after strict Host response schema validation, and is validated once more here
 * (other chains like scheduler / remote relay reuse the same entry). Invalid samples are dropped outright, never thrown.
 */
export function ingestCliResourceSample(
  raw: unknown,
  runtimeSurface: ProcessResourceRuntimeSurface,
  environmentKey?: string,
): void {
  const parsed = agentLaneResourceSampleSchema.safeParse(raw);
  if (!parsed.success) {
    return;
  }
  const sample = parsed.data;
  const role = resolveCliProcessResourceRole(sample.lane);
  const key = [
    role,
    runtimeSurface,
    environmentKey ?? "",
    sample.instanceToken ?? LEGACY_INSTANCE_KEY,
  ].join(":");
  if (
    !latestSamplesByInstance.has(key) &&
    latestSamplesByInstance.size >= PROCESS_RESOURCE_MAX_CLI_INSTANCES
  ) {
    return;
  }
  const receivedAt = Date.now();
  latestSamplesByInstance.set(key, {
    role,
    runtimeSurface,
    environmentKey,
    sample,
    receivedAt,
    delivered: false,
  });
  // The device total keeps each instance's original arrival time; using the group's delivery time would let stale instances be renewed by other groups or by live instances of the same group.
  recordExternalAppResourceSample({
    sourceKey: `cli:${key}`,
    runtimeSurface,
    cpuPercent: sample.cpuPercent,
    rssKbTotal: sample.rssKb,
    processCount: 1,
    intervalMs: resolveSampleIntervalMs(sample),
    receivedAt,
  });
}

/** The sampling period counts at least the CLI's self-sampling period: an abnormally small reading interval must not shrink the expiry window along with it. */
function resolveSampleIntervalMs(sample: AgentLaneResourceSample): number {
  return Math.max(SPARK_CLI_RESOURCE_SAMPLE_INTERVAL_MS, sample.intervalMs);
}

function resolveHardware(sample: AgentLaneResourceSample): ProcessResourceHardwareOverride {
  return {
    platform: sample.platform,
    arch: sample.arch,
    logicalCpuCount: sample.logicalCpuCount,
    // Old CLIs carry no running-machine memory, so the egress fills in the desktop machine's value by default.
    ...(sample.totalMemoryGb === undefined ? {} : { totalMemoryGb: sample.totalMemoryGb }),
  };
}

/** Drop process entries with no new reading for over two sampling periods. */
function purgeExpired(now: number): void {
  for (const [key, entry] of latestSamplesByInstance) {
    if (now - entry.receivedAt > resolveSampleIntervalMs(entry.sample) * 2) {
      latestSamplesByInstance.delete(key);
    }
  }
}

interface CliRoleGroup {
  role: ProcessResourceRole;
  runtimeSurface: ProcessResourceRuntimeSurface;
  environmentKey?: string;
  /** The running machine shared by the group: it is in the grouping key, so every process in the group has identical running-machine info. */
  hardware: ProcessResourceHardwareOverride;
  samples: AgentLaneResourceSample[];
  fresh: boolean;
}

/**
 * The grouping key: role x runtime_surface x running machine.
 * The running machine is included because multiple remote workspaces may run on different machines, their RSS cannot be summed,
 * and the hardware dimension can only describe one machine (the aggregator's window key splits windows by the same fingerprint).
 */
function groupByRole(): CliRoleGroup[] {
  const groups = new Map<string, CliRoleGroup>();
  for (const entry of latestSamplesByInstance.values()) {
    const hardware = resolveHardware(entry.sample);
    // Same hardware does not mean the same runtime environment, so the Host-injected identity must run through both the instance cache and the grouping.
    const key = [
      entry.role,
      entry.runtimeSurface,
      entry.environmentKey ?? "",
      processResourceHardwareKey(hardware),
    ].join(":");
    const group = groups.get(key);
    if (group) {
      group.samples.push(entry.sample);
      group.fresh ||= !entry.delivered;
      continue;
    }
    groups.set(key, {
      role: entry.role,
      runtimeSurface: entry.runtimeSurface,
      environmentKey: entry.environmentKey,
      hardware,
      samples: [entry.sample],
      fresh: !entry.delivered,
    });
  }
  return [...groups.values()];
}

function projectRoleSample(group: CliRoleGroup): ProcessRoleSample {
  let cpuPercent = 0;
  let rssKbTotal = 0;
  let rssKbMaxProcess = 0;
  let uptimeMinutes = 0;
  let heapUsedKb: number | undefined;
  for (const sample of group.samples) {
    cpuPercent += sample.cpuPercent;
    rssKbTotal += sample.rssKb;
    rssKbMaxProcess = Math.max(rssKbMaxProcess, sample.rssKb);
    uptimeMinutes = Math.max(uptimeMinutes, sample.uptimeMinutes ?? 0);
    // A multi-process role's heap takes the largest single process of this sampling round.
    if (sample.heapUsedKb !== undefined) {
      heapUsedKb = Math.max(heapUsedKb ?? 0, sample.heapUsedKb);
    }
  }

  return {
    role: group.role,
    runtimeSurface: group.runtimeSurface,
    ...(group.environmentKey === undefined ? {} : { environmentKey: group.environmentKey }),
    // CPU rounds only after the addition finishes; rounding each time would accumulate error with the process count.
    cpuPercent: roundMetric(cpuPercent),
    rssKbTotal: roundMetric(rssKbTotal),
    rssKbMaxProcess: roundMetric(rssKbMaxProcess),
    processCount: group.samples.length,
    uptimeMinutes,
    ...(heapUsedKb === undefined ? {} : { heapUsedKb }),
    hardware: group.hardware,
  };
}

/** The moment the role sample was last handed to the window aggregator (`context.now`, the same wall clock as ingest's `Date.now()`). */
let lastDeliveredAt: number | null = null;

/** Whether there are "received but not yet delivered" readings: with no new readings, the same fact must not be delivered again. */
function hasUndeliveredReading(): boolean {
  for (const entry of latestSamplesByInstance.values()) {
    if (!entry.delivered) {
      return true;
    }
  }
  return false;
}

/** Hand live process groups with new readings to the role window; the device total is maintained per instance at ingest. */
function deliverRoleSamples(context: ProcessResourceSampleContext): void {
  lastDeliveredAt = context.now;
  // Read each group's new-reading flag before sealing; a global new reading does not mean every group has one, and old groups must not be renewed along with it.
  const groups = groupByRole();
  for (const entry of latestSamplesByInstance.values()) {
    entry.delivered = true;
  }
  for (const group of groups) {
    if (!group.fresh) continue;
    context.addRoleSample(projectRoleSample(group));
  }
}

export const cliProcessResourceSampleSource: ProcessResourceSampleSource = {
  id: "cli",
  sample(context) {
    purgeExpired(context.now);
    // Deliver once every 60 seconds, and only when there are new readings: window splitting power stays on main's flush clock,
    // and here only "how long counts as one CLI sample" is decided - the same reading is never counted into statistics twice.
    if (
      lastDeliveredAt !== null &&
      context.now - lastDeliveredAt < SPARK_CLI_RESOURCE_SAMPLE_INTERVAL_MS
    ) {
      return;
    }
    if (!hasUndeliveredReading()) {
      return;
    }
    deliverRoleSamples(context);
  },
  flushPending(context) {
    // Normal exit: hand over readings received this period that missed the 60-second delivery point,
    // otherwise in a 1-minute window (dev / E2E) an exit would leave the cli role with no event at all.
    purgeExpired(context.now);
    if (!hasUndeliveredReading()) {
      return;
    }
    deliverRoleSamples(context);
  },
  reset() {
    latestSamplesByInstance.clear();
    lastDeliveredAt = null;
  },
};
