// ============================================================
// The situation-section **event index**: one pass over the journal events yields every "how long ago"
// ============================================================
// The phase table, the sub-agent roster, and the health faces - the three read faces -
// need times from exactly one source: `StoredEvent.timeCreated`, the moment the event landed in the journal. Node rows
// (`NodeRecord`) carry no time column at all, so "when did this ask start" and "when did it last move"
// can only come from the event track.
//
// This module is that pass, and only that pass: a pure function, no I/O, ignorant of port types. Three consumers
// (-roster-phases / -roster-subagents / -roster) share its product, so one getRunDetail
// reads the events only once - this read face grows more expensive the longer the run, and reading twice pays double for nothing.

import type { StoredEvent } from "@spark/dynamic-workflow";

/**
 * The event types that **count** when asking "is it still moving": the script itself advanced, or some ask advanced.
 *
 * `phase-entered` and `log` are in it, because they are exactly evidence of the **script** moving: a script that runs a stretch of
 * world reads between two asks emits no ask event at all - excluding these would misreport that stretch as stalled.
 *
 * `node-waiting` is deliberately **not** in it: waiting for a slot or a backoff is stall itself; counting it as progress
 * would keep `stalledSince` from ever appearing - and that is the most typical shape of a stall. `concurrency-changed` and
 * `run-stalled` likewise do not count: they are **observations about not moving**, not movement.
 */
const PROGRESS_EVENT_TYPES: ReadonlySet<string> = new Set([
  "node-queued",
  "node-dispatched",
  "node-executing",
  "node-settled",
  "node-progress",
  "phase-entered",
  "log",
  "report",
  "artifact-published",
  "usage-updated",
]);

/**
 * Node **lifecycle** events (phase transitions). `node-progress` is not among them - a finished turn resolution is not a lifecycle
 * transition, verbatim the same discipline as the reducer side; the sub-agent `waiting` criterion is therefore never interrupted by progress events.
 */
const NODE_LIFECYCLE_EVENT_TYPES: ReadonlySet<string> = new Set([
  "node-queued",
  "node-dispatched",
  "node-executing",
  "node-waiting",
  "node-repairing",
  "node-nudged",
  "node-settled",
]);

/** The instance key: `siteId@ordinal`, same shape as the engine `refToString`. */
export function instanceKey(siteId: string, ordinal: number): string {
  return `${siteId}@${ordinal}`;
}

/** What the current ask is waiting for (the observation of the last `node-waiting`, plus the moment this wait began). */
export interface RosterWaitTrace {
  cause: "slot" | "backoff";
  reason?: string;
  retryAfterMs?: number;
  since?: number;
}

/** The traces one node instance left on the event track. */
export interface RosterNodeTrace {
  /** The moment of this-life last `node-dispatched` (`node-queued` clears it: re-queuing is a new life). */
  dispatchedAt?: number;
  /** The type of the last lifecycle event; the sub-agent `waiting` criterion looks only at whether it is `node-waiting`. */
  lastLifecycleType?: string;
  /** Present only when it is waiting right now (any other lifecycle event clears it). */
  wait?: RosterWaitTrace;
  /** The moment of the last `node-progress` **carrying lastTool**. */
  lastToolAt?: number;
  /** The moment of this instance last progress-class event. */
  lastActivityAt?: number;
}

/** The moments a phase was **most recently** entered and left. */
export interface RosterPhaseTrace {
  enteredAt?: number;
  exitedAt?: number;
}

/** One node settlement (in event order); the health face losing streak and cache hits are both computed from this sequence. */
export interface RosterSettlement {
  key: string;
  outcome: string;
  cached: boolean;
}

/** Everything one pass produces. */
export interface RosterEventIndex {
  nodes: ReadonlyMap<string, RosterNodeTrace>;
  phases: ReadonlyMap<string, RosterPhaseTrace>;
  settlements: readonly RosterSettlement[];
  /** The moment of the whole-run last progress-class event. */
  lastProgressAt?: number;
  /** The moment of the last `run-stalled`, with no progress-class event after it; absent otherwise. */
  stalledSince?: number;
  /** The reason and moment of the last `concurrency-changed` (the numeric ceiling comes from the reducer side). */
  concurrencyReason?: string;
  concurrencySince?: number;
}

/**
 * Scan the events once and get every moment the situation section needs.
 *
 * `now` is the moment of this read, used only as an **upper clamp**: a journal can be read on another machine, and a moment later than "now"
 * would render as a negative age - which reads like the tool broke, not like the clock drifted. Events without a timestamp (the old in-memory
 * journal stand-in) always leave the corresponding field absent, never backfilled with `now`: that would mark a whole week-old history as "just now".
 */
export function indexRosterEvents(events: readonly StoredEvent[], now: number): RosterEventIndex {
  const nodes = new Map<string, RosterNodeTrace>();
  const phases = new Map<string, RosterPhaseTrace>();
  const settlements: RosterSettlement[] = [];
  let lastProgressAt: number | undefined;
  let stalledAt: number | undefined;
  let stalledPending = false;
  let concurrencyReason: string | undefined;
  let concurrencySince: number | undefined;
  let lastPhaseName: string | undefined;

  for (const stored of events) {
    const { event } = stored;
    const at = timeOf(stored, now);

    if (PROGRESS_EVENT_TYPES.has(event.type)) {
      lastProgressAt = laterOf(lastProgressAt, at);
      // Any progress at all after a stall observation means the stall is already over - even a progress event without a timestamp:
      // "it moved again" and "when it moved" are two questions, and the former does not depend on the clock.
      stalledPending = false;
    }

    if (event.type === "run-stalled") {
      stalledAt = at;
      stalledPending = true;
      continue;
    }
    if (event.type === "concurrency-changed") {
      concurrencyReason = event.reason;
      concurrencySince = at;
      continue;
    }
    if (event.type === "phase-entered") {
      lastPhaseName = trackPhase(phases, event.name, lastPhaseName, at);
      continue;
    }
    if (!("instance" in event)) continue;

    const key = instanceKey(event.instance.siteId, event.instance.ordinal);
    const trace = nodes.get(key) ?? {};
    if (PROGRESS_EVENT_TYPES.has(event.type)) {
      trace.lastActivityAt = laterOf(trace.lastActivityAt, at);
    }
    if (NODE_LIFECYCLE_EVENT_TYPES.has(event.type)) {
      trackLifecycle(trace, event.type, at);
    }
    if (event.type === "node-waiting") {
      // When already waiting, keep **the moment of entry**: the backoff ladder fires several node-waiting in a row, and what the reader asks is
      // "how long has it been stuck", not "when was the last observation emitted". The reason and retry interval, though, come from the newest one.
      const since = trace.wait?.since ?? at;
      trace.wait = {
        cause: event.cause,
        ...(event.reason === undefined ? {} : { reason: event.reason }),
        ...(event.retryAfterMs === undefined ? {} : { retryAfterMs: event.retryAfterMs }),
        ...(since === undefined ? {} : { since }),
      };
    }
    if (event.type === "node-progress" && event.lastTool !== undefined && at !== undefined) {
      trace.lastToolAt = at;
    }
    if (event.type === "node-settled") {
      settlements.push({ key, outcome: event.outcome, cached: event.cached === true });
    }
    nodes.set(key, trace);
  }

  return {
    nodes,
    phases,
    settlements,
    ...(lastProgressAt === undefined ? {} : { lastProgressAt }),
    ...(stalledPending && stalledAt !== undefined ? { stalledSince: stalledAt } : {}),
    ...(concurrencyReason === undefined ? {} : { concurrencyReason }),
    ...(concurrencySince === undefined ? {} : { concurrencySince }),
  };
}

/**
 * Record a `phase-entered`: it both opens its own stretch and ends the previous **different-named** phase.
 * A same-name re-entry (a back edge) only moves the entry moment forward and does not count as leaving itself. Returns the new "last entered phase name".
 */
function trackPhase(
  phases: Map<string, RosterPhaseTrace>,
  name: string,
  lastPhaseName: string | undefined,
  at: number | undefined,
): string {
  if (lastPhaseName !== undefined && lastPhaseName !== name && at !== undefined) {
    const previous = phases.get(lastPhaseName);
    if (previous !== undefined) previous.exitedAt = at;
  }
  // Take the most recent entry, not the first: for a phase looped through three times by back edges, the question is "how long has this lap been in".
  // Re-entry clears the previous lap leave moment - it is open again right now.
  phases.set(name, at === undefined ? {} : { enteredAt: at });
  return name;
}

/** Record a lifecycle event: re-queuing clears the previous-life dispatch moment; any non-waiting event clears the wait. */
function trackLifecycle(trace: RosterNodeTrace, type: string, at: number | undefined): void {
  trace.lastLifecycleType = type;
  if (type !== "node-waiting") trace.wait = undefined;
  if (type === "node-queued") trace.dispatchedAt = undefined;
  if (type === "node-dispatched" && at !== undefined) trace.dispatchedAt = at;
}

/**
 * The event persistence moment. Absent, non-finite, and non-positive values all read as "no clock" - `0` is 1970,
 * which can only be an unfilled field somewhere, never a real moment.
 */
function timeOf(stored: StoredEvent, now: number): number | undefined {
  const time = stored.timeCreated;
  if (typeof time !== "number" || !Number.isFinite(time) || time <= 0) return undefined;
  return Math.min(time, now);
}

/** The later of two moments that may each be absent. */
export function laterOf(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.max(left, right);
}
