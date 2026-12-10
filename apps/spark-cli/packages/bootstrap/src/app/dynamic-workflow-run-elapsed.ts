// ============================================================
// The active elapsed time of a dwf run (the "time" cell of the completion card)
// ============================================================
// Definition and argument in repo-root docs/dynamic-workflow/transcript-and-notifications.md "How long it took":
// the completion-card elapsed time is **the active time of the whole lineage** - every incarnation of this run, plus every
// incarnation of every predecessor walked up along `resumedFrom`; the gaps between incarnations do not count.
//
// Defect cause (2026-09-21): the elapsed time used to be "the clock of the very process that settled it" (the registry entry
// `completedAt - startedAt`). resume starts a new entry, amendment starts a new runId, and both zero that clock,
// while an amended/resumed incarnation is mostly cache replay - seconds. So a run that worked four hours and was amended once reported "12 seconds",
// while the tokens cell next to it was the whole-lineage total (that cell has counted by lineage since run creation, see execution-engine.md
// "Usage across the lineage"). Two cells answering the same question must count over the same span.
//
// The elapsed time does not need row-accumulation like tokens: the event log already dates every incarnation (`run-started` -> that incarnation
// last event), so this is one **read-only summation** - zero writes, zero migrations, equally true for old runs that predate the upgrade.

import type { JournalStorePort } from "@spark/dynamic-workflow";
import { supportsRunLifeSpans } from "./dynamic-workflow-run-journal.js";

/**
 * The hop cap for walking up a lineage. One amendment is one hop, and a real chain is single-digit; the cap only guards "a `resumedFrom` on a row
 * rewritten by an outside force into a long chain" - reading one run elapsed time must not sweep an arbitrary number of rows.
 */
const LINEAGE_HOP_LIMIT = 64;

/**
 * The active elapsed time (ms) of this run and its lineage, or `undefined` (no evidence of any incarnation).
 *
 * `undefined` and `0` are two different things: the former is "the journal cannot say" (read face absent, run events predate this bookkeeping,
 * rows cleaned up), and the caller falls back to the incarnation it observed itself; the latter is "an incarnation truly exists, but its elapsed time is under 1 ms".
 *
 * The cycle guard is not defensive-programming decoration: `resumedFrom` is metadata frozen at run creation and cannot cycle in theory, but this
 * loop termination depends on **data in the store**, not this-process logic - a row an outside force made self-referential would turn one
 * snapshot read into an infinite loop, and snapshot reads sit on the background tracker polling path.
 */
export function runLineageActiveMs(journal: JournalStorePort, runId: string): number | undefined {
  if (!supportsRunLifeSpans(journal)) return undefined;
  let total = 0;
  let sawLife = false;
  let cursor: string | undefined = runId;
  const visited = new Set<string>();
  for (let hop = 0; cursor !== undefined && hop < LINEAGE_HOP_LIMIT; hop += 1) {
    if (visited.has(cursor)) break;
    visited.add(cursor);
    for (const life of journal.listRunLifeSpans(cursor)) {
      sawLife = true;
      // Clamp to non-negative: the two moments share the source `dwf_event.time_created`, but that is a **wall clock** - one system time sync can
      // make "the last" earlier than "the first". A negative would subtract other incarnations real time from the sum, worse than dropping this one.
      total += Math.max(0, life.lastActivityAt - life.startedAt);
    }
    // Walk up the lineage only, never down supersededBy: an amendment is "the next version of the same work", and the replaced predecessor work
    // is the foundation of this version; the successor in the other direction has nothing to do with this run elapsed time (it has its own card).
    cursor = journal.getRun(cursor)?.resumedFrom;
  }
  return sawLife ? total : undefined;
}
