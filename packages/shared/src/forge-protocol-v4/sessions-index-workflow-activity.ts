// ============================================================
// The workflow run summary of sessions-index
// ============================================================
// The sidebar needs to draw a line under the session title of "Workflow icon + mini track lights + current phase name", but cannot subscribe to the whole
// workflowRuns for it (that is the conversation's authoritative projection, which changes at high frequency with run progress). Here the `workflowRuns` + `backgroundWorks`
// of the same snapshot are derived into a summary that is **bounded and holds only the fields the sidebar really reads**:
// pure functions, no clock: "when a finished row collapses" is decided by the renderer's acknowledged set, and no time is recorded here.

import { z } from "zod";
import { timestampSchema } from "./core.js";
import type { BackgroundWorkSummary } from "./snapshot.js";
import {
  WORKFLOW_RUNS_LIMITS,
  workflowRunSchema,
  type WorkflowRunNode,
  type WorkflowRunState,
  type WorkflowRunsState,
} from "./workflow-runs.js";

/** The maximum number of runs sent down per session: running ones first in launch order, then the most recently ended. */
export const SESSION_WORKFLOW_ACTIVITY_MAX_RUNS = 4;

/**
 * The four states of a site light, the same vocabulary as the card timeline (`STATUS_DOT`). Control flow gives the skeleton: while running the current phase is
 * running, the entered ones are done, the rest pending; completed is entered as done; errored has the current one failed; stopped has the current one pending.
 *
 * Member nodes add one more: while the run is running,
 * a node **born at this station** and really running at this moment lights it up. Parallel phases can thus burn at the same time: control flow remembers only the last marker,
 * while A's subagent is still working after B's marker. A node only says "still running", and never changes done / failed / pending
 * into something else: the word for failure is left to control flow.
 */
export const sessionWorkflowPhaseStatusSchema = z.enum(["pending", "running", "done", "failed"]);
export type SessionWorkflowPhaseStatus = z.infer<typeof sessionWorkflowPhaseStatusSchema>;

export const sessionWorkflowPhaseSummarySchema = z.object({
  name: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength),
  status: sessionWorkflowPhaseStatusSchema,
  /**
   * The **indices** (landing on this `phases` array) of other stations still running when this station was entered, from
   * `run.phaseAlongside`. The sidebar uses it to draw a double segment between two parallel stations. Only the declared-table road has this fact:
   * the degraded road (entered phases) is assembled in entry order and has no parallelism to speak of, so then the whole key is absent.
   */
  alongside: z.array(z.number().int().nonnegative()).max(WORKFLOW_RUNS_LIMITS.maxPhases).optional(),
  /**
   * This station is a **still-open blank** (docs/dynamic-workflow/presentation.md "Holes on the timeline"):
   * `open` = not yet reached, `waiting` = the run is stopped here waiting for the main agent to fill it in. The sidebar draws the light as a dashed line (warning color while waiting).
   * After it is filled in it is an ordinary station, and the key is absent. Only the declared-table road has this fact (`run.phaseHoles`).
   */
  hole: z.enum(["open", "waiting"]).optional(),
});
export type SessionWorkflowPhaseSummary = z.infer<typeof sessionWorkflowPhaseSummarySchema>;

export const sessionWorkflowRunSummarySchema = z.object({
  runId: z.string().min(1),
  /** The tool call id of the launching row: the key by which clicking the run row opens the run pane; directly launched runs have it too (the `launch-` prefix). */
  toolCallId: z.string().min(1).optional(),
  /** The title of the workflow background work (= the run's display name); absent when the projection has no corresponding background work. */
  name: z.string().min(1).optional(),
  status: workflowRunSchema.shape.status,
  stopReason: workflowRunSchema.shape.stopReason,
  /** The start time of the background work, used for the tooltip's elapsed; absent when there is no background work. */
  startedAt: timestampSchema.optional(),
  /**
   * The site table, in declaration order: when `run.phaseNames` (the declaration table brought by run-launched) is present it is used, otherwise degrade to the entered
   * phases + the current phase (entry order). With neither it is an empty array, and the UI draws one implicit site "Workflow".
   */
  phases: z.array(sessionWorkflowPhaseSummarySchema).max(WORKFLOW_RUNS_LIMITS.maxPhases),
  currentPhase: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength).optional(),
  /** The number of subagents with status === "running" (the tooltip's "{n} agents working"). */
  agentsWorking: z.number().int().nonnegative(),
  /**
   * The name of the blank waiting for the main agent to fill in (the `name` of the first waiting one in `run.holes`): the sidebar run row writes
   * "{name} - waiting to be filled in" (the "The sidebar" of docs/dynamic-workflow/presentation.md "Holes on the timeline").
   * Absent when there is no parked blank.
   */
  waitingHole: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength).optional(),
});
export type SessionWorkflowRunSummary = z.infer<typeof sessionWorkflowRunSummarySchema>;

export const sessionWorkflowActivitySchema = z.object({
  runs: z.array(sessionWorkflowRunSummarySchema).max(SESSION_WORKFLOW_ACTIVITY_MAX_RUNS),
});
export type SessionWorkflowActivity = z.infer<typeof sessionWorkflowActivitySchema>;

export function isSessionWorkflowRunLive(status: SessionWorkflowRunSummary["status"]): boolean {
  return status === "pending" || status === "running";
}

/**
 * "This node is really running at this moment": identical arm by arm to the running arm of `statusOfRunNode` in packages/ui, and also identical to
 * the set the reducer uses to derive the actor's three states (workflow-runs-reducer.ts), so the site light and
 * "{n} agents working" always say "running" about the same thing.
 *
 * `dispatched` / `waiting` do not count: the former is the brief phase of "session ready, first request not yet admitted", and the latter is waiting for a slot
 * or in backoff: that it was really sent out is said by `node-executing`.
 */
function isRunNodeRunning(node: WorkflowRunNode): boolean {
  return node.phase === "executing" || node.phase === "repairing" || node.phase === "nudged";
}

/**
 * The association rule between a site name <-> the instance birth stamp. Identical item by item to `phaseNameMatches` of packages/ui (workflow-graph/phase-name.ts):
 * exact match, with a prefix fallback only when the site name **hits exactly the upper bound**: the prefix opens only when truncation really happened,
 * otherwise "plan" would wrongly recognize "plan fix". That helper is in the ui layer and shared cannot depend backwards, so the same rule is inlined here.
 */
function phaseNameMatches(stationName: string, stamp: string): boolean {
  return (
    stationName === stamp ||
    (stationName.length >= WORKFLOW_RUNS_LIMITS.maxPhaseNameLength && stamp.startsWith(stationName))
  );
}

/**
 * The sole derivation of the site table. Both the sidebar run row (via `summarizeRun`) and the task island's run row read it, so the lights in both places
 * always say the same sentence about the same thing; the task island does not write a second set.
 */
export function deriveSessionWorkflowPhases(run: WorkflowRunState): SessionWorkflowPhaseSummary[] {
  const entered = new Set((run.phases ?? []).map((phase) => phase.name));
  const current = run.currentPhase;
  let names: string[];
  // The "running at the same time" indices speak of positions in the **declaration table**, so it is meaningful only when going the declaration-table road; the degraded road
  // (entered phases + the current phase) is another index space, and then the whole table is not carried.
  let alongside: readonly (readonly number[])[] | undefined;
  // Still-open blanks (indices of the declaration table); waiting ones are recognized by name from `run.holes`: blank names are unique per rule 9012.
  let holeIndexes: ReadonlySet<number> = new Set();
  const waitingNames = new Set(
    (run.holes ?? []).filter((hole) => hole.state === "waiting").map((hole) => hole.name),
  );
  if (run.phaseNames !== undefined && run.phaseNames.length > 0) {
    names = run.phaseNames;
    alongside = run.phaseAlongside;
    holeIndexes = new Set(run.phaseHoles ?? []);
  } else {
    names = (run.phases ?? []).map((phase) => phase.name);
    if (current !== undefined && !entered.has(current)) names = [...names, current];
  }
  const live = isSessionWorkflowRunLive(run.status);
  // The birth stamps of running nodes. When the run is not running the whole table is empty: in a terminal run nobody is still working, even if some settled
  // event did not get a chance to land (the same stance as "terminal state overrides everything" in the actor three states).
  const burning = live
    ? run.nodes.filter(isRunNodeRunning).flatMap((node) => node.phaseName ?? [])
    : [];
  const emitted = Math.min(names.length, WORKFLOW_RUNS_LIMITS.maxPhases);
  return names.slice(0, WORKFLOW_RUNS_LIMITS.maxPhases).map((name, index) => {
    const isCurrent = name === current;
    const wasEntered = entered.has(name) || isCurrent;
    // A node born at this station is still running -> this station is still burning, even if control flow has long moved to the next marker.
    const burningHere = burning.some((stamp) => phaseNameMatches(name, stamp));
    let status: SessionWorkflowPhaseStatus;
    if (live) {
      status = isCurrent || burningHere ? "running" : wasEntered ? "done" : "pending";
    } else if (run.status === "completed") {
      status = wasEntered ? "done" : "pending";
    } else if (run.status === "errored") {
      status = isCurrent ? "failed" : wasEntered ? "done" : "pending";
    } else {
      // stopped: control flow stopped at the current phase, which neither completed nor failed: leave a hollow light.
      status = isCurrent ? "pending" : wasEntered ? "done" : "pending";
    }
    // After the table is trimmed the index space narrows too: references pointing at trimmed stations are dropped together, and if nothing remains the key is not built.
    const beside = (alongside?.[index] ?? []).filter(
      (other) => Number.isInteger(other) && other >= 0 && other < emitted && other !== index,
    );
    // Blank stations: waiting ones are recognized by `run.holes` (names are unique), and the rest of the index table names blanks not yet reached.
    const hole = waitingNames.has(name) ? "waiting" : holeIndexes.has(index) ? "open" : undefined;
    return {
      name,
      status,
      ...(beside.length === 0 ? {} : { alongside: beside }),
      ...(hole === undefined ? {} : { hole }),
    };
  });
}

function summarizeRun(
  run: WorkflowRunState,
  work: BackgroundWorkSummary | undefined,
): SessionWorkflowRunSummary {
  const name = work?.title.trim();
  // Only a running run can have "waiting to be filled in": the waiting records of a terminal run have already been stripped by the reducer, and this guards once more.
  const waitingHole = isSessionWorkflowRunLive(run.status)
    ? (run.holes ?? []).find((hole) => hole.state === "waiting")?.name
    : undefined;
  return {
    runId: run.runId,
    ...(run.toolCallId === undefined ? {} : { toolCallId: run.toolCallId }),
    ...(name === undefined || name.length === 0 ? {} : { name }),
    status: run.status,
    ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
    ...(work === undefined ? {} : { startedAt: work.startedAt }),
    phases: deriveSessionWorkflowPhases(run),
    ...(run.currentPhase === undefined ? {} : { currentPhase: run.currentPhase }),
    agentsWorking: run.actors.filter((actor) => actor.status === "running").length,
    ...(waitingHole === undefined ? {} : { waitingHole }),
  };
}

/**
 * Derive the session's workflow run summary from the `workflowRuns` + `backgroundWorks` of the same snapshot.
 * Running runs (pending / running) come first in `runs[]` order (= launch order); then the ended ones, in descending order of the background work's
 * `endedAt`, and in descending `runs[]` order when there is no endedAt (the later built the newer). The total is trimmed to 4.
 * A session with no run at all -> `undefined` (the key is wholly absent, so an old CLI changes nothing).
 */
export function deriveSessionWorkflowActivity(input: {
  workflowRuns: WorkflowRunsState | undefined;
  backgroundWorks: readonly BackgroundWorkSummary[];
}): SessionWorkflowActivity | undefined {
  const runs = input.workflowRuns?.runs;
  if (runs === undefined || runs.length === 0) return undefined;
  const workByRunId = new Map<string, BackgroundWorkSummary>();
  for (const work of input.backgroundWorks) {
    if (work.kind === "workflow") workByRunId.set(work.workId, work);
  }
  const live: SessionWorkflowRunSummary[] = [];
  const settled: { summary: SessionWorkflowRunSummary; endedAt: number; index: number }[] = [];
  runs.forEach((run, index) => {
    const work = workByRunId.get(run.runId);
    const summary = summarizeRun(run, work);
    if (isSessionWorkflowRunLive(run.status)) live.push(summary);
    else settled.push({ summary, endedAt: work?.endedAt ?? 0, index });
  });
  settled.sort((a, b) => b.endedAt - a.endedAt || b.index - a.index);
  return {
    runs: [...live, ...settled.map((entry) => entry.summary)].slice(
      0,
      SESSION_WORKFLOW_ACTIVITY_MAX_RUNS,
    ),
  };
}
