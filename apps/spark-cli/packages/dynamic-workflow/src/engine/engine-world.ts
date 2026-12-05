/**
 * engine.ts hit the oxlint max-lines limit (400 lines); the admission-settlement path of world nodes (world-read / world-run)
 * and the close / recovery seams of the amend-resume import cache are split into this file; the public surface is still exported from engine.ts.
 *
 * The free functions read and write engine state through the {@link EngineState} seam; WorkflowEngine.worldRead is only a thin delegate,
 * closing is triggered by the scheduler via SchedulerHost, and recovery is called in the resume branch of the engine constructor.
 */

import { canonicalJson, inputHash } from "./hash.js";
import { heldResolution } from "./replay-order.js";
import { boundWorldReadInput } from "./world-read-input.js";
import { hashMismatch } from "./hash-mismatch.js";
import type { EngineState } from "./engine-state.js";
import type {
  InstanceRef,
  JournalStorePort,
  NodeKind,
  WorkflowErrorJson,
  WorldReadInput,
  WorldReadOp,
} from "./types.js";
import { refToString, WorkflowError } from "./types.js";

export function readWorld(
  state: EngineState,
  siteId: string,
  op: WorldReadOp,
  args: unknown[],
): Promise<unknown> {
  if (state.isRunSettled()) return Promise.reject(state.runError());
  const ordinal = state.nextOrdinal(siteId);
  const instance: InstanceRef = { siteId, ordinal };
  // inputHash covers `{op, args}` (not the single-argument `{op, arg}`). This is an **intentional payload deformation**:
  // in an old journal (written before multi-argument world-read), every world-read hit would mismatch inputHash and fail the run loudly with
  // InputHashMismatch. Acceptable - v1 resume already requires the script text to be byte-identical
  // (script_hash), and a script whose facade surface predates multi-argument world-read is not the script to be resumed.
  // Written here because the failure point is at resume, far from this line.
  const hash = inputHash({ op, args });
  // The bounded `{op, args}`: written at the same admission as the hash,
  // and carried verbatim in the settle upsert - putNode is a whole-row replacement, and missing one spot erases it back to NULL.
  const input = boundWorldReadInput(op, args);

  const recorded = state.journal.getNode(state.runId, siteId, ordinal);
  if (recorded !== undefined) {
    if (recorded.inputHash !== hash) {
      const err = hashMismatch(instance, recorded.inputHash, hash);
      state.failRun(err);
      return Promise.reject(err);
    }
    // A completed hit short-circuits (journaling world reads immunizes resume against disk changes between the run and the resume).
    // The release point passes the replay-order gate: a world read inside a fan-out branch is likewise what someone continuation is waiting for,
    // and releasing by admission order would misplace the ordinals after the join (docs/execution-engine.md "Replaying the settle order").
    if (recorded.status === "completed") {
      return heldResolution(state.holdForReplay, instance, () => {
        state.record({ type: "node-settled", instance, outcome: "ok", cached: true });
        return recorded.result;
      });
    }
    if (recorded.status === "failed") {
      return heldResolution(state.holdForReplay, instance, () => {
        state.record({
          type: "node-settled",
          instance,
          outcome: "failed",
          cached: true,
          error: recorded.error,
        });
        throw WorkflowError.fromJSON(recorded.error!);
      });
    }
    // status === "running": crashed mid-execution, falling through to re-execute live below.
  }

  // op "run" is an effect rather than a read, journaled as its own kind (world-run): isomorphic mechanism, honest audit surface. Other ops stay world-read.
  const kind: NodeKind = op === "run" ? "world-run" : "world-read";

  // amend-resume: this run journal has no such row, and only then is the import cache consulted (journal replay always wins -
  // when a revision run crashes and resumes itself, consumed hits are already real rows, and replaying them must not move the cursor again).
  // A hit writes a completed record of the same shape as settleWorldRead + emits node-settled(cached),
  // **without calling the driver**: the effect of a world-run is never silently replayed.
  // After the cache closed, the table is no longer consulted (and the cursor no longer advanced): the command text is unchanged, but the world it reads may have been rewritten by some live subagent.
  // rewritten.
  const imported = state.importClosed() ? undefined : state.importedWorld.take(hash);
  if (imported !== undefined) {
    state.journal.putNode({
      runId: state.runId,
      siteId,
      ordinal,
      kind,
      inputHash: hash,
      input,
      status: "completed",
      result: imported.result,
    });
    state.record({ type: "node-settled", instance, outcome: "ok", cached: true });
    return Promise.resolve(imported.result);
  }

  // A live world-read: not subject to actor FIFO / concurrency bounds (harness IO).
  if (state.isRunSettled()) return Promise.reject(state.runError());
  // A live world.run is a write (an effect, not a read): once executed, the workspace differs from what the predecessor left, so the import cache closes
  // **before** dispatch - the same rule, the same moment (before acting) as a subagent rewriting tool. A world-read does not close it:
  // a read does not change the world.
  if (kind === "world-run") closeImportCache(state, instance, "world-run");
  // Persist running at admission: a world read that crashed mid-execution can be re-executed from it at resume.
  state.journal.putNode({
    runId: state.runId,
    siteId,
    ordinal,
    kind,
    inputHash: hash,
    input,
    status: "running",
  });
  state.record({ type: "node-queued", instance, kind });
  state.record({ type: "node-dispatched", instance });
  return state.driver.executeWorldRead(op, args).then(
    (value) =>
      settleWorldRead(state, instance, kind, hash, input, { status: "completed", result: value }),
    (cause: unknown) => {
      const err =
        cause instanceof WorkflowError
          ? cause
          : new WorkflowError("DriverError", `World read failed: ${op} ${canonicalJson(args)}.`, {
              cause,
            });
      return settleWorldRead(state, instance, kind, hash, input, {
        status: "failed",
        error: err.toJSON(),
      });
    },
  );
}

function settleWorldRead(
  state: EngineState,
  instance: InstanceRef,
  // putNode is an upsert (a whole-row replacement); if settle hardcoded world-read it would quietly change an admission-time world-run
  // back - kind must share its source with admission.
  kind: NodeKind,
  hash: string,
  // The same reason: the bounded input written at admission must come back with the settle whole-row replacement.
  input: WorldReadInput,
  outcome:
    | { status: "completed"; result: unknown }
    | { status: "failed"; error: WorkflowErrorJson },
): unknown {
  if (state.isRunSettled()) throw state.runError();
  state.journal.putNode({
    runId: state.runId,
    siteId: instance.siteId,
    ordinal: instance.ordinal,
    kind,
    inputHash: hash,
    input,
    status: outcome.status,
    ...(outcome.status === "completed" ? { result: outcome.result } : { error: outcome.error }),
  });
  if (outcome.status === "completed") {
    state.record({ type: "node-settled", instance, outcome: "ok" });
    return outcome.result;
  }
  state.record({ type: "node-settled", instance, outcome: "failed", error: outcome.error });
  throw WorkflowError.fromJSON(outcome.error);
}

/**
 * Closes the import cache (idempotent). Two trigger points, both **before the first write**:
 * the driver reports some live subagent is about to execute a rewriting tool (`mutating-tool`), or a `world.run` is about to execute live
 * (`world-run`). The `import-cache-closed` event is emitted only when this is truly a revision run - it is the only fact source for restoring
 * "gate closed" at resume; a non-revision run has no table to close, the flag is harmless but no event is emitted.
 */
export function closeImportCache(
  state: EngineState,
  instance: InstanceRef,
  cause: "mutating-tool" | "world-run",
  actorName?: string,
): void {
  if (state.importClosed()) return;
  state.closeImport();
  if (state.importedCache === undefined) return;
  state.record({
    type: "import-cache-closed",
    instance,
    cause,
    ...(actorName === undefined || actorName === "" ? {} : { actorName }),
  });
}

/**
 * At resume, restores the closure judgment, the "ask instances that once went live" set, and the "ask instances admitted before the closure" set.
 *
 * The fact source is this run's own events: a live node emits `node-queued` at admission (an ask's carries the actor ref), a cache
 * hit emits only `node-settled cached:true`, so "which asks went live" is an exact set. Whether the gate closed is decided by the
 * `import-cache-closed` event - an ask going live no longer means closing (it may have touched no file at all), only
 * a write closes, and only this event records that a write happened. Zero schema change.
 *
 * `queuedBeforeClose` is likewise zero schema change, resting on **event order**: the resumption judgment of an in-flight ask and its
 * `node-queued` land in the same synchronous slice of admission (see the scheduler admitAsk -> tryImportedSettle ->
 * admitLive), so "the gate was open at admission" <=> "this node-queued predates the first import-cache-closed".
 * With no closure event, everything counts.
 */
export function recoverImportClosure(
  journal: JournalStorePort,
  runId: string,
): { live: ReadonlySet<string>; queuedBeforeClose: ReadonlySet<string>; closed: boolean } {
  const live = new Set<string>();
  const queuedBeforeClose = new Set<string>();
  let closed = false;
  // Only the two kinds of events the judgment reads (docs/execution-engine.md "Reading the journal"); type filtering preserves order,
  // so "node-queued predates the first import-cache-closed" still holds on the filtered sequence.
  for (const { event } of journal.listEvents(runId, {
    types: ["node-queued", "import-cache-closed"],
    reportItems: { limit: 0 },
  })) {
    if (event.type === "import-cache-closed") closed = true;
    if (event.type !== "node-queued" || event.kind !== "ask") continue;
    const key = refToString(event.instance);
    live.add(key);
    if (!closed) queuedBeforeClose.add(key);
  }
  return { live, queuedBeforeClose, closed };
}
