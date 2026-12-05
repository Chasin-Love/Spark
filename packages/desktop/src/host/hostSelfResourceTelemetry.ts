/**
 * Resource telemetry of the Host process itself.
 *
 * Reuses the memory diagnostics log's existing 60-second timer: one `process.memoryUsage()` reading feeds two outlets -
 * the local `[memory] role=utility_host` log line is written per the existing gating, and the same reading is converted into a
 * `HostResourceSample` sent to main over parentPort, becoming the heap source of host role events.
 * There is therefore still only one telemetry timer in the process; any step failing only loses the current sample, and Host services are unaffected.
 */

import { HostResponseTypes } from "@spark/shared";
import {
  createNodeSelfResourceSampler,
  type NodeSelfResourceSamplerOptions,
} from "@spark/shared/node";
import {
  startHostMemoryDiagnosticsLog,
  type StartHostMemoryDiagnosticsLogOptions,
} from "./hostMemoryDiagnosticsLog.js";

export interface StartHostSelfResourceTelemetryOptions
  extends
    Omit<StartHostMemoryDiagnosticsLogOptions, "onMemoryUsage">,
    NodeSelfResourceSamplerOptions {
  /**
   * The parentPort send outlet. Outside a utilityProcess environment (local debugging) the Host has no parentPort;
   * in that case only local logs are written and no samples are sent.
   */
  postMessage?: ((message: unknown) => void) | undefined;
}

export interface HostSelfResourceTelemetry {
  /** Sample once immediately (for tests and manual triggers); returns whether the local log was written. */
  sampleNow(): boolean;
  stop(): void;
}

export function startHostSelfResourceTelemetry(
  options: StartHostSelfResourceTelemetryOptions,
): HostSelfResourceTelemetry {
  const sampler = createNodeSelfResourceSampler(options);
  const postMessage = options.postMessage;

  // Pass item by item instead of spreading the whole object: sampler-specific options (readCpuUsage, etc.) must not leak into the diagnostics log module.
  return startHostMemoryDiagnosticsLog({
    logger: options.logger,
    collectCounters: options.collectCounters,
    readMemoryUsage: options.readMemoryUsage,
    now: options.now,
    intervalMs: options.intervalMs,
    timer: options.timer,
    onMemoryUsage: (memoryUsage) => {
      if (!postMessage) {
        return;
      }
      const sample = sampler.sample(memoryUsage);
      if (!sample) {
        return;
      }
      try {
        postMessage({ type: HostResponseTypes.HostResourceSample, sample });
      } catch {
        // When main has exited or IPC is unavailable, drop only the current sample.
      }
    },
  });
}
