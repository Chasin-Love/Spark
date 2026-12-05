// ============================================================
// AgentRuntime-backed WorkflowDriver: transcript orchestration (the two driver-private affairs of amend-resume)
// ============================================================
// workflow-driver.ts hit the oxlint max-lines cap (400 lines), so the driver-side transcript orchestration -
// transcript truncation of a diverging actor (seedActorSession), the counting of ask-boundary bookkeeping (countSessionTranscript) and its write-back
// (journalAskMessageBoundary) - was split into this file as free functions; the public surface is unchanged. The mechanism itself still lives in
// workflow-actor-transcript.ts (copying and counting); here are only the three driver calls into it and their failure tradeoffs,
// the original method bodies kept verbatim, with `this.deps` / `this.journal` swapped for explicitly passed deps.

import type { SessionId } from "@spark/contracts";
import type { AgentRuntime } from "@spark/core";
import {
  refToString,
  WorkflowError,
  type ActorSessionSeed,
  type InstanceRef,
} from "@spark/dynamic-workflow";
import { countActorTranscript, seedActorTranscript } from "./workflow-actor-transcript.js";
import type { AgentRuntimeWorkflowDriverDeps, SessionState } from "./workflow-driver-types.js";

/**
 * Transcript truncation of a diverging actor (amend-resume): copy the first N messages of the source session into the freshly minted session, then let the runtime
 * open with that context.
 *
 * The order is **payload-bearing**; none of the three steps may swap places:
 *   1. The factory already returned => the session row is persisted (`message.session_id` has an FK on `session(id)`; copying first must fail);
 *   2. Copy into the **persistence layer**, not the in-memory history - two readers depend on the persisted copy: this runs rehydration,
 *      and **future amendments of this run** (a chain walk reads this session as a transcript source);
 *   3. Rehydration walks the existing `resumeFromStore` (the same machinery as resume re-attaching); never build a second hydration path.
 *      Right now the session row and the messages have just landed, so the launch-side `SessionNotFound -> brand-new` branch is not copied here
 *      degradation branch: that branchs cause is "the session was cleaned up", and here it can only mean miswiring - fail loudly.
 *
 * Step 3 has a **condition**: copied for real means rehydrate; copied nothing (skipped) with the journal already recording this session id
 * means the runtime factory just re-attached via the resume path (launch attachActorSession), and rehydrating again
 * would only fire one extra SessionResumed and run one extra SessionStart hook round. The case where neither condition holds (copy skipped
 * and no journal record = the previous incarnation crashed between copying and putActor) still needs rehydration, or the runtime would start
 * from an empty context on a session full of messages.
 *
 * The condition holds for **both** kinds of skip in {@link seedActorTranscript}, with no need to tell which: both are judged by
 * "the target session already has content of its own", and `attachActorSession` decides whether to re-attach by the same predicate
 * (whether the journal has a sessionId for this actor), so the two always hold or fail together.
 */
export async function seedActorSession(
  deps: AgentRuntimeWorkflowDriverDeps,
  input: {
    journaledSessionId: string | undefined;
    runtime: AgentRuntime;
    seed: ActorSessionSeed;
    sessionId: SessionId;
  },
): Promise<void> {
  const { journaledSessionId, runtime, seed, sessionId } = input;
  const store = deps.actorTranscriptStore;
  if (store === undefined) {
    throw new WorkflowError(
      "DriverError",
      `Subagent session ${sessionId} carries a transcript seed, but the driver has no ` +
        `transcript store (wiring error).`,
    );
  }
  const copied = await seedActorTranscript({
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
    seed,
    store,
    targetSessionId: sessionId,
  });
  if (copied === undefined && journaledSessionId !== undefined) return;
  await runtime.resumeFromStore();
}

/** Count the persisted messages of this session; on failure give up the bookkeeping (the boundary absent, not a wrong boundary). */
export async function countSessionTranscript(
  deps: AgentRuntimeWorkflowDriverDeps,
  state: SessionState,
  instance: InstanceRef,
): Promise<number | undefined> {
  const store = deps.actorTranscriptStore;
  if (store === undefined) return undefined;
  try {
    return await countActorTranscript(store, state.sessionId);
  } catch (error) {
    deps.logger?.warn?.("Dynamic workflow ask message boundary count failed", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "dynamic_workflow.ask.message_boundary.count_failed",
      instance: refToString(instance),
      module: "bootstrap.app",
      sessionId: state.sessionId,
    });
    return undefined;
  }
}

/**
 * Write the message-count boundary back into this asks journal row (`NodeRecord.messageBoundary`).
 *
 * Same family as the stats backfill: the record the engine wrote at settlement does not carry this field (it is a driver-owned fact), so this
 * walks the same read-modify-write - `getNode` fetches the just-settled whole record, adds only the boundary, then `putNode`; status / result /
 * actorSeq / inputHash / stats all untouched. Writing after settlement is required: engine settlement replaces the whole record, and writing before
 * it would be erased.
 *
 * Written for every ask, named or anonymous, amend or ordinary run alike: **anonymity is judged at import time**, and any run
 * is a potential predecessor of a future amendment. The cost is one small write per ask.
 *
 * The two early returns each have their reason: the record gone (the run was cleaned up) leaves nowhere to write; `currentInstance` having changed means the next
 * ask has already started on this session, and the length counted now no longer belongs to this exchange - rather leave the boundary absent (this ask not importable)
 * than write an oversized value (truncation would carry a stretch of the next asks opening).
 */
export function journalAskMessageBoundary(
  deps: AgentRuntimeWorkflowDriverDeps,
  state: SessionState,
  instance: InstanceRef,
  boundary: number,
): void {
  const key = refToString(instance);
  if (state.currentInstance !== undefined && refToString(state.currentInstance) !== key) return;
  const runId = deps.runId ?? "run";
  try {
    const recorded = deps.journal.getNode(runId, instance.siteId, instance.ordinal);
    if (recorded === undefined) return;
    deps.journal.putNode({ ...recorded, messageBoundary: boundary });
  } catch (error) {
    // A bookkeeping write failure must not crash an already settled ask (and this runs on a free-floating promise, where throwing only becomes
    // an unhandled rejection). The cost is the same as a counting failure: this ask is not importable, so the run cannot be a predecessor.
    deps.logger?.warn?.("Dynamic workflow ask message boundary write failed", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "dynamic_workflow.ask.message_boundary.write_failed",
      instance: key,
      module: "bootstrap.app",
      runId,
    });
  }
}
