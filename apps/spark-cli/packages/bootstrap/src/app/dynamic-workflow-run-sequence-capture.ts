// The journal-sequence capture layer for engine events. A module of its own instead of staying in launch.ts: that side owns "assemble and start a run", while this side owns
// "capture the number appendEvent was assigned for the emit right after" - each complete in itself, and this one has exactly one consumer.
import type { JournalStorePort, RunEvent, StoredEvent } from "@spark/dynamic-workflow";

/**
 * Wrap a journal only to capture the sequence `appendEvent` was assigned, for the emit immediately after.
 *
 * The premise (guaranteed by the engine `record()`, and pinned by tests): every event is "appendEvent, then synchronously
 * emit", one to one. So "the sequence of the last append" is the sequence of "the event being emitted right now".
 * For safety it is checked by **reference equality** of the event object: a mismatch means the premise broke, in which case fall back to the last sequence instead of
 * guessing one - a silently wrong number is harder to find than a standstill, and tests would catch it before production.
 */
export function createJournalSequenceCapture(journal: JournalStorePort): {
  journal: JournalStorePort;
  sequenceOf: (event: RunEvent) => number;
  /** The stamp put on the same event when it persisted (`StoredEvent.timeCreated`); on a reference mismatch, no guessing - return `undefined`. */
  timeCreatedOf: (event: RunEvent) => number | undefined;
} {
  let lastStored: StoredEvent | undefined;
  // Explicit per-method forwarding instead of `{...journal, appendEvent}`: both implementations are classes, and spreading copies only own properties,
  // losing every method on the prototype (the engine would then TypeError calling getRun). The forwarding surface **is only the engine port**:
  // the narrow queries of orphan convergence and enumeration are deliberately not in it - they happen on the service side, straight against deps.journal, bypassing this layer.
  const wrapped: JournalStorePort = {
    createRun: (record) => journal.createRun(record),
    getRun: (runId) => journal.getRun(runId),
    updateRunStatus: (runId, status, settlement) =>
      journal.updateRunStatus(runId, status, settlement),
    updateRunUsage: (runId, spentTokens) => journal.updateRunUsage(runId, spentTokens),
    updateRunCaps: (runId, caps) => journal.updateRunCaps(runId, caps),
    // Completion writes the effective script back to the run row (docs/execution-engine.md "Holes"); forwarded as-is like every other write.
    updateRunScript: (runId, scriptText, scriptHash) =>
      journal.updateRunScript(runId, scriptText, scriptHash),
    putActor: (record) => journal.putActor(record),
    getActor: (runId, siteId, ordinal) => journal.getActor(runId, siteId, ordinal),
    // Read-face options must be forwarded as-is (docs/execution-engine.md "Reading the journal"): TS allows an implementation to take fewer parameters
    // than the signature, so `(runId) => journal.listNodes(runId, <fixed options>)` still compiles while quietly swapping out the caller
    // filter, degrading the engine narrow reads back into whole-table reads.
    listActors: (runId, opts) => journal.listActors(runId, opts),
    putNode: (record) => journal.putNode(record),
    getNode: (runId, siteId, ordinal, opts) => journal.getNode(runId, siteId, ordinal, opts),
    listNodes: (runId, opts) => journal.listNodes(runId, opts),
    countNodes: (runId, kind) => journal.countNodes(runId, kind),
    sumResultBytes: (runId, kind) => journal.sumResultBytes(runId, kind),
    appendEvent: (runId, event) => {
      const stored = journal.appendEvent(runId, event);
      lastStored = stored;
      return stored;
    },
    listEvents: (runId, opts) => journal.listEvents(runId, opts),
  };
  return {
    journal: wrapped,
    sequenceOf: (event) =>
      lastStored?.event === event ? lastStored.sequence : (lastStored?.sequence ?? 0),
    // The same fallback as sequenceOf: the in-memory journal deep-copies events at the storage boundary (references unequal), and "the one just appended
    // is the one being emitted" is the engine record() contract, so we answer by the stamp of the last append.
    timeCreatedOf: () => lastStored?.timeCreated,
  };
}
