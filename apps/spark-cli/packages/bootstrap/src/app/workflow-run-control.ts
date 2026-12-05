// ============================================================
// The live control face of a run: one command lands on both the engine and the seat gate
// ============================================================
// docs/dynamic-workflow/concurrency.md "The control path". The two execution points of an in-flight run live in different
// layers - the scheduler in the engine (`@spark/dynamic-workflow`), the seat gate below the driver (this package) - and the side issuing commands
// (the run service `retuneConcurrency`) can reach neither: the engine exists only after the harness assembles the subprocess,
// and the gate is built by launch.
//
// So the run service first mints an **empty** handle into the registry entry, and each side wires itself up at the moment of its own birth:
// the harness gets `bind(engine)` (passed in through the same seam as `signal`), launch gets `bindSeatGate(gate)`.
// The handle itself judges nothing: liveness, no-op semantics and persistence all live in the engine `setMaxConcurrency`; the gate follows
// with its ceiling only after the engine says "this really changed" - so the two execution points cannot disagree.
//
// The order is payload-bearing: **engine first**. The engine boolean is the adjudication of this command (already settled / value unchanged => false, nothing
// happened); had the gate swapped its ceiling first, an already settled run would be left with an in-memory ceiling disagreeing with its journal row.

import type { FillHoleResult, HoleFill, OpenHole } from "@spark/dynamic-workflow";
import type { RunControlBinding } from "@spark/dynamic-workflow-runtime";
import type { WorkflowConcurrencyPort } from "./workflow-concurrency-governor.js";
import type { WorkflowRunSeatGate } from "./workflow-seat-gate.js";

export interface WorkflowRunControl extends RunControlBinding {
  /**
   * Change this runs own concurrency ceiling in place. Returns **whether it really changed**: `false` means nothing happened - the engine not
   * wired up yet (the few microtasks before launch), the run already settled, or the new value equals the current one. The caller falls back by it.
   */
  setMaxConcurrency(maxConcurrency: number): boolean;
  /**
   * Wire up after launch has built the seat gate; absent means this run has the scheduler as its only execution point. What launch passes in is not the gate
   * itself, but the hand "swap the gate ceiling + re-register this runs ceiling on the governor" (docs/dynamic-workflow/
   * concurrency.md "The control path"), so one retune moves both the gate and the growth ceiling.
   */
  bindSeatGate(gate: Pick<WorkflowRunSeatGate, "setLimit">): void;
  /**
   * Deliver to a waiting hole its function body from the effective script (the engine section of docs/execution-engine.md).
   * Returns `undefined` while the engine is not wired up yet - synonymous with the `setMaxConcurrency` false: no engine to command at this moment,
   * and the caller (the completion service) reports `hole_not_waiting` by it. A hole has the engine as its only execution point; the gate does not take part.
   */
  fillHole(fill: HoleFill): FillHoleResult | undefined;
  /**
   * The holes the engine is parked on right now (the sole source of the snapshot projection `waiting`, docs/execution-engine.md "The run
   * snapshot"). Returns `undefined` while the engine is not wired up yet, the same thing as "no engine waiting" to a read face.
   */
  openHoles(): readonly OpenHole[] | undefined;
}

/** The engine facet the control face holds: two commands (ceiling, completion) and one query (parked holes). */
type BoundEngine = Parameters<RunControlBinding["bind"]>[0];

export function createWorkflowRunControl(): WorkflowRunControl {
  let engine: BoundEngine | undefined;
  let seatGate: Pick<WorkflowRunSeatGate, "setLimit"> | undefined;
  return {
    bind: (bound) => {
      engine = bound;
    },
    fillHole: (fill) => engine?.fillHole(fill),
    openHoles: () => engine?.openHoles(),
    bindSeatGate: (gate) => {
      seatGate = gate;
    },
    setMaxConcurrency: (maxConcurrency) => {
      if (engine === undefined) return false;
      if (!engine.setMaxConcurrency(maxConcurrency)) return false;
      seatGate?.setLimit(maxConcurrency);
      return true;
    },
  };
}

/**
 * The hand launch gives {@link WorkflowRunControl.bindSeatGate}: one retune swaps the seat gate ceiling,
 * and re-registers this runs ceiling on the process-level governor (raising the growth ceiling of the keys this run used,
 * docs/dynamic-workflow/concurrency.md "The governor"). Governor absent means gate only.
 */
export function runBoundTarget(
  seatGate: Pick<WorkflowRunSeatGate, "setLimit">,
  concurrency: Pick<WorkflowConcurrencyPort, "setRunBound"> | undefined,
  runId: string,
): Pick<WorkflowRunSeatGate, "setLimit"> {
  return {
    setLimit: (limit) => {
      seatGate.setLimit(limit);
      concurrency?.setRunBound(runId, limit);
    },
  };
}
