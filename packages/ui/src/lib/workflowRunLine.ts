// Pure model of the sidebar workflow run rows.
// Input is the workflowActivity issued by sessions-index and the renderer's acknowledged set; output is "which rows to draw, and how many lights per row".
// No clock, no DOM: when a finished row collapses depends only on the acknowledged set, not on time.
import type {
  SessionWorkflowActivity,
  SessionWorkflowPhaseSummary,
  SessionWorkflowRunSummary,
} from "@spark/shared/forge-protocol-v4";
import { isSessionWorkflowRunLive } from "@spark/shared/forge-protocol-v4";
import { bandOf, foldPhaseBands, trackOf } from "../components/workflow-timeline/timeline-bands.js";

/** The most run rows drawn for one session; the rest fold into "+n". */
export const WORKFLOW_RUN_LINE_MAX_LINES = 2;
/** The most stations the mini track draws; beyond that it folds to the running station ±2 with a "+n" tail. */
const WORKFLOW_RUN_RAIL_MAX_STATIONS = 6;
/** The number of stations kept on each side of the running station when folding. */
const RAIL_FOLD_RADIUS = 2;

export interface WorkflowRunRailStation {
  name: string;
  status: SessionWorkflowPhaseSummary["status"];
  /** Whether the track segment entering this station has already been walked by control flow (strong-color segment). */
  reached: boolean;
  /**
   * The segment entering this station is a **double-line segment**: this station and the previous one belong to the same band but sit on different tracks, and control flow did not
   * go from that station to this one: the two are parallel.
   * The flag hangs on the **station** rather than the segment, so it survives the window folding below.
   */
  twin?: true;
  /** This station is a still-open blank: a dashed 6px light, in a warning color while waiting (docs/dynamic-workflow/presentation.md "Holes on the timeline"). */
  hole?: "open" | "waiting";
}

export interface WorkflowRunRail {
  stations: WorkflowRunRailStation[];
  /** The number of stations folded away and not drawn (the "+n" tail); no tail is drawn at 0. */
  hidden: number;
  /** A script has no phase vocabulary: draw one implicit station "Workflow". */
  implicit: boolean;
}

/** Whether control flow has reached this station: running / done / failed all count. */
function isWorkflowRunStationReached(
  status: SessionWorkflowPhaseSummary["status"],
): boolean {
  return status !== "pending";
}

/**
 * Folding of the mini track: ≤ 6 stations are all drawn; with more, it is centered on the running station (with no running station, take the last station reached, and failing that, the first)
 * keeping ±2 for 5 stations in total, and the rest are merged into a "+n" tail. This is a **fixed window** rather than scrolling: the sidebar has no horizontal gesture.
 */
export function foldWorkflowRunRail(
  phases: readonly SessionWorkflowPhaseSummary[],
): WorkflowRunRail {
  if (phases.length === 0) {
    return { stations: [], hidden: 0, implicit: true };
  }
  // Band folding must be done on the **whole table**: the window takes only one segment of it, while a band is a connected component in declaration order, and refolding by indexes within the window
  // would break a band that crosses the window boundary. Fold first, then window, and the double-line-segment flag travels with the station.
  const bands = foldPhaseBands(
    phases.length,
    phases.map((phase) => phase.alongside ?? []),
  );
  const all: WorkflowRunRailStation[] = phases.map((phase, index) => {
    const band = index === 0 ? undefined : bandOf(bands, index);
    const twin =
      band !== undefined &&
      band === bandOf(bands, index - 1) &&
      trackOf(bands, index) !== trackOf(bands, index - 1);
    return {
      name: phase.name,
      status: phase.status,
      // A blank waiting to be filled in is where control flow has arrived: the segment entering it has been walked.
      reached: isWorkflowRunStationReached(phase.status) || phase.hole === "waiting",
      ...(twin ? { twin: true as const } : {}),
      ...(phase.hole === undefined ? {} : { hole: phase.hole }),
    };
  });
  if (all.length <= WORKFLOW_RUN_RAIL_MAX_STATIONS) {
    return { stations: all, hidden: 0, implicit: false };
  }
  // The window is anchored on the running station; when the run stops on a blank, that station is the anchor (the light is a warning-colored dashed line, not running).
  let anchor = all.findIndex(
    (station) => station.status === "running" || station.hole === "waiting",
  );
  if (anchor < 0) {
    for (let index = all.length - 1; index >= 0; index -= 1) {
      if (all[index]!.reached) {
        anchor = index;
        break;
      }
    }
  }
  if (anchor < 0) anchor = 0;
  const windowSize = RAIL_FOLD_RADIUS * 2 + 1;
  let start = Math.max(0, anchor - RAIL_FOLD_RADIUS);
  const end = Math.min(all.length, start + windowSize);
  start = Math.max(0, end - windowSize);
  const stations = all.slice(start, end);
  return { stations, hidden: all.length - stations.length, implicit: false };
}

/** The connector between parallel phases: the several stations running at once sit side by side rather than queueing. */
export const WORKFLOW_RUN_PARALLEL_SEPARATOR = " ∥ ";

/**
 * The names of stations running at the same time, joined into one segment in the tooltip. When parallel, the "current phase" is no longer one station: none is more current than the others,
 * so that segment is replaced by all the running station names.
 *
 * Returns `undefined` when only one (or zero) station is running: the caller falls back to `currentPhase`, and the copy stays word-for-word unchanged.
 */
export function workflowRunParallelPhaseLabel(
  phases: readonly SessionWorkflowPhaseSummary[],
): string | undefined {
  const running = phases.filter((phase) => phase.status === "running");
  return running.length > 1
    ? running.map((phase) => phase.name).join(WORKFLOW_RUN_PARALLEL_SEPARATOR)
    : undefined;
}

interface WorkflowRunLineSelection {
  lines: SessionWorkflowRunSummary[];
  /** The number of rows not drawn (the "+n" word). */
  overflow: number;
}

/**
 * Picks the rows to draw: running ones are always drawn; finished ones are drawn only when **unacknowledged** (acknowledged = the session has been opened).
 * The input order is already arranged by the projection (running ones first by start order, then the most recently finished), so this only filters and truncates.
 */
export function selectWorkflowRunLines(
  activity: SessionWorkflowActivity | undefined,
  isAcknowledged: (runId: string) => boolean,
): WorkflowRunLineSelection {
  if (activity === undefined) return { lines: [], overflow: 0 };
  const visible = activity.runs.filter(
    (run) => isSessionWorkflowRunLive(run.status) || !isAcknowledged(run.runId),
  );
  return {
    lines: visible.slice(0, WORKFLOW_RUN_LINE_MAX_LINES),
    overflow: Math.max(0, visible.length - WORKFLOW_RUN_LINE_MAX_LINES),
  };
}

/** Run ids that are finished (can be acknowledged): acknowledged as a batch when the session is opened. */
export function settledWorkflowRunIds(activity: SessionWorkflowActivity | undefined): string[] {
  if (activity === undefined) return [];
  return activity.runs
    .filter((run) => !isSessionWorkflowRunLive(run.status))
    .map((run) => run.runId);
}

/** The number of running runs (the pulse light and count next to a collapsed project group header). */
export function countLiveWorkflowRuns(activity: SessionWorkflowActivity | undefined): number {
  if (activity === undefined) return 0;
  return activity.runs.filter((run) => isSessionWorkflowRunLive(run.status)).length;
}
