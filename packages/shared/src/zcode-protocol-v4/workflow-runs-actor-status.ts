// ============================================================
// The **derivation** of actor three states (one rule of the workflowRuns reduction)
// ============================================================
// lives outside the main reducer file, for the same reason as workflow-runs-concurrency.ts / -phases.ts / -started.ts / -caps.ts
// (the max-lines gate of the main file), and under the same discipline: pure functions, no clock, no I/O.
//
// Why it must be derived: apart from `actor-created`, the engine's Boundary C **emits no actor lifecycle event at all**,
// so "is this subagent moving, waiting, or done" has no event to carry it, and can only be deduced from the phases of the nodes under its name and the run's
// terminal state. This function must be rerun after every event that changed nodes or run.status.

import type { WorkflowRunActor, WorkflowRunState } from "./workflow-runs.js";

/**
 * The key is joined with `\\0` rather than any printable character: siteId is a string given by the engine, and using something like `-` would make
 * ("a-1", 2) and ("a", "1-2") collide. (In the source it is written as the escape `\\0` rather than a bare NUL byte: the same runtime
 * string, but the file is no longer binary in grep's eyes.)
 */
function actorKey(siteId: string, ordinal: number): string {
  return `${siteId}\0${ordinal}`;
}

/**
 * Three-state derivation (docs/dynamic-workflow/concurrency.md "Protocol state"):
 *   running   has a node in executing / repairing / nudged (the model request has been sent and is running)
 *   waiting   has a live node (queued / dispatched / waiting), or has no node yet and the run is not terminal
 *   completed the rest: all nodes settled, or the run is terminal (terminal overrides everything: in a terminal run nobody
 *             is still running or waiting, even if some node's settled event did not get to land)
 * `dispatched` goes to waiting rather than running: it is the brief phase of "session ready, first request not yet admitted",
 * and actually running is said by node-executing.
 *
 * An actor whose state did not change keeps its **reference unchanged**: the key-level delta first checks by reference "did this one change", and building a new object each time here
 * would make every node event put the whole actors table on the wire.
 */
export function withDerivedWorkflowActorStatuses(run: WorkflowRunState): WorkflowRunState {
  const executing = new Set<string>();
  const live = new Set<string>();
  const owned = new Set<string>();
  for (const node of run.nodes) {
    if (node.actorSiteId === undefined || node.actorOrdinal === undefined) continue;
    const key = actorKey(node.actorSiteId, node.actorOrdinal);
    owned.add(key);
    switch (node.phase) {
      case "executing":
      case "repairing":
      case "nudged":
        executing.add(key);
        break;
      case "queued":
      case "dispatched":
      case "waiting":
        live.add(key);
        break;
      default:
        break;
    }
  }
  const runLive = run.status === "pending" || run.status === "running";
  return {
    ...run,
    actors: run.actors.map((actor) => {
      const key = actorKey(actor.siteId, actor.ordinal);
      const status: WorkflowRunActor["status"] = !runLive
        ? "completed"
        : executing.has(key)
          ? "running"
          : live.has(key) || !owned.has(key)
            ? "waiting"
            : "completed";
      return actor.status === status ? actor : { ...actor, status };
    }),
  };
}
