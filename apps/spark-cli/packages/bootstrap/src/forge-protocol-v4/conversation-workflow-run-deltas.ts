// ============================================================
// The two pure rules the publisher applies to `workflowRun.*` key-level deltas: legacy-consumer encoding, and the growth upper bound of the fast path.
// ============================================================
// The reason they live outside the publisher matters as much as them being pure functions: both rules need to be pinned separately, and the publisher is
// a runtime shell with a subscription registry and a retained log; testing these two things on it means standing up half a transport layer first.
//
// -- 1. Legacy consumer encoding --
// What the retained log stores is always the native op (one fact, one log); encoding is **per-subscriber** business: a connection that carried
// `workflowRunDeltas` at handshake receives deltas directly; the client generation that did not does not even recognize the op discriminator -
// `conversationDeltaSchema` is a discriminatedUnion, an unknown `op` fails the whole union parse, the whole
// logical frame is dropped by the assembler, and the re-sent snapshot has no such op either, so that subscription goes silent from then on.
// So this is not an "optimization" but the dividing line of whether that client generation can keep seeing runs.
//
// There is only one rewrite rule: drop every `workflowRun.*` in the batch, and at the position of the **last** dropped one add a
// `state.updated{workflowRuns: current projection}`. Why the last position instead of the first: whole-key replacement implies
// the full effect of this batch of deltas; placed at the last position, its relative order against the other ops in the batch matches one-by-one delivery
// (row ops and the state key are unrelated and commutative anyway). Why it carries the **current** projection instead of a historical intermediate:
// during recovery replay, that delta in the log is long no longer the latest fact, and the client wants the final state - skipping intermediates is
// the same thing coalesce does every day.
//
// Trimming to the legacy bound (256) is owned by `clampWorkflowRunsForLegacy`; the reason is in its file header.

import type { ConversationDelta, WorkflowRunsState } from "@spark/shared/forge-protocol-v4";
import { clampWorkflowRunsForLegacy, utf8JsonByteLength } from "@spark/shared/forge-protocol-v4";

function isWorkflowRunDelta(delta: ConversationDelta): boolean {
  return delta.op === "workflowRun.updated" || delta.op === "workflowRun.removed";
}

/**
 * Legacy-consumer encoding of one batch of deltas. When the batch has no `workflowRun.*`, **return the same array as-is**
 * (this path runs on every subscriber of every ingest; it should not build new arrays for unrelated batches).
 *
 * When `workflowRuns` is absent: drop without adding - the projection does not have this key yet, so there is nothing to whole-key replace.
 * The producer side never reaches this (a delta implies state); here it only prevents a `{workflowRuns: undefined}`.
 */
export function encodeConversationDeltasForLegacy(
  deltas: readonly ConversationDelta[],
  workflowRuns: WorkflowRunsState | undefined,
): readonly ConversationDelta[] {
  let lastIndex = -1;
  for (let index = deltas.length - 1; index >= 0; index -= 1) {
    if (isWorkflowRunDelta(deltas[index]!)) {
      lastIndex = index;
      break;
    }
  }
  if (lastIndex < 0) return deltas;

  const replacement: ConversationDelta | null =
    workflowRuns === undefined
      ? null
      : { op: "state.updated", patch: { workflowRuns: clampWorkflowRunsForLegacy(workflowRuns) } };
  const encoded: ConversationDelta[] = [];
  for (let index = 0; index < deltas.length; index += 1) {
    const delta = deltas[index]!;
    if (!isWorkflowRunDelta(delta)) {
      encoded.push(delta);
      continue;
    }
    if (index === lastIndex && replacement !== null) encoded.push(replacement);
  }
  return encoded;
}

// -- 2. The growth upper bound of the ingest fast path --
//
// Today every dwf engine event walks the exact path: clone the projection + `JSON.stringify` the whole wire snapshot once to
// gate on 16MiB. A run has thousands of events, and this item alone is MB-scale repeated overhead, the other half of the same bill as whole-key resending.
// Key-level deltas give "how much this step grew" a cheap and **reliable** upper bound, so most events no longer measure the whole thing.

/** The headroom for the JSON shell (`{"kind":"deltas","deltas":[…]}` and the frame envelope), the same value as the streaming-append fast path. */
const WORKFLOW_RUN_DELTA_ENVELOPE_SLACK_BYTES = 64;

/**
 * The byte growth upper bound of a snapshot when a batch of deltas contains **only** key-level deltas; returns null when any other op is present (exact measurement required).
 *
 * Why the bound holds: everything `workflowRun.updated` writes into the snapshot is inside this op payload (the header key replaced wholesale,
 * entries upserted whole), so the snapshot grows at most by its own size; `workflowRun.removed` only makes the snapshot smaller.
 *
 * An **empty batch** also satisfies this criterion (no op is not a key-level delta), and its growth argument is even stronger: all an event that produces no delta
 * changes in the snapshot is the `seq` number - the headroom is ample. This branch is not a special case; it is exactly what the criterion reads to at its limit,
 * and it is what frees replay events that "reduce idempotently and produce not a single delta" from paying for one whole serialization.
 *
 * The other half, covered by null, is equally part of the contract: when diff cannot recognize a structural change it degrades to whole-key `state.updated`,
 * whose byte count is **not** a growth upper bound (it replaces the whole key; the old value bytes are not in it), and must fall back to the exact
 * path. The criterion is therefore "every op is a key-level delta", not "there is a key-level delta".
 *
 * The headroom is **per batch**, not per op: this one share covers both the JSON shell and the decimal-digit growth of `seq`.
 */
export function workflowRunDeltaGrowthUpperBound(
  deltas: readonly ConversationDelta[],
): number | null {
  for (const delta of deltas) {
    if (delta.op !== "workflowRun.updated" && delta.op !== "workflowRun.removed") return null;
  }
  return utf8JsonByteLength(deltas) + WORKFLOW_RUN_DELTA_ENVELOPE_SLACK_BYTES;
}
