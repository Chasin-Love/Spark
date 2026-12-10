import { mkdirSync } from "node:fs";
import { takeCoverage } from "node:v8";

export function flushHostE2ECoverage(onError?: (error: unknown) => void): boolean {
  if (process.env.SPARK_E2E_COVERAGE !== "1" || !process.env.NODE_V8_COVERAGE?.trim()) {
    return false;
  }
  try {
    mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    // The host's exit is scheduled by main, and Node is not guaranteed to flush automatically on abnormal or forced teardown;
    // flush proactively after resource release so this process isolate's V8 counters reach disk.
    takeCoverage();
    return true;
  } catch (error) {
    onError?.(error);
    return false;
  }
}
