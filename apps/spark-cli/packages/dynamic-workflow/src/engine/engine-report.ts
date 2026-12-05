/**
 * engine.ts hit the oxlint max-lines limit (400 lines), so the `report()` publish path (the serialization probe,
 * replay dedup, tag validation, the two caps, one write) split into this file; the public surface is still exported from engine.ts.
 *
 * Free functions read and write engine state through the {@link EngineState} seam; WorkflowEngine.report is a thin delegate.
 */

import { inputHash } from "./hash.js";
import { REPORT_CAPS } from "../facade/report-caps.js";
import { declaredPresetIds, isDeclaredPreset } from "./engine-artifacts.js";
import { hashMismatch } from "./hash-mismatch.js";
import type { EngineState } from "./engine-state.js";
import type { InstanceRef } from "./types.js";
import { refToString, WorkflowError } from "./types.js";

/**
 * Publishes an intermediate result (Boundary A `report`). Synchronous, no return value, no driver round trip:
 * one journal row persisted + one event emitted, done.
 *
 * Four things, and the order is deliberate:
 *
 * 1. **The serialization probe first**. One `JSON.stringify` yields two things: whether the item can be JSON-
 *    represented at all, and its byte count (the cap measure). It must come before canonicalJson - an item with a cycle would make
 *    canonicalJson recurse into a stack overflow, a crash rather than a readable failure.
 * 2. **A replay hit skips**: no event, no record rewrite. Compare inputHash before skipping, and a mismatch fails the run loudly as
 *    a purity violation. This comparison is **defensive** (a report derives from values the journal already pinned),
 *    but it is free, and a drift here means the whole replay is unreliable - a Results-panel reader should never
 *    see that without knowing.
 * 3. **Caps before persistence**: a single item bytes, the count, or the run-level total bytes over the limit is a `ReportCapExceeded`,
 *    failing the whole run.
 *    Run-level rather than node-level, because `report` returns `void`, with nowhere to reject into.
 * 4. **One write**: `completed`, no actor fields.
 */
export function publishReport(
  state: EngineState,
  siteId: string,
  item: unknown,
  artifactId?: string,
): void {
  if (state.isRunSettled()) return; // Same as log: no longer accepted after settlement
  const ordinal = state.nextOrdinal(siteId);
  const instance: InstanceRef = { siteId, ordinal };

  const serialized = probeReportItem(state, instance, item);
  if (serialized === undefined) return; // The probe already failRun
  // inputHash deliberately **covers only the item**, the tag stays out of the hash: a tag is a compile-time literal on the site, and resume
  // requires a byte-identical script (script_hash), so the tag of the same (siteId, ordinal) cannot change. Adding it to
  // the hash input would only make **every** existing tagless report in the journal fail resume with
  // InputHashMismatch - a destructive payload deformation with zero gain.
  const hash = inputHash(item);

  // Compare only the hash, never reading the item (docs/execution-engine.md "Reading the journal"): replaying a
  // script that reported 65,536 entries, parsing a <= 1 MiB item per hit only to throw it away, pays by total bytes.
  const recorded = state.journal.getNode(state.runId, siteId, ordinal, { withResult: false });
  if (recorded !== undefined) {
    if (recorded.inputHash !== hash) {
      state.failRun(hashMismatch(instance, recorded.inputHash, hash));
      return;
    }
    return; // replay dedup: silently skip (no event, no repeated append)
  }

  // A tag present: it must already have been declared a **preset** artifact. Checked before the caps - a tag pointing at a nonexistent board
  // is a script mistake, not a capacity event, and mixing the two would make the error code lie.
  // failRun rather than reject, for exactly the same reason as the two report caps: a void return has no rejection channel.
  if (artifactId !== undefined && !isDeclaredPreset(state, artifactId)) {
    state.failRun(
      new WorkflowError(
        "ArtifactUndeclared",
        `report() tag "${artifactId}" is not a declared preset artifact ` +
          `(at ${refToString(instance)}). Declare it once at the top of the script, e.g. ` +
          `artifact.chart("${artifactId}", …), before tagging reports with it. Declared presets: ` +
          `${declaredPresetIds(state).join(", ") || "(none)"}.`,
      ),
    );
    return;
  }

  if (!reserveReport(state, instance, serialized)) return;
  state.journal.putNode({
    runId: state.runId,
    siteId,
    ordinal,
    kind: "report",
    inputHash: hash,
    status: "completed",
    result: item,
    // A tagged report row is where the invariant "board = a projection of the journal" lands: every point of a board
    // is one row of kind = report and artifact_id = that id.
    ...(artifactId === undefined ? {} : { artifactId }),
  });
  state.record({
    type: "report",
    instance,
    item,
    ...(artifactId === undefined ? {} : { artifactId }),
  });
}

/**
 * The **runtime JSON guardrail** of report (the compile-time serializability diagnostic is the suspenders, this is the belt).
 * Returns the serialized text of the item; failRuns and returns undefined when unrepresentable.
 *
 * Why `JSON.stringify` rather than `canonicalJson`: canonicalJson is a **total function** (it puts
 * undefined/functions silently folded into `"null"`, recursing into a stack overflow on a cycle) - exactly what a hash input should be,
 * but as a guardrail it would quietly persist a defective item into the journal. `JSON.stringify` is the opposite: cycles and bigints
 * throw, undefined/functions/symbols return undefined - both shapes can be caught as one loud failure.
 *
 * The error code is `DriverError` rather than `ReportCapExceeded`: this is not a cap (a cap is about quantity) but
 * the contract "the item is JSON" being broken, and the main gate of that contract is the compile-time diagnostic. Reaching here means something
 * bypassed the main gate (typically a cycle built through `any`), so it is a contract breach rather than a capacity event -
 * keeping `ReportCapExceeded` meaning only caps lets readers act on the code.
 */
function probeReportItem(
  state: EngineState,
  instance: InstanceRef,
  item: unknown,
): string | undefined {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(item);
  } catch (cause) {
    state.failRun(
      new WorkflowError(
        "DriverError",
        `report() item cannot be serialized to JSON (a cycle or a bigint) at ` +
          `${refToString(instance)}. Report a plain JSON value.`,
        { cause },
      ),
    );
    return undefined;
  }
  if (serialized === undefined) {
    // JSON.stringify returns undefined for undefined / functions / symbols.
    state.failRun(
      new WorkflowError(
        "DriverError",
        `report() item is not a JSON value (undefined, a function or a symbol) at ` +
          `${refToString(instance)}. Report a plain JSON value.`,
      ),
    );
    return undefined;
  }
  return serialized;
}

/**
 * The three report caps (single-item bytes, count, run-level total bytes). Any one exceeded failRuns and returns false.
 *
 * The order follows "which one is at fault": an oversized single item is that item own problem, unrelated to how much the run accumulated, so judged first; the two
 * run-level caps come later, both before counting - a rejected one never enters the count, so the numbers in the failure message are true.
 */
function reserveReport(state: EngineState, instance: InstanceRef, serialized: string): boolean {
  const bytes = utf8ByteLength(serialized);
  if (bytes > REPORT_CAPS.maxItemSerializedBytes) {
    state.failRun(
      new WorkflowError(
        "ReportCapExceeded",
        `report() item at ${refToString(instance)} is ${bytes} bytes, over the ` +
          `${REPORT_CAPS.maxItemSerializedBytes}-byte limit. Report a summary instead.`,
      ),
    );
    return false;
  }
  const tally = state.reportTally();
  if (tally.count >= REPORT_CAPS.maxItemsPerRun) {
    state.failRun(
      new WorkflowError(
        "ReportCapExceeded",
        `This run already reported ${REPORT_CAPS.maxItemsPerRun} items, the maximum. ` +
          `Report findings, not chatter.`,
      ),
    );
    return false;
  }
  if (tally.bytes + bytes > REPORT_CAPS.maxBytesPerRun) {
    state.failRun(
      new WorkflowError(
        "ReportCapExceeded",
        `report() item at ${refToString(instance)} would take this run's reports to ` +
          `${tally.bytes + bytes} bytes, over the ${REPORT_CAPS.maxBytesPerRun}-byte limit per run. ` +
          `Report summaries, and publish large results with artifact.file.`,
      ),
    );
    return false;
  }
  state.countReport(bytes);
  return true;
}

/**
 * The UTF-8 byte count of a string (the measure of the report single-item cap). `TextEncoder` (the ECMAScript/WHATWG
 * standard global) rather than `Buffer.byteLength`: this package keeps zero node-builtin dependencies. The cap is about **bytes**, not
 * characters - a Chinese findings document has a third as many characters as bytes, and counting characters would make the cap nominal.
 */
function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}
