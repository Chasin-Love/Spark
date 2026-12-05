// ============================================================
// Dynamic Workflow Run Service: retune the concurrency ceiling of a live run in place
// ============================================================
// docs/dynamic-workflow/concurrency.md "Retuning a live run". This is the implementation body of `DynamicWorkflowRunPort.
// retuneConcurrency`, deliberately living apart from the three launch entries (dynamic-workflow-run-submit.ts): those three
// each **mint a run**; this one mints no run at all - it only sends a command to the one already in flight.
//
// The two rejections are judged in **different places**, which is exactly what keeps them apart:
//   - `unchanged` is this module own answer, read from the ceiling the service holds right now, decided before the handle is called;
//   - so the engine setter has only one reason to say false - the run settled between those two steps - and the port reports it as `not_live`.
//
// The order is load-bearing too: the handle first (the engine swaps caps + writes the row + records the event + the gate swaps the ceiling, one synchronous slice), and only on success touch
// the service own in-memory copy. The reverse would leave an in-memory ceiling disagreeing with the `dwf_run` row at the exact moment the run settles,
// and the snapshot and detail faces read exactly that copy.

import type {
  DynamicWorkflowRunRetuneRequest,
  DynamicWorkflowRunRetuneResult,
} from "@spark/contracts";
import type { JournalStorePort } from "@spark/dynamic-workflow";
import type { RunRegistryEntry } from "./dynamic-workflow-run-observation.js";
import { normalizeRunConcurrency } from "./workflow-default-concurrency.js";

/** The service internal state this module borrows; all references - this file holds no state of its own. */
export interface DynamicWorkflowRunRetuneContext {
  runs: Map<string, RunRegistryEntry>;
  journal: JournalStorePort;
  /** The same function as the caps default and the two read-face criteria (see the run service `defaultConcurrency`). */
  defaultConcurrency: () => number;
}

export function retuneRunConcurrency(
  ctx: DynamicWorkflowRunRetuneContext,
  request: DynamicWorkflowRunRetuneRequest,
): DynamicWorkflowRunRetuneResult {
  const defaultConcurrency = ctx.defaultConcurrency();
  // `null` = default concurrency = lift this-run own bound. The **same** rule as at submission (floor, at least 1, no upper cap;
  // the tool layer already floored once so the reply can name the value about to take effect, and the port doing it again is the port own contract - the two necessarily agree).
  const next = normalizeRunConcurrency(request.maxConcurrency ?? undefined, defaultConcurrency);

  const entry = ctx.runs.get(request.runId);
  if (entry === undefined || entry.terminal !== undefined || entry.control === undefined) {
    // This service holds no such live entry: a run that never belonged to this process, a run settled long ago, or a
    // no-control-face entry left from before the upgrade. For the caller all three mean the same next step - do a real amendment.
    return { ok: false, reason: "not_live" };
  }

  // The ceiling in effect right now: **with an entry, read the entry** (all three entry-building roads write the value); only a cold row falls back to the journal.
  // Both missing can only be a wiring anomaly in the few microtasks between submit and createRun - read it as "running at the default concurrency".
  const current =
    entry.maxConcurrency ??
    ctx.journal.getRun(request.runId)?.caps.maxConcurrency ??
    defaultConcurrency;
  if (current === next) return { ok: false, reason: "unchanged", current };

  if (!entry.control.setMaxConcurrency(next)) {
    // The entry is still there yet the engine says nothing changed: the run settled between the liveness check and this line (a race), or the engine is not wired up yet
    // (those few microtasks before launch). Both mean "cannot retune in place at this moment".
    return { ok: false, reason: "not_live", current };
  }
  // Move the in-memory copy along: the snapshot reads `entry.maxConcurrency ?? row`, entry first - not moving it would keep reporting the submission-time number after the retune,
  // and `AmendWorkflow` resolveInput reads exactly this snapshot to decide "what to carry over".
  entry.maxConcurrency = next;
  return { ok: true, maxConcurrency: next, previous: current, defaultConcurrency };
}
