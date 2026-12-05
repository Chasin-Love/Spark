// ============================================================
// The amend-resume import cache
// ============================================================
// Split out of engine/types.ts (that file reached the oxlint max-lines limit): pure data structures, built by the run service reading the predecessor
// journal; the engine only looks the table up.

import type { AskStats, NodeKind, PersonaSpec } from "./types.js";

/**
 * One importable completed ask: the result of the `actorSeq`-th question-and-answer of a named actor in the predecessor run.
 * The array index is the actorSeq (see {@link ImportedActorCandidate.entries}), so no seq is stored here.
 */
export interface ImportedAskEntry {
  /** The predecessor-recorded inputHash (over the instruction body). Compared one by one with this ask hash at runtime; only a match hits. */
  inputHash: string;
  result: unknown;
  stats?: AskStats;
  /**
   * The source-session message count after that ask settled ({@link NodeRecord.messageBoundary}). **Required**:
   * the run service "no-marker predecessor wholly rejected" gate guarantees every importable entry carries a boundary, so the engine side
   * needs no absent branch - a seed truncation without a boundary is meaningless.
   */
  messageBoundary: number;
}

/**
 * The ask **still in flight** when the predecessor stopped (`actorSeq === entries.length`, the running row right after the prefix).
 *
 * It has no result to import; what imports is **the transcript segment it already ran**: if the revision re-issues the same instruction at the same position
 * (`inputHash` matching), the new session continues from here instead of throwing that half conversation away and starting over
 * (see `docs/execution-engine.md` "How the engine consumes the cache").
 */
export interface ImportedInFlightAsk {
  /** The predecessor-recorded inputHash (over the instruction body). Only a match with this ask hash allows continuation. */
  inputHash: string;
  /**
   * The message count of the predecessor **entire settled session** (not the accounting boundary of one ask - an unfinished ask has no boundary to record).
   * It contains both the complete exchanges of the prefix and this unfinished half round, exactly the position a continuation joins.
   */
  messageBoundary: number;
}

/**
 * The importable prefix of a named actor in the predecessor run. Built by the run service from the predecessor journal (purely deterministic, rebuildable).
 */
export interface ImportedActorCandidate {
  /** The predecessor-recorded normalized persona - for the runtime createActor comparison (a mismatch discards the candidate). */
  persona: PersonaSpec;
  /**
   * The longest all-completed-ask prefix, indexed by actorSeq 0..n-1. **May be empty**: a candidate carrying {@link inFlight}
   * often finished none at all (a fan-out revised mid-first-round-in-flight is exactly this shape).
   */
  entries: ImportedAskEntry[];
  /**
   * The ask still in flight when the predecessor stopped (if any). Imported only when the transcript source is the predecessor own row - that half conversation only
   * exists in the predecessor session; a source resolved from an earlier ancestor has only the complete prefix.
   */
  inFlight?: ImportedInFlightAsk;
  /**
   * The transcript-source session id resolved through the `resumed_from` chain. The service guarantees its presence - a candidate with no ancestor on the chain
   * holding that actor session is already discarded service-side (degraded to a brand-new actor), so this is not optional.
   */
  transcriptSourceSessionId: string;
  /**
   * The model pin the predecessor resolved, carried to the driver with the seed. **Effective only when a transcript is truly imported**: an actor
   * with zero hits resolves fresh, carrying no pin (see ensureSession of the scheduler).
   */
  resolvedModel?: string;
}

/** One importable world node (world-read / world-run), matched by content + occurrence order. */
export interface ImportedWorldEntry {
  inputHash: string;
  kind: NodeKind;
  result: unknown;
}

/**
 * The import cache injected into the engine (the amend-resume acceleration structure). **Pure data**: the engine stays zero-I/O; this table is built
 * by the run service reading the predecessor journal.
 * It is not a source of truth - every hit persists a real dwf_node row, and a lost one can be rebuilt from `resumed_from`.
 */
export interface ImportedRunCache {
  /** Key = effective actor name (those unique and non-empty within the predecessor). */
  actors: ReadonlyMap<string, ImportedActorCandidate>;
  /**
   * Key = `inputHash({op, args})`; value = a queue sorted by predecessor listNodes insertion order - the nth occurrence of the same
   * `{op,args}` matches the nth record, and the queue head is the next hit.
   */
  world: ReadonlyMap<string, ImportedWorldEntry[]>;
}

/**
 * The session seed: handed to {@link WorkflowDriver.createActorSession} at a divergent actor first live dispatch,
 * so the new session opens with the source session **full-fidelity transcript prefix** (the "transcript truncation" row of the spec).
 */
export interface ActorSessionSeed {
  /** The transcript-source session (the same-named actor session of the predecessor or an earlier ancestor). */
  sourceSessionId: string;
  /**
   * How many leading messages of the source session to copy = the {@link NodeRecord.messageBoundary} of the last consumed imported ask.
   * The count offset is invariant across prefix copies, so this value is directly usable at any session-holding ancestor on the chain.
   */
  messageCount: number;
  /** The inherited model pin (silently swapping the model under transcript continuation is exactly the identity mutation the pin guards against). */
  resolvedModel?: string;
}
