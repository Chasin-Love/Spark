import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { normalize } from "node:path";
import {
  CLI_MEMORY_MAX_ALLOCATIONS,
  CLI_MEMORY_MAX_SAMPLES,
  CLI_MEMORY_MAX_STACK_DEPTH,
  sanitizeCliMemoryDiagnostic,
  type CliMemoryAllocation,
  type CliMemoryDiagnostic,
  type CliMemoryReading,
} from "@spark/shared";
import type { AllocationNode, MemoryDiagnosticOptions, MemoryDiagnosticRecorder } from "./types.js";

export const MEMORY_SAMPLE_INTERVAL_BYTES = 1024 * 1024;
export const MEMORY_DIAGNOSTIC_INTERVAL_MS = 15_000;
export const MEMORY_PROFILE_WINDOW_MS = 60_000;
const MAX_PROFILE_NODES = 4096;
const MAX_PROFILE_WORK_MS = 25;
const MAX_HEAP_USAGE_RATIO = 0.8;

function projectAllocations(
  head: AllocationNode,
  bundlePath: string,
): CliMemoryAllocation[] | null {
  const comparablePath = (path: string) =>
    process.platform === "win32" ? normalize(path).toLowerCase() : normalize(path);
  const expectedPath = comparablePath(bundlePath);
  const work: Array<{ node: AllocationNode; stack: CliMemoryAllocation["stack"] }> = [
    { node: head, stack: [] },
  ];
  const top: CliMemoryAllocation[] = [];
  let visited = 0;
  while (work.length) {
    if (++visited > MAX_PROFILE_NODES) return null;
    const { node, stack: previous } = work.pop()!;
    const frame = node.callFrame;
    let path = frame.url;
    if (path.startsWith("file:")) {
      try {
        path = fileURLToPath(path);
      } catch {
        path = "";
      }
    }
    // Keep only the locations of known release bundles; the names/paths of eval, plugins and user scripts must not enter the log.
    const stack =
      comparablePath(path) === expectedPath
        ? [
            ...previous,
            { name: frame.functionName, line: frame.lineNumber, column: frame.columnNumber },
          ].slice(-CLI_MEMORY_MAX_STACK_DEPTH)
        : previous;
    if (node.selfSize > 0 && stack.length) {
      top.push({ bytes: node.selfSize, stack });
      top.sort((a, b) => b.bytes - a.bytes);
      if (top.length > CLI_MEMORY_MAX_ALLOCATIONS) top.pop();
    }
    // Do not first copy the huge children all onto the traversal stack, otherwise the "bounded projection" itself would also request a large block of memory.
    if (visited + work.length + node.children.length > MAX_PROFILE_NODES) return null;
    for (const child of node.children) work.push({ node: child, stack });
  }
  return top;
}

export function createMemoryDiagnosticRecorder(
  options: MemoryDiagnosticOptions,
): MemoryDiagnosticRecorder {
  const now = options.now ?? Date.now;
  const measure = options.measure ?? (() => performance.now());
  let stopped = false;
  let busy = false;
  let started = false;
  let disposed = false;
  let state: CliMemoryDiagnostic["sampler"]["state"] = "unsupported";
  let windowStartedAt = 0;
  let profileCapturedAt = 0;
  let profileWindowStartedAt = 0;
  let lastAllocations: CliMemoryAllocation[] = [];
  let degradation: CliMemoryDiagnostic["sampler"]["degradation"];
  const samples: CliMemoryReading[] = [];
  const disposeProfiler = () => {
    if (disposed) return;
    disposed = true;
    try {
      options.profiler.dispose();
    } catch {
      /* Diagnostic cleanup must not affect runtime exit.*/
    }
  };
  const degrade = (
    nextState: CliMemoryDiagnostic["sampler"]["state"],
    reason: NonNullable<typeof degradation>["reason"],
    durationMs = 0,
  ) => {
    state = nextState;
    // The time spent on a metrics-only round must not overwrite the scene that really triggered the degradation, especially a failure before the first sample.
    degradation ??= { reason, at: now(), durationMs };
    disposeProfiler();
  };
  return {
    async start() {
      if (started || stopped) return;
      started = true;
      busy = true;
      try {
        const durationMs = await options.profiler.start();
        if (stopped) {
          disposeProfiler();
          return;
        }
        state = "active";
        windowStartedAt = now();
        if (durationMs > MAX_PROFILE_WORK_MS)
          degrade("budget-exceeded", "start-budget", durationMs);
      } catch {
        degrade("unsupported", "start-failed");
      } finally {
        busy = false;
      }
    },
    async sample() {
      // When the disk is slow, the inspector is busy or exiting, drop this round directly, and never stack a promise queue.
      if (stopped || !started) return;
      if (busy) {
        // A slow disk must not stretch the 60-second sampling window indefinitely; when busy do not queue, and release the profiler directly when the window expires.
        if (state === "active" && now() - windowStartedAt >= MEMORY_PROFILE_WINDOW_MS) {
          degrade("budget-exceeded", "write-backpressure");
        }
        return;
      }
      busy = true;
      try {
        const began = measure();
        const memory = options.readMemory();
        samples.push({ at: now(), ...memory, counters: options.readCounters() });
        if (samples.length > CLI_MEMORY_MAX_SAMPLES) samples.shift();
        let durationMs = measure() - began;
        if (
          state === "active" &&
          memory.heapLimit > 0 &&
          memory.heapUsed >= memory.heapLimit * MAX_HEAP_USAGE_RATIO
        ) {
          // Near the heap limit no longer materialize the profile and keep the earlier hotspots, so that the forensics itself does not trigger the last large allocation.
          degrade("budget-exceeded", "heap-pressure", durationMs);
        }
        if (state === "active") {
          try {
            const profile = await options.profiler.read();
            if (stopped) return;
            const projectionBegan = measure();
            const projected = projectAllocations(profile.head, options.bundlePath);
            durationMs += profile.durationMs + measure() - projectionBegan;
            if (projected) {
              // A valid projection has already paid the collection cost; even if this round is over budget, keep this evidence and then trip the breaker, and do not collect in vain and then discard.
              lastAllocations = projected;
              profileCapturedAt = now();
              profileWindowStartedAt = windowStartedAt;
            }
            if (!projected || durationMs > MAX_PROFILE_WORK_MS) {
              degrade(
                "budget-exceeded",
                projected ? "profile-budget" : "profile-node-limit",
                durationMs,
              );
            } else {
              if (now() - windowStartedAt >= MEMORY_PROFILE_WINDOW_MS) {
                durationMs += await options.profiler.reset();
                if (stopped) return;
                windowStartedAt = now();
              }
            }
          } catch {
            degrade("error", "profile-error", durationMs);
          }
        }
        if (stopped) return;
        if (state === "active" && durationMs > MAX_PROFILE_WORK_MS) {
          degrade("budget-exceeded", "profile-budget", durationMs);
        }
        const record = sanitizeCliMemoryDiagnostic({
          format: "zcode-cli-memory-v1",
          timestamp: now(),
          ...options.metadata(),
          sampler: {
            state,
            intervalBytes: MEMORY_SAMPLE_INTERVAL_BYTES,
            windowStartedAt: profileWindowStartedAt,
            profileCapturedAt,
            durationMs,
            ...(degradation ? { degradation } : {}),
          },
          samples,
          allocations: lastAllocations,
        });
        if (record) await options.write(record);
      } catch {
        /* Drop only the current sample, and add no error log or retry at the scene of an OOM.*/
      } finally {
        busy = false;
      }
    },
    stop() {
      stopped = true;
      disposeProfiler();
    },
  };
}
