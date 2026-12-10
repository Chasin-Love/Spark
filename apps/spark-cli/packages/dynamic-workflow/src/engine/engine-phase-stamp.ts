/**
 * The two stamping functions of the birth-phase coordinate (docs/dynamic-workflow/presentation.md addendum 2026-09-09).
 *
 * Split reason: engine.ts hit the oxlint max-lines limit (400 lines). These two were chosen over others because they
 * are one close family - the only two writers of the same `instancePhases` table (instance `siteId@ordinal` -> the phase name at its **birth**),
 * two readers, one stamping events, one backfilling the phase into `ProviderStop` details, and both are pure functions: the table is owned by the caller (the engine)
 * and written at mint points; this file only reads. The public surface is still used by engine.ts alone.
 */

import type { RunEvent } from "./types.js";
import { refToString, WorkflowError } from "./types.js";

/** The instance key (`siteId@ordinal`) -> the phase name at its birth. A read-only view of the engine `instancePhases`. */
export type InstancePhases = ReadonlyMap<string, string>;

/**
 * Backfills the birth phase into **birth events**: an actor `actor-created` looks up by actor, a node `node-queued`
 * by instance, and a cache-hit `node-settled { cached: true }` likewise by instance - a hit node
 * has no queued, and that settle is its birth event. Every other event is **returned as-is**: the scheduler other emission points change zero,
 * reducers carrying the value forward by the `actorSiteId` precedent.
 *
 * The ask `node-dispatched` is the only exception, repeating its own birth facts (the same-named event of types.ts), so
 * both phase names are backfilled here: `phaseName` by instance, `actorPhaseName` by its actor, both looked up in
 * the same birth table, hence verbatim identical to the instance `node-queued` and the actor `actor-created`. Backfilled only with `actor`
 * present - a world-read dispatch has no subagent and stays bare.
 *
 * It is not "the current phase when this event is emitted": a node-queued may be postponed by a hold rule past the next marker,
 * while the birth moment was in the previous phase; a dispatch can further be stuck behind the concurrency bound until the script has walked several markers on.
 */
export function stampBirthPhase(event: RunEvent, instancePhases: InstancePhases): RunEvent {
  if (event.type === "actor-created") {
    const phaseName = instancePhases.get(refToString(event.actor));
    return phaseName === undefined ? event : { ...event, phaseName };
  }
  if (event.type === "node-queued") {
    const phaseName = instancePhases.get(refToString(event.instance));
    return phaseName === undefined ? event : { ...event, phaseName };
  }
  if (event.type === "node-dispatched" && event.actor !== undefined) {
    const phaseName = instancePhases.get(refToString(event.instance));
    const actorPhaseName = instancePhases.get(refToString(event.actor));
    if (phaseName === undefined && actorPhaseName === undefined) return event;
    return {
      ...event,
      ...(phaseName === undefined ? {} : { phaseName }),
      ...(actorPhaseName === undefined ? {} : { actorPhaseName }),
    };
  }
  if (event.type === "node-settled" && event.cached === true) {
    const phaseName = instancePhases.get(refToString(event.instance));
    return phaseName === undefined ? event : { ...event, phaseName };
  }
  // The arrival of a hole is also a birth (docs/execution-engine.md "Holes"): the ordinal is minted in the same family as nodes, the birth
  // phase from the same table - with no row, the event is its only coordinate.
  if (event.type === "hole-reached") {
    const phaseName = instancePhases.get(refToString(event.instance));
    return phaseName === undefined ? event : { ...event, phaseName };
  }
  return event;
}

/**
 * Backfills the **birth phase** of the subagent triggering the stop into `ProviderStop` (docs/execution-engine.md
 * "Notification wording", the `phase=`): the driver knows only the actor ref, the phase only the engine (the same table as `phaseName`
 * on the event stream). No providerStop, no subagent, phase already present, or the ref born before any `phase()`
 * marker -> returned as-is.
 */
export function enrichProviderStopPhase(
  error: WorkflowError,
  instancePhases: InstancePhases,
): WorkflowError {
  const details = error.providerStop;
  if (details === undefined || details.subagent === undefined || details.phase !== undefined) {
    return error;
  }
  const phase = instancePhases.get(details.subagent);
  if (phase === undefined) return error;
  return new WorkflowError(error.code, error.message, {
    providerStop: { ...details, phase },
    cause: (error as { cause?: unknown }).cause,
  });
}
