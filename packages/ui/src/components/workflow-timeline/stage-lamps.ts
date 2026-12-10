import type { WorkflowRunState } from "@spark/shared/zcode-protocol-v4";
import { phaseNameMatches } from "@/components/workflow-graph/phase-name.js";
import type { StepRunStatus } from "@/components/workflow-graph/types.js";
import type { StreamSpec } from "./timeline-bands.js";

// Two pieces of the ordering rule (`isCurrentPhase` / `stationStatus`) were originally in timeline-model.ts; after dwf-recursive and
// dwf-pipeline-display merged that file reached 430 lines (oxlint max-lines cap 400), so the lamp rules all moved here.

/** The association of `currentPhase` with a station, the same name rule as `phaseEntryFor`. */
export function isCurrentPhase(
  run: WorkflowRunState | undefined,
  name: string | undefined,
): boolean {
  return phaseNameMatches(name, run?.currentPhase);
}

/**
 * A station's lamp. Member nodes speak first - running / failed are hard facts;
 * only then the control flow: if this station is the current phase and the run is still running, it is running (before the first ask is dispatched, and after the last
 * ask settles until the next marker arrives, the control flow is at this station); a station with no observed nodes at all (zero members,
 * or the whole station skipped) can only be lit by its entry record. `nodeStatus` is the fold result, and absent (undefined) means "no
 * nodes" - the fold does not fabricate a pending for a site the control flow never took.
 */
export function stationStatus(
  run: WorkflowRunState | undefined,
  nodeStatus: StepRunStatus | undefined,
  current: boolean,
  entered: boolean,
): StepRunStatus | undefined {
  if (run === undefined) return undefined;
  if (nodeStatus === "running" || nodeStatus === "failed") return nodeStatus;
  const live = run.status === "running" || run.status === "pending";
  if (current && live) return "running";
  // The current phase closes out with the run's terminal state: failure happened at this station (whether or not it has nodes); cancelled is drawn the same as nodes,
  // also failed.
  if (current) return run.status === "completed" ? "done" : "failed";
  if (nodeStatus !== undefined) return nodeStatus;
  return entered ? "done" : "pending";
}

/**
 * A phase's lamp and a stream's ink (docs/dynamic-workflow/presentation.md "Station status" and "Ink").
 *
 * A **stage** = a station that has an `alongside` partner or a stream, and at least one member step. A stage's future runs its own `phase()` marker
 * as soon as it starts, so "entered" and "is currentPhase" say nothing about it: in the run that triggered this, all five markers ran within 108ms,
 * and a station still waiting on a channel was drawn as done by "entered, no nodes", while the last station (the only currentPhase) carried the
 * run's stop red light without having run a single node. A stage's lamp therefore looks only at its own nodes and the stations feeding it:
 *
 * 1. No nodes: while the run is alive it is pending; once it has ended, `completed` and entered is done, otherwise pending; 2. Otherwise it is the
 * fold value - but while the run is alive and some station feeding it is still **open**, done stays running (more may still come in). A station is
 * open = the run is alive and, by its own nodes, it is running / pending (no nodes also counts as pending), or a station feeding it is open; solved
 * as a fixed point, so even a feedback loop terminates.
 *
 * Stations that are not stages, and stages with no member step (markers only), still follow the ordering rule (`sequential`).
 */
export function stageStatuses(input: {
  run: WorkflowRunState | undefined;
  /** The fold of each station's member steps; absent = no nodes. */
  nodeStatuses: readonly (StepRunStatus | undefined)[];
  entered: readonly boolean[];
  /** Whether each station has member steps (a marker-only phase has none). */
  hasMembers: readonly boolean[];
  /** Each station's `alongside` (indices; only the later one can report it, read symmetrically here). */
  alongside: readonly (readonly number[])[];
  streams: readonly StreamSpec[];
  /** The lamp the ordering rule gives (non-stage stations use it as-is). */
  sequential: readonly (StepRunStatus | undefined)[];
}): (StepRunStatus | undefined)[] {
  const { alongside, entered, hasMembers, nodeStatuses, run, sequential, streams } = input;
  if (run === undefined) return [...sequential];
  const parallel = new Set([
    ...streams.flatMap((stream) => [stream.from, stream.to]),
    ...alongside.flatMap((near, i) => (near.length > 0 ? [i, ...near] : [])),
  ]);
  const stage = nodeStatuses.map((_, i) => hasMembers[i] === true && parallel.has(i));
  const live = run.status === "running" || run.status === "pending";
  const feeders = nodeStatuses.map(() => [] as number[]);
  for (const stream of streams) feeders[stream.to]?.push(stream.from);

  const own = (i: number): StepRunStatus | undefined =>
    stage[i] ? (nodeStatuses[i] ?? "pending") : sequential[i];
  const open = nodeStatuses.map((_, i) => live && (own(i) === "running" || own(i) === "pending"));
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < open.length; i += 1) {
      if (open[i] || !live || !feeders[i]!.some((f) => open[f])) continue;
      open[i] = true;
      changed = true;
    }
  }

  return nodeStatuses.map((status, i) => {
    if (!stage[i]) return sequential[i];
    if (status === undefined) {
      if (live) return "pending";
      return run.status === "completed" && entered[i] ? "done" : "pending";
    }
    if (status === "done" && live && feeders[i]!.some((f) => open[f])) return "running";
    return status;
  });
}

/** The payload's `phaseStreams` → index pairs: both ends must be listed, not a self-loop, keeping one per ordered pair. */
export function phaseStreamIndexes(
  streams: readonly { from: string; to: string }[] | undefined,
  index: ReadonlyMap<string, number>,
): StreamSpec[] {
  const out: StreamSpec[] = [];
  const seen = new Set<string>();
  for (const stream of streams ?? []) {
    const from = index.get(stream.from);
    const to = index.get(stream.to);
    if (from === undefined || to === undefined || from === to || seen.has(`${from}>${to}`))
      continue;
    seen.add(`${from}>${to}`);
    out.push({ from, to });
  }
  return out;
}

/**
 * A stream's ink: both ends running is `march` (things are passing), otherwise if the target station has been observed with nodes it is `strong` (passed before),
 * otherwise `faint`. "Observed with nodes" rather than `visited`: a stage's entry record exists from the very start of the run.
 */
export function streamInk(
  from: { status: StepRunStatus | undefined },
  to: { status: StepRunStatus | undefined; fraction?: unknown },
): "faint" | "strong" | "march" {
  if (from.status === "running" && to.status === "running") return "march";
  return to.fraction === undefined ? "faint" : "strong";
}
