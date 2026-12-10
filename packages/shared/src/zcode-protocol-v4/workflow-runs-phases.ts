import {
  WORKFLOW_RUNS_LIMITS,
  type WorkflowRunPhase,
  type WorkflowRunState,
} from "./workflow-runs.js";
import { readPhaseHoles } from "./workflow-runs-holes.js";

/**
 * The reduction of `phase-entered`: control flow passed
 * a `phase("...")` marker. It lives outside the reducer main file for the same reason as concurrency observation: the max-lines gate of the main file.
 *
 * Touches no nodes / actors: a marker is not a step of work. `rounds` takes the **max** rather than +1: the engine on a resume rerun
 * re-sends the prefix (markers have no journal rows to dedup), and a monotonic reduction makes the replay unchanged item by item; when ordinal is absent (old CLI /
 * incomplete payload) it counts as 1. The semantics on hitting the bound are of the same family as actors / nodes: reject new entries, update existing ones as usual, and the over-bound fact is still in the
 * journal; `currentPhase` is not constrained by the cap: "where control flow is" is a fact, and must be said even if it cannot get into the table.
 */
/**
 * The reduction of `run-launched`: the anchor (inputId)
 * is a matter of event attribution, and state does not hold it; here only the phase table `phaseNames` declared by the script is carried over, in declaration order, trimmed to the same pair of bounds as `phases`.
 * Absent or an empty table -> return as is (only raising the water mark), and the key is not built: the UI draws one implicit site from the absence.
 * Recorded only once per generation, so a resume's `run-started` does not clear it, and a replay is unchanged item by item.
 *
 * The "running at the same time" table `phaseAlongside` rides on it (the indices point exactly at the accepted `phaseNames`), so
 * it is read only after the name table is established, and trimmed to that table's length: see {@link readPhaseAlongside}.
 */
export function reduceRunLaunched(
  run: WorkflowRunState,
  payload: Record<string, unknown>,
): WorkflowRunState {
  if (!Array.isArray(payload.phaseNames)) return run;
  const phaseNames: string[] = [];
  for (const raw of payload.phaseNames) {
    if (typeof raw !== "string") continue;
    const name = raw.slice(0, WORKFLOW_RUNS_LIMITS.maxPhaseNameLength);
    if (name.length === 0) continue;
    phaseNames.push(name);
    if (phaseNames.length >= WORKFLOW_RUNS_LIMITS.maxPhases) break;
  }
  if (phaseNames.length === 0) return run;
  const phaseAlongside = readPhaseAlongside(payload.phaseAlongside, phaseNames.length);
  // The blank index table (docs/dynamic-workflow/presentation.md "Holes on the timeline") has the same stance as the "running at the same time" table:
  // it rides on the declaration table, and the indices are trimmed by the accepted table.
  const phaseHoles = readPhaseHoles(payload.holes, phaseNames.length);
  return {
    ...run,
    phaseNames,
    ...(phaseAlongside === undefined ? {} : { phaseAlongside }),
    ...(phaseHoles === undefined ? {} : { phaseHoles }),
  };
}

/**
 * The carrying of the "running at the same time" table, called only after `phaseNames` is accepted.
 *
 * The indices point at the **accepted** name table, so the whole table is trimmed to its length (padded with empty arrays when the payload is shorter), and each item is
 * checked again: an integer, within `[0, count)`, not itself (a phase is not parallel with itself), deduped and order-preserving, with the same bound on count. An out-of-bounds
 * index would make the sidebar connect a double segment to a nonexistent site, so it is better to draw less.
 *
 * When not one item is left return `undefined`: the key is not built, and the UI draws a straight line from the absence: the same stance as an empty `phaseNames` table.
 */
function readPhaseAlongside(raw: unknown, count: number): number[][] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: number[][] = [];
  let any = false;
  for (let index = 0; index < count; index += 1) {
    const entry: unknown = raw[index];
    const indexes: number[] = [];
    if (Array.isArray(entry)) {
      for (const value of entry) {
        if (typeof value !== "number" || !Number.isInteger(value)) continue;
        if (value < 0 || value >= count || value === index) continue;
        if (indexes.includes(value)) continue;
        indexes.push(value);
        if (indexes.length >= WORKFLOW_RUNS_LIMITS.maxPhases) break;
      }
    }
    if (indexes.length > 0) any = true;
    out.push(indexes);
  }
  return any ? out : undefined;
}

export function reducePhaseEntered(
  run: WorkflowRunState,
  payload: Record<string, unknown>,
): WorkflowRunState {
  const raw = typeof payload.name === "string" ? payload.name : undefined;
  const name = raw?.slice(0, WORKFLOW_RUNS_LIMITS.maxPhaseNameLength);
  if (name === undefined || name.length === 0) return run;
  const ordinal =
    typeof payload.ordinal === "number" && Number.isInteger(payload.ordinal) && payload.ordinal > 0
      ? payload.ordinal
      : 1;
  const existing = run.phases ?? [];
  const index = existing.findIndex((phase) => phase.name === name);
  let phases: WorkflowRunPhase[];
  let truncated = run.truncated === true;
  if (index >= 0) {
    const current = existing[index]!;
    phases =
      current.rounds >= ordinal
        ? existing
        : existing.map((phase, i) => (i === index ? { ...phase, rounds: ordinal } : phase));
  } else if (existing.length >= WORKFLOW_RUNS_LIMITS.maxPhases) {
    phases = existing;
    truncated = true;
  } else {
    phases = [...existing, { name, rounds: ordinal }];
  }
  return {
    ...run,
    phases,
    currentPhase: name,
    ...(truncated ? { truncated: true } : {}),
  };
}
