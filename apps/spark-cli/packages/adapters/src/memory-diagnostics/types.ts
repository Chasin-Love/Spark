import type { CliMemoryDiagnostic, CliMemoryReading } from "@spark/shared";

export interface AllocationNode {
  id: number;
  selfSize: number;
  callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number };
  children: AllocationNode[];
}
export interface AllocationProfiler {
  /** Returns the synchronous Inspector work time, excluding the scheduling wait of Promise continuations.*/
  start(): Promise<number>;
  read(): Promise<{ head: AllocationNode; durationMs: number }>;
  reset(): Promise<number>;
  dispose(): void;
}
export interface MemoryDiagnosticRecorder {
  start(): Promise<void>;
  sample(): Promise<void>;
  stop(): void;
}
export interface MemoryDiagnosticOptions {
  bundlePath: string;
  metadata(): Pick<
    CliMemoryDiagnostic,
    "instanceId" | "pid" | "version" | "commit" | "node" | "v8" | "bundleSha256"
  >;
  profiler: AllocationProfiler;
  readMemory(): Omit<CliMemoryReading, "at" | "counters">;
  readCounters(): Record<string, number>;
  write(record: CliMemoryDiagnostic): Promise<void>;
  now?(): number;
  measure?(): number;
}
