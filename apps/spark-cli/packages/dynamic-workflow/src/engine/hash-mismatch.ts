/**
 * The run-level error for a replay hit with a mismatched inputHash. Shared by all four replay paths: ask, world read, report, artifact.
 *
 * Used to live in scheduler.ts; after the dwf-report-limit and dwf-model-selection merges, scheduler.ts reached 402 lines
 * (the oxlint max-lines limit of 400), and this constructor never belonged to ask scheduling, so it was split out.
 */

import { refToString, WorkflowError, type InstanceRef } from "./types.js";

/** A replay hit with a mismatched inputHash - the purity contract broken, the run fails loudly. */
export function hashMismatch(instance: InstanceRef, expected: string, got: string): WorkflowError {
  return new WorkflowError(
    "InputHashMismatch",
    `Replay hit at ${refToString(instance)} but inputHash differs (expected ${expected}, got ` +
      `${got}): the script is not deterministic, so the journal cannot be replayed.`,
    // The structured mismatch is aligned with ScriptHashMismatch: the two hash-mismatch errors share one field,
    // so readers never have to dig hashes out of message text.
    { mismatch: { expected, got } },
  );
}
