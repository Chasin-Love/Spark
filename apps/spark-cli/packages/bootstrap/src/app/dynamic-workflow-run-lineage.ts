// ============================================================
// The lineage read face of a Dynamic Workflow Run (a small slice of the observation face)
// ============================================================
// The pointers at the two ends of an amendment chain: `resumedFrom` points at the predecessor,
// `supersededBy` at the successor that stopped it. The snapshot, list and detail sections all carry these two keys; the rule is written once.
// Split out of dynamic-workflow-run-observation.ts because that file had hit the oxlint 400-line cap.

import type { RunStatus } from "@spark/dynamic-workflow";

/** The terminal view seeing only the two keys lineage needs: both the registry-entry `terminal` and the journal row satisfy it. */
interface SupersedableSettlement {
  status: RunStatus;
  supersededBy?: string;
}

/**
 * The successor pointer: in-memory terminal first, then the journal row; meaningful only on stopped(superseded) - on any other state, even if
 * the payload carried this key (which should not happen), it reads as absent, lest a completed run be drawn as "replaced".
 */
export function supersededByOf(
  entry: { terminal?: SupersedableSettlement } | undefined,
  record: { status?: RunStatus; supersededBy?: string } | undefined,
): string | undefined {
  if (entry?.terminal !== undefined) {
    return entry.terminal.status === "stopped" ? entry.terminal.supersededBy : undefined;
  }
  return record?.status === "stopped" ? record.supersededBy : undefined;
}

/** Present only when the two pointers exist (absence reads as "no such end", while an `undefined` value would put a noise key on every row). */
export function lineageFields(
  resumedFrom: string | undefined,
  supersededBy: string | undefined,
): { resumedFrom?: string; supersededBy?: string } {
  return {
    ...(resumedFrom === undefined ? {} : { resumedFrom }),
    ...(supersededBy === undefined ? {} : { supersededBy }),
  };
}
