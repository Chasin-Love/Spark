/**
 * The sample source of host and scheduler self-sampled heap (registry row three).
 *
 * The two utilityProcesses each read `process.memoryUsage()` and `process.cpuUsage()` every 60 seconds,
 * send the sample to main over parentPort, and the message dispatch point calls `ingestXxx` here to store the latest reading;
 * the next 10-second tick merges it into the same role's complete sample, becoming `heap_used_kb_mean` / `heap_used_kb_peak`.
 *
 * Heap only: the sole source of CPU and RSS is main's `getAppMetrics()` (role definition table),
 * and mixing a 60-second-basis self-sampled reading into the 10-second series would pollute `sample_count` and the statistics.
 * Each reading contributes only one heap sample (cleared on delivery); an old value is never passed off as a current fact.
 */

import { nodeSelfResourceSampleSchema, type ProcessResourceRole } from "@spark/shared";
import type { ProcessResourceSampleSource } from "./processResourceSampleSources.js";

/** Role -> heap reading (KB) not yet delivered. */
const pendingHeapUsedKb = new Map<ProcessResourceRole, number>();

/**
 * The ingest entry accepts `unknown`: host goes through the host response schema, scheduler through a private protocol with no unified validation in main,
 * and the two transport chains converge into one trust boundary here, with validation in exactly this one place.
 * Invalid messages (missing fields, wrong types, smuggled extra fields) are dropped outright, never thrown.
 */
function ingest(role: ProcessResourceRole, raw: unknown): void {
  const parsed = nodeSelfResourceSampleSchema.safeParse(raw);
  if (!parsed.success) {
    return;
  }
  // Multiple Hosts arrive on the same tick; a later smaller heap must not overwrite an earlier peak.
  pendingHeapUsedKb.set(role, Math.max(pendingHeapUsedKb.get(role) ?? 0, parsed.data.heapUsedKb));
}

export function ingestHostSelfResourceSample(raw: unknown): void {
  ingest("host", raw);
}

export function ingestSchedulerSelfResourceSample(raw: unknown): void {
  ingest("scheduler", raw);
}

export const selfHeapProcessResourceSampleSource: ProcessResourceSampleSource = {
  id: "self_heap",
  sample(context) {
    // Take before delivering: a throwing delivery still leaves no old reading behind for the next tick.
    const delivering = [...pendingHeapUsedKb];
    pendingHeapUsedKb.clear();
    for (const [role, heapUsedKb] of delivering) {
      context.addRoleHeapSample(role, heapUsedKb);
    }
  },
  reset() {
    pendingHeapUsedKb.clear();
  },
};
