// ============================================================
// The run-level seat gate: pressing this runs own concurrency ceiling onto the **next model request**
// ============================================================
// docs/dynamic-workflow/concurrency.md "Retuning a live run". The scheduler is the first execution point, but it looks
// at the ceiling only at dispatch time, and one ask is a sub-agents whole round, easily minutes - to a run already with eight in-flight asks
// "at most two", the scheduler alone would wait for six asks to finish before seeing it. This gate is the second execution point: excess sub-agents
// **stop before their next turn step** after finishing the request in hand, losing neither session, transcript, nor their place in the run.
//
// Three disciplines:
//   1. **Pure**: no clock reads, no I/O, no subscriptions. Both facts (who has an in-flight ask, who has a tool running) are fed in by
//      the driver existing observation faces (startAsk / emit in workflow-driver.ts,
//      the in-flight count in workflow-driver-tool-activity.ts); the gate keeps no second ledger of its own.
//   2. **Zero shared state with the scheduler**, and the two never call each other. What keeps them consistent is arithmetic: `activeAsks = working +
//      parked` - a parked sub-agents ask is still alive and still counts in the scheduler ceiling. So while anyone is parked,
//      `activeAsks >= limit`, and the scheduler cannot dispatch a new ask - it can never cut in front of a parked one.
//   3. **Ceiling >= 1 => never deadlocks**: parking presupposes "more workers than the ceiling", so somebody is always working;
//      while the FIFO is non-empty, the last seat cannot be empty.
//
// Tool-side requests **never** park (the same doc section on why tool-own requests never park): that sub-agent is already at
// work and already holds a seat; making its WebSearch queue behind itself is queueing for its own benefit. The admission call carries only `{model}`,
// which cannot tell request kinds apart, so the gate reads the fact the driver already keeps for this sub-agent - whether it has a tool running right now.

import type { ModelRequestAdmission } from "@spark/contracts";
import { refToString, type InstanceRef } from "@spark/dynamic-workflow";

/** The one sub-agent fact the gate asks of the driver (implemented in workflow-driver-tool-activity.ts). */
export interface SeatGateSubagent {
  /** How many tool calls are running right now; > 0 means this request is tool-side and passes directly. */
  toolsInFlight(): number;
}

/** The two counts of the gate right now (the observation face: the assertion of `activeAsks = working + parked` reads it). */
export interface SeatGateStats {
  limit: number;
  working: number;
  parked: number;
}

export interface WorkflowRunSeatGate {
  /**
   * Swap the ceiling. After a raise, admit by FIFO up to the new ceiling at once; a lower recalls nobody - the excess finish the request
   * in hand and park themselves at the next turn step.
   */
  setLimit(limit: number): void;
  /** An ask was dispatched to this sub-agent (the same moment as driver.startAsk). */
  askStarted(key: string, instance: InstanceRef): void;
  /** The engine recorded `node-settled` for this instance (the **only** end of an ask, see emit in workflow-driver.ts). */
  askSettled(instance: InstanceRef): void;
  /**
   * Wrap a sub-agents admission port into the "seat first, governor after" one. Absent `inner` means this runtime
   * was never gate-constrained (an assembly without a governor port), and the gate does not mint one out of thin air - the two gates are either both
   * present or both absent.
   */
  wrap(
    key: string,
    subagent: SeatGateSubagent,
    inner: ModelRequestAdmission | undefined,
  ): ModelRequestAdmission | undefined;
  stats(): SeatGateStats;
}

/** One in the FIFO: its key, the two ports that release it, and the hand that removes the abort listener. */
interface ParkedSeat {
  key: string;
  grant: () => void;
  refuse: (reason: unknown) => void;
}

export function createWorkflowRunSeatGate(input: { limit: number }): WorkflowRunSeatGate {
  let limit = Math.max(1, Math.floor(input.limit));
  /** Sub-agents with an in-flight ask and **not** parked. Moved out the moment they park, added back when admitted. */
  const working = new Set<string>();
  /** Sub-agents waiting for a seat, first come first served. */
  const parked: ParkedSeat[] = [];
  /** `refToString(instance)` -> the sub-agent key: an asks end carries only the instance, and without a way back to the sub-agent no seat can be freed. */
  const instances = new Map<string, string>();

  const parkedIndexOf = (key: string): number => parked.findIndex((seat) => seat.key === key);

  /** Admit by FIFO while seats remain. Admitting is "entering working", not "being handed a ticket" - a seat is a working slot. */
  const unpark = (): void => {
    while (working.size < limit && parked.length > 0) {
      const seat = parked.shift()!;
      working.add(seat.key);
      seat.grant();
    }
  };

  /** Whether this request must pass a seat: only a sub-agent "with an in-flight ask and no tool running" is a turn step. */
  const needsSeat = (key: string, subagent: SeatGateSubagent): boolean =>
    working.has(key) && subagent.toolsInFlight() === 0;

  const acquireSeat = async (key: string, signal: AbortSignal | undefined): Promise<void> => {
    // Within the ceiling: pass in place, touching no state. A run never lowered by retune always walks this branch - the fast path unchanged, word for word.
    if (working.size <= limit) return;
    if (signal?.aborted === true) throw signal.reason;
    working.delete(key);
    return await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const index = parkedIndexOf(key);
        if (index >= 0) {
          parked.splice(index, 1);
          // **Dequeue means back to working**: inside this gate, "not in parked" has exactly one meaning, working. What aborts
          // is **this request**, not necessarily this ask - the driver-side transient re-drive, stream recovery, any per-request signal
          // can arrive here while the ask is still alive. Left outside both sets, every later turn request of its would pass
          // gateless because `needsSeat` is false, and it would never be counted into working again: the ceiling would quietly drift upward.
          //
          // Adding back can push working above the ceiling for a moment, a legal transient (same shape as the moment of lowering): the next
          // one to raise a turn request parks as usual, and the counts converge right away. When a real settlement follows the abort, askSettled
          // `working.delete`s successfully and calls unpark, whose `working.size < limit` guard blocks
          // "freeing a seat it never held" - at parking time working >= limit, adding back makes >= limit+1,
          // and after the delete it is still >= limit, so nobody is admitted.
          working.add(key);
        }
        reject(signal?.reason);
      };
      const seat: ParkedSeat = {
        key,
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        refuse: (reason) => {
          signal?.removeEventListener("abort", onAbort);
          reject(reason);
        },
      };
      parked.push(seat);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  return {
    setLimit: (next) => {
      limit = Math.max(1, Math.floor(next));
      unpark();
    },

    askStarted: (key, instance) => {
      instances.set(refToString(instance), key);
      // A parked sub-agent cannot receive a new ask (its turn is stuck in acquire, and engine-side actor.current is still held),
      // but both sets holding the same key would count it as two people - rather block it once here.
      if (parkedIndexOf(key) >= 0) return;
      working.add(key);
    },

    askSettled: (instance) => {
      const ref = refToString(instance);
      const key = instances.get(ref);
      if (key === undefined) return;
      instances.delete(ref);
      const parkedIndex = parkedIndexOf(key);
      if (parkedIndex >= 0) {
        // A parked ask ending: **no seat freed** (it never held one), or this one would be counted twice.
        // It can only be an engine-initiated cancel (a parked turn is stuck in acquire and can report no turn final state), and that path
        // calls driver.cancelAsk first (whose abort rejects the wait above) before recording node-settled, so in the normal order it
        // can no longer be found here. Arriving out of order, reject the wait along, lest an unwanted ask be admitted later.
        const [seat] = parked.splice(parkedIndex, 1);
        seat?.refuse(new Error("workflow ask settled while waiting for a concurrency seat"));
        return;
      }
      if (!working.delete(key)) return;
      unpark();
    },

    wrap: (key, subagent, inner) => {
      if (inner === undefined) return undefined;
      return {
        // Fast path: this request must pass a seat, and the seats are full => a miss. The runner therefore fires `model_request_queued`,
        // and the driver reports `askWaiting(slot)` - verbatim the same one as a wait caused by the shared cap; no new vocabulary needed.
        tryAcquire: (request) => {
          if (needsSeat(key, subagent) && working.size > limit) return undefined;
          return inner.tryAcquire?.(request);
        },
        // The order is payload-bearing: seat **first**, governor **after**. Reversed, a sub-agent that should park would first hold
        // a governor ticket, then sleep at the gate - a ticket useless to everyone.
        acquire: async (request) => {
          if (needsSeat(key, subagent)) await acquireSeat(key, request.signal);
          return await inner.acquire(request);
        },
      };
    },

    stats: () => ({ limit, working: working.size, parked: parked.length }),
  };
}
