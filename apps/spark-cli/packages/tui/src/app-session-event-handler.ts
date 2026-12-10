import type { SessionEvent } from "@spark/contracts";
import type { TuiCopy } from "@spark/i18n";
import React from "react";
import { applySessionEventToState } from "./app-events.js";
import { describeSessionEvent } from "./state.js";
import { isSubagentToolMirror } from "./app-subagent-events.js";

type SessionEventHandlers = Parameters<typeof applySessionEventToState>[1];

/**
 * Memory window of applied event ids.
 *
 * Why needed: the cross-turn resident subscription and per-turn `onEvent` deliver the same event **simultaneously**. The mirror itself is
 * immune to duplicate delivery (the shared reducer returns null for the same event just reduced), but the transcript is not -
 * `assistant_message` and the like append unconditionally; double delivery would show the reply twice on screen.
 *
 * Bounded is enough: the two sinks fire back-to-back on the same emit, so duplicates are always adjacent; no need to remember the whole session.
 */
const MAX_REMEMBERED_EVENT_IDS = 2_048;

/**
 * Only lets events of the **main session** into the transcript.
 *
 * Why filtering is required: raw events of actors / child sessions are delivered via `notifyExternalChildSessionEvent` into
 * **the same external sink set of the parent runtime**, keeping **the own sessionId of the child** (the protocol layer uses it to
 * route to the desktop by detached live session). The TUI sink hangs on that set, and per-turn onEvent too,
 * so without filtering, the streaming deltas, tool calls, submit_result and turn_complete of the actor would all be drawn into the main transcript.
 *
 * The dwf progress event itself is a **parent session** event (`session.events.ts:134`, appended to the parent session), so the tool card
 * and the settled completion turn are unaffected - they remain the only two surfaces of the workflow on the TUI.
 *
 * Let it through when the main sessionId is unavailable: rather render a bit too much than blank the whole transcript for a missing id.
 */
export function isMainSessionEvent(
  event: SessionEvent,
  mainSessionId: string | undefined,
): boolean {
  // Tool mirrors deliberately carry the parent's sessionId. They are activity
  // metadata, not parent transcript/tool/usage facts.
  if (isSubagentToolMirror(event)) return false;
  if (!mainSessionId) return true;
  const eventSessionId = typeof event.sessionId === "string" ? event.sessionId : undefined;
  if (eventSessionId === undefined) return true;
  return eventSessionId === mainSessionId;
}

type SessionEventApplierInput = SessionEventHandlers & {
  subscribeSessionEvents?: (sink: (event: SessionEvent) => void) => () => void;
  observeSessionEvent?: (event: SessionEvent) => void;
  copy: TuiCopy;
  getMainSessionId?: () => string | undefined;
  setLastEvent: (event: string) => void;
};

/**
 * The complete entry pipeline: session gate -> dedup -> apply to state.
 *
 * Exported as a pure function (the caller holds the seen-set) instead of staying in the hook, so the **effect** is testable:
 * the regression that an actor turn_complete does not get appended into the main transcript via the fallback can only be proven at the pipeline level,
 * not at the predicate level. Returns whether it was actually applied.
 *
 * The gate ranks before dedup: foreign events should not occupy slots of the dedup window (the window is bounded; being crowded out by actor events
 * would let duplicate deliveries of the main session leak through).
 */
export function applyMainSessionEvent(
  event: SessionEvent,
  applied: Set<string>,
  input: SessionEventApplierInput,
): boolean {
  if (!isMainSessionEvent(event, input.getMainSessionId?.())) return false;
  if (!rememberSessionEvent(applied, event)) return false;
  input.setLastEvent(describeSessionEvent(event));
  applySessionEventToState(event, input, input.copy);
  return true;
}

export function useSessionEventApplier(
  input: SessionEventApplierInput,
): (event: SessionEvent) => void {
  const appliedEventIdsRef = React.useRef<Set<string>>(new Set());
  const applyEvent = React.useCallback(
    (event: SessionEvent) => {
      input.observeSessionEvent?.(event);
      applyMainSessionEvent(event, appliedEventIdsRef.current, input);
    },
    [input],
  );
  useSessionEventSubscription(input.subscribeSessionEvents, applyEvent);
  return applyEvent;
}

/** A stable subscription survives renders; both event sources share the applier. */
export function useSessionEventSubscription(
  subscribe: ((sink: (event: SessionEvent) => void) => () => void) | undefined,
  applyEvent: (event: SessionEvent) => void,
): void {
  const latest = React.useRef(applyEvent);
  latest.current = applyEvent;
  React.useEffect(() => subscribe?.((event) => latest.current(event)), [subscribe]);
}

/**
 * Records this event; returning false means it has already been applied (the caller should skip the whole thing).
 *
 * Events without an id are always let through: rather render a duplicate once than swallow the whole event for a missing key.
 */
export function rememberSessionEvent(applied: Set<string>, event: SessionEvent): boolean {
  const eventId = typeof event.id === "string" && event.id.length > 0 ? event.id : undefined;
  if (eventId === undefined) return true;
  if (applied.has(eventId)) return false;
  applied.add(eventId);
  if (applied.size > MAX_REMEMBERED_EVENT_IDS) {
    // The Set keeps insertion order; the oldest batch goes out first.
    const excess = applied.size - MAX_REMEMBERED_EVENT_IDS;
    let removed = 0;
    for (const id of applied) {
      applied.delete(id);
      removed += 1;
      if (removed >= excess) break;
    }
  }
  return true;
}
