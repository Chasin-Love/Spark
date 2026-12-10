// ============================================================
// The **task and progress readings** of one ask: the instructionsHead of node-queued + the three counters of node-progress
// ============================================================
// live outside the main reducer file, for the same reason as workflow-runs-phases.ts: the max-lines gate of the main file.
//
// These keys answer a question the phase cannot: an ask can stay on `executing` for ten minutes, and the phase alone cannot tell
// "doing a long job" from "already dead". `turn` / `toolCalls` / `lastTool` are that dividing line,
// while `instructionsHead` answers "what was this subagent sent to do".
//
// Two structural facts that are easy to trip on:
//   1. The reduction **rebuilds the whole** node object on every `node-*` event (only kind / actor ref / phaseName are carried forward by
//      previousNode). So these four keys must be carried explicitly: otherwise the next lifecycle event after `node-progress`
//      wipes clean the reading that just landed.
//   2. There are two **birth** events of an ask: `node-queued`, and the `node-settled { cached: true }` sent directly
//      on a replay hit (that node has no queued, and it is the birth event: word for word the same precedent as
//      phaseName in the main file). When the same site instance is re-queued in a resume it is a brand-new
//      ask, and the turn count restarts from 1; a cache-hit settlement never ran at all. So the **birth event clears** the three counters of the previous generation,
//      rather than inheriting them: inheriting would make a node that has taken not one step in this generation show "turn 9, 40 tool
//      calls", which is exactly the false picture these readings are meant to rule out.

import {
  WORKFLOW_RUNS_LIMITS,
  type WorkflowRunNode,
  type WorkflowRunNodeLastTool,
  type WorkflowRunState,
} from "./workflow-runs.js";

/** The task and progress readings of one ask, that is, the four keys this module is responsible for. */
type NodeProgressFields = Pick<
  WorkflowRunNode,
  "instructionsHead" | "turn" | "toolCalls" | "lastTool"
>;

/**
 * The values of these four keys on lifecycle events (`node-queued` ... `node-settled`).
 *
 * The three counters are only carried forward (written by {@link reduceNodeProgress}), and **cleared on the two birth events**: see item 2
 * at the file head. `instructionsHead` arrives only on the payload of `node-queued` (the instructions at that moment are the author's original text,
 * the engine's trailing note is appended later by the driver), and other events carry forward.
 *
 * The task summary and the three counters are **deliberately not synchronized** on the settlement of a cache hit: the completion cache hits by input hash, so that ask's
 * instruction is word for word the same as in the previous generation, and inheriting the summary says the same thing; while the counters describe an execution that **did not happen in this generation**.
 * A re-queue takes only the new payload even for the summary: that is a new instruction that may have been revised.
 */
export function carryNodeProgress(
  eventType: string,
  payload: Record<string, unknown>,
  previousNode: WorkflowRunNode | undefined,
): Partial<NodeProgressFields> {
  const requeued = eventType === "node-queued";
  const born = requeued || (eventType === "node-settled" && payload.cached === true);
  const carried = born ? undefined : previousNode;
  const head = boundedText(
    payload.instructionsHead,
    WORKFLOW_RUNS_LIMITS.maxInstructionsHeadLength,
  );
  const instructionsHead = requeued ? head : (head ?? previousNode?.instructionsHead);
  return {
    ...(instructionsHead === undefined ? {} : { instructionsHead }),
    ...(carried?.turn === undefined ? {} : { turn: carried.turn }),
    ...(carried?.toolCalls === undefined ? {} : { toolCalls: carried.toolCalls }),
    ...(carried?.lastTool === undefined ? {} : { lastTool: carried.lastTool }),
  };
}

/**
 * The reduction of `node-progress`: the reading of a resolved turn lands on the node that is **already in the table**.
 *
 * **Touches only these three keys**: no phase change, no step counting, no actor state change: a turn finishing resolution is not a lifecycle transition,
 * and the phase is still decided by the `node-executing` / `node-waiting` events. An instance not in the table (rejected on hitting the bound,
 * or progress earlier than its `node-queued`) is ignored whole with no entry built, of the same family as other node events for unknown instances.
 *
 * A single field that cannot be read **keeps its known value** rather than being wiped: an event reporting only toolCalls should not make the turn count vanish.
 * The write is **later overrides** rather than taking the max (the opposite of `phases[].rounds`); for the reason see item 2 at the file head.
 */
export function reduceNodeProgress(
  run: WorkflowRunState,
  ref: { siteId: string; ordinal: number },
  payload: Record<string, unknown>,
): WorkflowRunState {
  const index = run.nodes.findIndex(
    (node) => node.siteId === ref.siteId && node.ordinal === ref.ordinal,
  );
  if (index < 0) return run;
  const node = run.nodes[index]!;
  const turn = readPositiveInt(payload.turn) ?? node.turn;
  const toolCalls = readNonNegativeInt(payload.toolCalls) ?? node.toolCalls;
  const lastTool = readLastTool(payload.lastTool) ?? node.lastTool;
  const nodes = [...run.nodes];
  nodes[index] = {
    ...node,
    ...(turn === undefined ? {} : { turn }),
    ...(toolCalls === undefined ? {} : { toolCalls }),
    ...(lastTool === undefined ? {} : { lastTool }),
  };
  return { ...run, nodes };
}

/** The turn is a positive integer starting at 1: there is no such thing as "turn 0", and 0 / fractions / NaN are all treated as unreadable. */
function readPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** The tool call count can be 0: "not one tool called" is a fact, not absence. */
function readNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** The tool name is the reason this record exists, and when unreadable the whole record is not stored (a lastTool with only a target says nothing). */
function readLastTool(value: unknown): WorkflowRunNodeLastTool | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const name = boundedText(record.name, WORKFLOW_RUNS_LIMITS.maxLastToolNameLength);
  if (name === undefined) return undefined;
  const target = boundedText(record.target, WORKFLOW_RUNS_LIMITS.maxLastToolTargetLength);
  return { name, ...(target === undefined ? {} : { target }) };
}

/**
 * Trimmed by the on-wire bound, and an empty string is treated as absent.
 *
 * The producer side has already cut once (the engine's `INSTRUCTIONS_HEAD_MAX_CHARS` / `LAST_TOOL_TARGET_MAX_CHARS`),
 * and this is the second gate, of the same family and same reason as `boundedActorName` / `boundedPhaseName`: an over-bound string would make every later frame of the parent session
 * be rejected by the renderer. **Cut directly, no ellipsis added**:
 * the summary is a head to begin with, a continuation marker is the renderer's business, and this protocol line only guarantees legality.
 */
function boundedText(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.slice(0, limit);
  return text.length > 0 ? text : undefined;
}
