// ============================================================
// The situation-section **phase table**: declared sites + sites walked through
// ============================================================
// Names and phases read the same reduced state as the run panel
// (`run.phaseNames` / `run.phases` / `run.currentPhase` / `run.nodes`); moments read the
// event index - the division of labor is exactly what the -roster-events.ts file header states.
//
// Why the node count takes the **reduced state** instead of the journal node rows: the phase coordinate (`phaseName`) lives only on the reduced state
// (the engine stamps it only on the birth event; the row has no such column), and joining by rows would drop the nodes the reduced state cannot hold along with them;
// the reduced state also holds the queued nodes **not yet persisted to rows**, which is exactly what "how many are running in the current phase" needs to count.

import type { DynamicWorkflowRunPhaseView } from "@spark/contracts";
import type { NodeRecord } from "@spark/dynamic-workflow";
import type { WorkflowRunNode, WorkflowRunState } from "@spark/shared/forge-protocol-v4";
import { instanceKey, type RosterEventIndex } from "./dynamic-workflow-run-roster-events.js";
import { NODE_ROW_RUNNING } from "./dynamic-workflow-run-roster-subagents.js";

/** Nodes other than world-read / world-run are recorded as ask: `kind` is carried only on the birth event, and absent means unknown. */
const WORLD_NODE_KIND = "world-read";

/**
 * The phase table: declared phases in declaration order, followed by the ones "entered but not declared" (in first-entry order).
 *
 * **When the script declared none and entered none, return undefined as a whole**: such a run has no phase business at all,
 * and emitting an empty array reads like "the phase table is empty", which is a different sentence.
 */
export function buildPhaseViews(input: {
  run: WorkflowRunState | undefined;
  index: RosterEventIndex;
  terminal: boolean;
  /** The node rows. A stop event settles every node in the reduced state, so on a terminal run only the rows still remember "not finished". */
  rows: readonly NodeRecord[];
}): DynamicWorkflowRunPhaseView[] | undefined {
  const { run, index, terminal, rows } = input;
  const declared = run?.phaseNames ?? [];
  const entered = run?.phases ?? [];
  if (declared.length === 0 && entered.length === 0) return undefined;

  const names = [...declared];
  const seen = new Set(declared);
  for (const phase of entered) {
    if (seen.has(phase.name)) continue;
    seen.add(phase.name);
    names.push(phase.name);
  }

  const nodes = run?.nodes ?? [];
  // This used to look at the reduced state only: the roster said the sub-agent was unfinished with `nodes_running=1`, while its phase read done.
  const leftoverRows = new Set(
    terminal
      ? rows
          .filter((row) => row.status === NODE_ROW_RUNNING)
          .map((row) => instanceKey(row.siteId, row.ordinal))
      : [],
  );
  const isOpen = (node: WorkflowRunNode) =>
    node.phase !== "settled" || leftoverRows.has(instanceKey(node.siteId, node.ordinal));
  return names.map((name) => {
    const rounds = entered.find((phase) => phase.name === name)?.rounds ?? 0;
    const owned = nodes.filter((node) => node.phaseName === name);
    const running = owned.filter(isOpen).length;
    const settled = owned.length - running;
    const trace = index.phases.get(name);
    return {
      name,
      state: phaseStateOf({
        rounds,
        terminal,
        open: owned.filter(isOpen),
        isCurrent: run?.currentPhase === name,
      }),
      rounds,
      nodesSettled: settled,
      nodesRunning: running,
      ...(trace?.enteredAt === undefined ? {} : { enteredAt: trace.enteredAt }),
      ...(trace?.exitedAt === undefined ? {} : { exitedAt: trace.exitedAt }),
    };
  });
}

/**
 * The situation of one phase (see the four words of `DynamicWorkflowRunPhaseState`).
 *
 * `unfinished` **holds only for terminal runs**: while a run is alive, an in-flight ask in a non-current phase is the norm for parallel branches,
 * not an unfinished tail - and how many are in flight is already stated honestly by `nodesRunning`.
 */
function phaseStateOf(input: {
  rounds: number;
  terminal: boolean;
  /** The nodes in this phase not yet settled. */
  open: readonly WorkflowRunNode[];
  isCurrent: boolean;
}): DynamicWorkflowRunPhaseView["state"] {
  const { rounds, terminal, open, isCurrent } = input;
  if (rounds === 0) return "ahead";
  if (terminal) {
    return open.some((node) => node.kind !== WORLD_NODE_KIND) ? "unfinished" : "done";
  }
  return isCurrent ? "current" : "done";
}
