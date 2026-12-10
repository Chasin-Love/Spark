import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { Session } from "node:inspector";
import { performance } from "node:perf_hooks";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { getHeapStatistics } from "node:v8";
import { CLI_MEMORY_DIAGNOSTIC_DIRECTORY, SPARK_COMMIT, SPARK_VERSION } from "@spark/shared";
import {
  createMemoryDiagnosticRecorder,
  MEMORY_DIAGNOSTIC_INTERVAL_MS,
  MEMORY_SAMPLE_INTERVAL_BYTES,
} from "./recorder.js";
import { writeMemoryDiagnostic } from "./storage.js";
import type { AllocationNode, AllocationProfiler } from "./types.js";
import type { CliMemoryDiagnostics } from "./contract.js";
export { createMemoryDiagnosticRecorder } from "./recorder.js";
export { writeMemoryDiagnostic } from "./storage.js";
export type { MemoryDiagnosticOptions, MemoryDiagnosticRecorder } from "./types.js";

const MAX_HASH_BYTES = 128 * 1024 * 1024;
const SAMPLING_STACK_DEPTH = 16;
function createProfiler(): AllocationProfiler {
  const session = new Session();
  const post = <T>(method: string, params: Record<string, unknown> = {}) => {
    // It used to time across an await, which counted later business work into the 25ms budget and permanently stopped sampling before the first sample.
    // The synchronous work of the same-thread Inspector is timed at the call boundary, and the scheduling wait for restoring the result is not part of the sampling cost.
    const began = performance.now();
    const result = new Promise<T>((res, rej) =>
      session.post(method, params, (error, result) => (error ? rej(error) : res(result as T))),
    );
    const durationMs = performance.now() - began;
    return result.then((value) => ({ value, durationMs }));
  };
  const start = () =>
    post<void>("HeapProfiler.startSampling", {
      samplingInterval: MEMORY_SAMPLE_INTERVAL_BYTES,
      stackDepth: SAMPLING_STACK_DEPTH,
      includeObjectsCollectedByMajorGC: false,
      includeObjectsCollectedByMinorGC: false,
    });
  return {
    async start() {
      const began = performance.now();
      session.connect();
      const connectMs = performance.now() - began;
      return connectMs + (await start()).durationMs;
    },
    async read() {
      const { value, durationMs } = await post<{ profile: { head: AllocationNode } }>(
        "HeapProfiler.getSamplingProfile",
      );
      return { head: value.profile.head, durationMs };
    },
    async reset() {
      // disable clears the sampling state, without using stopSampling to copy a full profile again.
      const disabled = await post("HeapProfiler.disable");
      return disabled.durationMs + (await start()).durationMs;
    },
    dispose() {
      session.disconnect();
    },
  };
}

async function hashBundle(path: string): Promise<string> {
  if ((await stat(path)).size > MAX_HASH_BYTES) return "";
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    if (bytes > MAX_HASH_BYTES) return "";
    hash.update(chunk);
  }
  return hash.digest("hex");
}

/** The app-server's independent diagnostic resource; it does not depend on the renderer, the network or the business log level.*/
export function startCliMemoryDiagnostics(
  readCounters: () => Record<string, number>,
  options: { directory?: string } = {},
): CliMemoryDiagnostics {
  let bundlePath = resolve(process.argv[1] ?? "");
  const metadata = {
    instanceId: randomUUID(),
    pid: process.pid,
    version: SPARK_VERSION,
    commit: SPARK_COMMIT,
    node: process.versions.node,
    v8: process.versions.v8,
    bundleSha256: "",
  };
  const recorder = createMemoryDiagnosticRecorder({
    get bundlePath() {
      return bundlePath;
    },
    metadata: () => metadata,
    readCounters,
    profiler: createProfiler(),
    readMemory: () => ({
      ...process.memoryUsage(),
      heapLimit: getHeapStatistics().heap_size_limit,
    }),
    write: (record) =>
      writeMemoryDiagnostic(
        options.directory ?? join(homedir(), ".spark", "cli", CLI_MEMORY_DIAGNOSTIC_DIRECTORY),
        record,
      ),
  });
  // The hash is read as a stream, does not copy the bundle into the JS heap, and does not block the protocol ready.
  // Aliases such as macOS /var and /tmp differ from the real paths V8 returns, so they need to be normalized asynchronously before matching sampled frames.
  void realpath(bundlePath).then(
    (path) => {
      bundlePath = path;
    },
    () => {},
  );
  void hashBundle(bundlePath).then(
    (hash) => {
      metadata.bundleSha256 = hash;
    },
    () => {},
  );
  void recorder.start();
  const timer = setInterval(() => {
    void recorder.sample();
  }, MEMORY_DIAGNOSTIC_INTERVAL_MS);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
      recorder.stop();
    },
  };
}
