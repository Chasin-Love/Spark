import {
  createMemorySampleWriteGate,
  formatMemorySampleLine,
  MEMORY_SAMPLE_INTERVAL_MS,
  memoryUsageToSampleFields,
  type MemorySample,
} from "@spark/shared";

interface HostMemoryDiagnosticsLogger {
  info(...args: unknown[]): void;
}

interface HostMemoryDiagnosticsTimerHandle {
  unref?(): void;
}

export interface StartHostMemoryDiagnosticsLogOptions {
  logger: HostMemoryDiagnosticsLogger;
  /** Domain counters of the services layer (`collectServiceMemoryDiagnostics`). */
  collectCounters(): Record<string, number>;
  readMemoryUsage?: () => NodeJS.MemoryUsage;
  /**
   * The second outlet of the same `memoryUsage()` reading: the host sample for resource telemetry.
   *
   * Independent of the write-to-disk gating - the local log may be skipped by gating, while the telemetry sample must go out every 60 seconds;
   * a throw in this callback only loses the telemetry sample and does not affect the local log.
   */
  onMemoryUsage?: (memoryUsage: NodeJS.MemoryUsage) => void;
  now?: () => number;
  intervalMs?: number;
  timer?: {
    setInterval(callback: () => void, intervalMs: number): HostMemoryDiagnosticsTimerHandle;
    clearInterval(handle: HostMemoryDiagnosticsTimerHandle): void;
  };
}

export interface HostMemoryDiagnosticsLog {
  /** Sample once immediately (for tests and manual triggers); returns whether it was written to disk. */
  sampleNow(): boolean;
  stop(): void;
}

/**
 * Memory diagnostics log of the Local Host process itself.
 * Samples every 60s and, after change/heartbeat gating, writes one `[memory] role=utility_host ...` line, relayed through the existing host logger
 * to the Desktop main log; adds no new parentPort message type.
 */
export function startHostMemoryDiagnosticsLog(
  options: StartHostMemoryDiagnosticsLogOptions,
): HostMemoryDiagnosticsLog {
  const readMemoryUsage = options.readMemoryUsage ?? (() => process.memoryUsage());
  const now = options.now ?? (() => Date.now());
  const timer = options.timer ?? {
    setInterval: (callback: () => void, intervalMs: number) => setInterval(callback, intervalMs),
    clearInterval: (handle: HostMemoryDiagnosticsTimerHandle) =>
      clearInterval(handle as ReturnType<typeof setInterval>),
  };
  const gate = createMemorySampleWriteGate();

  const sampleNow = (): boolean => {
    let memoryUsage: NodeJS.MemoryUsage;
    try {
      memoryUsage = readMemoryUsage();
    } catch {
      // When the reading fails, neither outlet has a fact to use; only the current sample is lost.
      return false;
    }

    try {
      options.onMemoryUsage?.(memoryUsage);
    } catch {
      // A telemetry exit failure drops only the current sample; the local diagnostic log is still written.
    }

    try {
      const sample: MemorySample = {
        role: "utility_host",
        ...memoryUsageToSampleFields(memoryUsage),
        counters: options.collectCounters(),
      };
      const reason = gate.evaluate(sample, now());
      if (!reason) {
        return false;
      }
      options.logger.info(formatMemorySampleLine(sample, reason));
      return true;
    } catch {
      // A diagnostics sampling failure loses only the current sample and must not affect Host services.
      return false;
    }
  };

  let handle: HostMemoryDiagnosticsTimerHandle | undefined = timer.setInterval(
    sampleNow,
    options.intervalMs ?? MEMORY_SAMPLE_INTERVAL_MS,
  );
  try {
    handle.unref?.();
  } catch {
    // When unref is unavailable, still keep the handle so stop can reclaim it.
  }

  return {
    sampleNow,
    stop() {
      if (!handle) {
        return;
      }
      const current = handle;
      handle = undefined;
      timer.clearInterval(current);
    },
  };
}
