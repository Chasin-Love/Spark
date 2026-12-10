/**
 * The options vocabulary of the journal read side (docs/execution-engine.md "Reading the journal").
 *
 * A run table grows with everything it did: one node row per call, ask answers and world-read results in
 * `result_json`, and each report item is even stored twice (the node row + the payload of the `report` event). So no reader
 * may "read the whole table into memory and filter": every read states what it wants, with filtering, counting and grouping done at the storage layer.
 *
 * The options are **required** rather than defaulted: a whole-table read must write `"all"` at the call site, so it stays visible
 * in code review and in grep, never sneaking back in through a default parameter.
 *
 * Its own module: types.ts sits at the oxlint max-lines limit (400 lines).
 */

import type { NodeKind, RunEvent } from "./types.js";

/** The event-type vocabulary (the `dwf_event.type` column). */
export type RunEventType = RunEvent["type"];

/**
 * All node kinds. `Record<NodeKind, true>` makes an added kind fail compilation here instead of being quietly
 * missed by a hand-written list - the "everything except X" sets like {@link NON_REPORT_NODE_KINDS} all derive from it.
 */
const NODE_KIND_SET: Record<NodeKind, true> = {
  ask: true,
  "world-read": true,
  "world-run": true,
  report: true,
  artifact: true,
};

export const NODE_KINDS: readonly NodeKind[] = Object.keys(NODE_KIND_SET) as NodeKind[];

/** Every kind except `report`: used by readers that read "what this run did" without touching report items. */
export const NON_REPORT_NODE_KINDS: readonly NodeKind[] = NODE_KINDS.filter(
  (kind) => kind !== "report",
);

/** Node-list read. Rows ascend by `id` (insertion order); `limit` applies after filtering. */
export interface ListNodesOptions {
  /** Return only rows of these kinds (`kind in (...)`); `"all"` = unfiltered. An empty array yields an empty list. */
  kinds: readonly NodeKind[] | "all";
  /** false = do not read `result_json`; `result` is absent on the returned rows (other columns as usual). */
  withResult: boolean;
  /** The maximum rows returned; unlimited by default. */
  limit?: number;
  /**
   * The upper bound of result bytes: rows are taken in row order, and taking one more row that would push the sum of serialized
   * `result` bytes over it ends the read; the first row is always included. Meaningful only with `withResult: true`. The terminal snapshot uses it to bound "the first 256 reports"
   * within 8 MiB at the same time - a count cap alone cannot govern bytes.
   */
  maxResultBytes?: number;
}

/** Single-row node read. Reads the whole row by default: a point lookup is not a whole-table read, and only a reader comparing hashes needs the result skipped. */
export interface GetNodeOptions {
  /** false = do not read `result_json`; `result` is absent on the returned row. */
  withResult: boolean;
}

/** Subagent-list read. Rows ascend by `id` (insertion order). */
export interface ListActorsOptions {
  /** Return only rows of this name (`name = ?`); unfiltered by default. */
  name?: string;
  /** false = do not read `persona_json`; `persona` is absent on the returned rows. */
  withPersona: boolean;
}

/**
 * Event-list read (cursor = journal sequence). Events ascend by sequence; the `types` filter applies before cursor and
 * `limit`, so pagination runs over the filtered sequence.
 */
export interface ListEventsOptions {
  /** Return only events of these types (`type in (...)`); `"all"` = unfiltered. An empty array yields an empty list. */
  types: readonly RunEventType[] | "all";
  /**
   * How far a `report` event `item` is read. `{limit: N}`: every `report` event of this run **after the Nth** by sequence
   * is still returned, but without `item` - instance, `artifactId`, birth-phase fields and time all kept.
   * Stripping happens at the storage layer (SQLite `json_remove`); a stripped item never enters the JS heap. An absent `item` can
   * only be a stripped one: `report(undefined)` is rejected inside the engine.
   *
   * Ranking counts by the sequence of **all report events of this run**, independent of `types` / cursor / `limit` -
   * "the Nth report" is a fact of the run, unchanged by where a page starts.
   */
  reportItems: "all" | { limit: number };
  /** Return only events with sequence **strictly greater than** this value. The cursor is "the last sequence already read", not an offset. */
  afterSequence?: number;
  /** The maximum entries returned per page; unlimited by default. */
  limit?: number;
}

/** The entire event log, report items unstripped: only for readers that truly replay every event byte by byte (and tests). */
export const ALL_EVENTS: ListEventsOptions = { types: "all", reportItems: "all" };
