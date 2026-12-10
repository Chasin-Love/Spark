import {
  WORKFLOW_HOLE_SITE_ID_PATTERN,
  type WorkflowRunState,
} from "@spark/shared/forge-protocol-v4";
import type { WorkflowCausalityGraphData } from "@/components/workflow-graph/types.js";
import type { TimelineRail, TimelineStation, WorkflowTimelineModel } from "./timeline-model.js";

/**
 * Derivation of holes on the timeline model (docs/dynamic-workflow/presentation.md "Holes on the timeline").
 * Split out of timeline-model.ts (max-lines gate): there it only asks "is this station a hole" when building a station and asks
 * "where is the head, does the tail need an extra 40px" at the close; all the rules are here. No React, no DOM, no time.
 *
 * A hole is a phase (id = site id, name = literal, rule 9012 guarantees unique names):
 *   - **Open**: display's `holes[]` lists it (and whether it is a tail); while the run is parked on it, `run.holes` says it is waiting.
 *   - **Filled**: display's `holes[]` no longer lists it; the phases and sites it wrote carry `fill: <its id>`. For a fill with phases,
 *     the body's stations stand where the hole was, and the hole keeps only a **head** (pen · name) hung above them; for a fill with no phases, the hole's own
 *     phase holds the body's asks, the station keeps its name, and a pen mark is added beside the name.
 * A filled hole's name has no landing on display (it is no longer a site), so it is taken from `run.holes`; a static graph with no run
 * (confirmation window, fill row) has the caller pass `holeLabels`; with neither it falls back to the site id - better than empty.
 * A hole's type (the T of `hole<T>`) is on the wire but not on the UI: it is a compile contract, not meant for the user to read.
 *
 * **Nesting**: a fill can contain further holes. A hole id is a name key (`hole#<8 hex digits>`) and does not grow with depth, so nesting
 * is not in the id: a hole's **own** phase / site carries `fill: <the hole wrapping it>` (top-level holes have none), from which the parent table {@link HoleTable.parents}
 * is derived. The outer head covers all stations whose `fill` is it or any layer of hole within it, and the inner region
 * lies inside the outer; heads are in ascending `from` order, outer first for the same start (the outer region is drawn first, the inner overlaid on top).
 * Reason for the fix: before 2026-09-29 ids were concatenated layer by layer (`hole#1/hole#1`), and eight or nine steps of chaining hit the protocol's 64-character cap.
 *
 * A station's `fill` answers "which fill region does this station belong to": generally just the phase's `fill`; the **own station of a filled hole** belongs to
 * its own region (hovering it lights itself, and when it was just filled it lands together), so it takes its own id, see {@link stationFillOf}.
 */
export type TimelineHoleState = "open" | "waiting" | "filled";

export interface TimelineHole {
  siteId: string;
  state: TimelineHoleState;
  /** The prompt the main agent received (while waiting, from `run.holes`); the side panel's waiting body draws it. */
  prompt?: string;
  /** The script's tail: the rail runs another 40px after it. */
  tail?: true;
  /** The arrival moment (while waiting); the fill moment (once filled). */
  since?: number;
  filledAt?: number;
  filledBy?: string;
}

/** The head left by a fill with phases: covers the stations `from..to` (indices point into `stations`). */
export interface TimelineFill {
  holeId: string;
  name: string;
  from: number;
  to: number;
  filledAt?: number;
}

export type HoleLabels = ReadonlyMap<string, { name: string }>;

export function isHoleSiteId(id: string): boolean {
  return WORKFLOW_HOLE_SITE_ID_PATTERN.test(id);
}

/** Hole id → the id of the hole wrapping it (top-level holes are not in the table). */
export type HoleParents = Readonly<Record<string, string>>;

/** Every layer of hole going outward along the parent table from `id` (itself first); cycle guard: the same id is not walked a second time. */
function holeAncestors(id: string, parents: HoleParents): string[] {
  const out: string[] = [];
  for (
    let cur: string | undefined = id;
    cur !== undefined && !out.includes(cur);
    cur = parents[cur]
  ) {
    if (isHoleSiteId(cur)) out.push(cur);
  }
  return out;
}

/** Whether `id` is the fill `holeId` itself, or a hole inside it (at any depth). */
export function fillContains(holeId: string, id: string, parents: HoleParents): boolean {
  return holeAncestors(id, parents).includes(holeId);
}

/**
 * Parent table: the `fill` on each hole's own phase and station is the hole wrapping it (analyzer convention, docs/analysis.md "Sites").
 * Phases take priority (a filled hole keeps only a phase), stations are the fallback (an open hole on display is a station of kind hole).
 */
export function holeParentsOf(
  graph: Pick<WorkflowCausalityGraphData, "steps">,
  phases: readonly { id: string; fill?: string }[],
): HoleParents {
  const parents: Record<string, string> = {};
  for (const step of graph.steps) {
    if (step.kind === "hole" && step.fill !== undefined && step.fill !== step.id)
      parents[step.id] = step.fill;
  }
  for (const phase of phases) {
    if (isHoleSiteId(phase.id) && phase.fill !== undefined && phase.fill !== phase.id)
      parents[phase.id] = phase.fill;
  }
  return parents;
}

/**
 * Take off the timeline the hole phases that "the head already represents": filled, with no members of their own, and with other stations in their body.
 * The analyzer keeps such phases in the table (the sidebar and `phaseNames` rely on them to read out every chaining step's name, docs/analysis.md
 * "Sites"), but on the timeline it would only be an empty lamp before the body - the head has already said its name. When removing, the edges into it are joined to the edges
 * out of it (`a → h → b` becomes `a → b`), so the rail does not break; a fill with no body stations is not removed (its station carries the pen mark, the only trace).
 */
export function withoutHeadedHolePhases(
  graph: WorkflowCausalityGraphData,
): WorkflowCausalityGraphData {
  const phases = graph.phases ?? [];
  const open = new Set((graph.holes ?? []).map((hole) => hole.siteId));
  const withMembers = new Set(
    graph.steps.flatMap((step) => (step.phase === undefined ? [] : [step.phase])),
  );
  const parents = holeParentsOf(graph, phases);
  const hidden = new Set(
    phases
      .filter(
        (phase) => isHoleSiteId(phase.id) && !open.has(phase.id) && !withMembers.has(phase.id),
      )
      .filter((hole) =>
        phases.some(
          (phase) =>
            phase.id !== hole.id &&
            phase.fill !== undefined &&
            fillContains(hole.id, phase.fill, parents),
        ),
      )
      .map((phase) => phase.id),
  );
  if (hidden.size === 0) return graph;
  // Shrink one by one: after each removal, join the paths passing through it, so several consecutive removed phases also connect.
  let edges = [...(graph.phaseEdges ?? [])];
  for (const id of hidden) {
    const into = edges.filter((edge) => edge.to === id && edge.from !== id);
    const out = edges.filter((edge) => edge.from === id && edge.to !== id);
    edges = edges.filter((edge) => edge.from !== id && edge.to !== id);
    for (const a of into)
      for (const b of out)
        edges.push({ from: a.from, to: b.to, ...(b.back === true ? { back: true } : {}) });
  }
  const seen = new Set<string>();
  const phaseEdges = edges.filter((edge) => {
    const key = `${edge.from}>${edge.to}>${edge.back === true ? 1 : 0}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    ...graph,
    phaseEdges,
    phases: phases
      .filter((phase) => !hidden.has(phase.id))
      .map((phase) =>
        phase.alongside === undefined
          ? phase
          : { ...phase, alongside: phase.alongside.filter((id) => !hidden.has(id)) },
      ),
  };
}

/**
 * The graph the timeline builds its stations from: hole phases already represented by a head are removed ({@link withoutHeadedHolePhases}), while the parent table is computed from the graph **before
 * removal** - a removed hole is still the parent of the holes in its body, so nesting does not break.
 */
export function timelineHoleGraph(full: WorkflowCausalityGraphData): {
  graph: WorkflowCausalityGraphData;
  phases: NonNullable<WorkflowCausalityGraphData["phases"]>;
  parents: HoleParents;
} {
  const graph = withoutHeadedHolePhases(full);
  return { graph, parents: holeParentsOf(full, full.phases ?? []), phases: graph.phases ?? [] };
}

/** Which fill region a station belongs to (a field spread into the station): a filled hole's own station belongs to itself, other stations belong to the phase's `fill`. */
export function stationFillOf(
  phase: { id: string; fill?: string },
  hole: TimelineHole | undefined,
): { fill?: string } {
  const fill = hole?.state === "filled" ? phase.id : phase.fill;
  return fill === undefined ? {} : { fill };
}

export interface HoleTable {
  /** Phase id → this station is a hole (those whose own phase is still in the table). */
  byPhase: ReadonlyMap<string, TimelineHole>;
  /** Heads of fills with phases, in ascending `from` order. */
  fills: TimelineFill[];
  /** The containment relation among holes (see {@link holeParentsOf}). */
  parents: HoleParents;
}

/**
 * Read the hole table from display and run. `phases` is the phase table the model builds stations from (implicit phases already synthesized), with indices matching stations.
 */
export function holeTable(
  graph: WorkflowCausalityGraphData,
  phases: readonly NonNullable<WorkflowCausalityGraphData["phases"]>[number][],
  run: WorkflowRunState | undefined,
  labels: HoleLabels | undefined,
  /** The parent table computed from the graph **before shrinking** (a removed hole phase is still the parent of the holes in its body); computed in place when absent. */
  parents: HoleParents = holeParentsOf(graph, phases),
): HoleTable {
  const runHoles = new Map((run?.holes ?? []).map((hole) => [hole.siteId, hole]));
  const index = new Map(phases.map((phase, i) => [phase.id, i]));
  const byPhase = new Map<string, TimelineHole>();
  const open = new Set<string>();
  for (const hole of graph.holes ?? []) {
    open.add(hole.siteId);
    const live = runHoles.get(hole.siteId);
    const waiting = live?.state === "waiting";
    byPhase.set(hole.siteId, {
      siteId: hole.siteId,
      state: waiting ? "waiting" : "open",
      ...(hole.tail === true ? { tail: true as const } : {}),
      ...(waiting && live.since !== undefined ? { since: live.since } : {}),
      ...(waiting && live.prompt !== undefined ? { prompt: live.prompt } : {}),
    });
  }
  // Filled holes: those the run recorded as filled, those named by some phase / site's `fill`, and those whose phase id is itself a hole id.
  const filled = new Set<string>();
  for (const hole of runHoles.values()) if (hole.state === "filled") filled.add(hole.siteId);
  // A named hole together with each of its outer layers: after an inner fill, the outer may no longer be named directly by any phase.
  for (const phase of phases) {
    if (phase.fill !== undefined)
      for (const id of holeAncestors(phase.fill, parents)) filled.add(id);
    if (isHoleSiteId(phase.id)) filled.add(phase.id);
  }
  for (const step of graph.steps) {
    if (step.fill !== undefined) for (const id of holeAncestors(step.fill, parents)) filled.add(id);
  }
  for (const id of open) filled.delete(id);

  const fills: TimelineFill[] = [];
  const last = phases.length - 1;
  for (const holeId of filled) {
    const live = runHoles.get(holeId);
    const label = labels?.get(holeId);
    const own = index.get(holeId);
    // Body: stations whose `fill` is it, or any layer of hole within it - the outer's span covers the inner. Its own station is not in the body
    // (its `fill` is the outer), and when right before the body it is grouped under the head below.
    const body = phases.flatMap((phase, i) =>
      phase.fill !== undefined && fillContains(holeId, phase.fill, parents) ? [i] : [],
    );
    if (own !== undefined) {
      byPhase.set(holeId, {
        siteId: holeId,
        state: "filled",
        // A hole whose station sits at the end of the table is the script's tail: after filling it still keeps 40px, so the head has room.
        ...(own === last && body.length === 0 ? { tail: true as const } : {}),
        ...(live?.filledAt === undefined ? {} : { filledAt: live.filledAt }),
        ...(live?.filledBy === undefined ? {} : { filledBy: live.filledBy }),
      });
    }
    if (body.length === 0) continue;
    // A hole's own phase right before the body is also grouped under the head (statements of the body before the first marker land at that station).
    const from = own !== undefined && own === Math.min(...body) - 1 ? own : Math.min(...body);
    fills.push({
      holeId,
      name: live?.name ?? label?.name ?? holeId,
      from,
      to: Math.max(...body),
      ...(live?.filledAt === undefined ? {} : { filledAt: live.filledAt }),
    });
  }
  // Outer first for the same start: longer span first, and for the same span by nesting depth (outer is shallower). Reason for the fix: since ids are no longer concatenated layer by layer,
  // the order collected along the parent table is inner to outer, and relying on insertion order would put the inner head before the outer.
  const depth = (id: string): number => holeAncestors(id, parents).length;
  fills.sort(
    (left, right) =>
      left.from - right.from || right.to - left.to || depth(left.holeId) - depth(right.holeId),
  );
  return { byPhase, fills, parents };
}

/** Tail hole: open / waiting → a 40px fading dashed stub; after a no-phase fill → only 40px of room (the head has to land). */
export function tailStubOf(stations: readonly TimelineStation[]): "open" | "filled" | undefined {
  const hole = stations[stations.length - 1]?.hole;
  if (hole === undefined || hole.tail !== true) return undefined;
  return hole.state === "filled" ? "filled" : "open";
}

/** A rail segment touching an open / waiting hole is dashed: it is not yet code there. */
export function railTouchesHole(
  stations: readonly TimelineStation[],
  rail: Pick<TimelineRail, "from" | "to">,
): boolean {
  const at = (i: number): boolean => {
    const state = stations[i]?.hole?.state;
    return state === "open" || state === "waiting";
  };
  return at(rail.from) || at(rail.to);
}

/**
 * The draft phase line for the fill row (docs/dynamic-workflow/presentation.md "The fill row"): the stretch of the parent rail where the fill sits
 * - the fill's station in full ink, one neighboring station ghost on each side (40%) - and no other stations drawn. Arcs, bands, and run state are all left out: this is a static picture saying
 * "where the new station lands between which two stations". undefined when the hole is not recognized.
 */
export function narrowTimelineToFill(
  model: WorkflowTimelineModel,
  holeId: string,
): WorkflowTimelineModel | undefined {
  const fill = model.fills?.find((candidate) => candidate.holeId === holeId);
  let from: number;
  let to: number;
  if (fill !== undefined) {
    from = fill.from;
    to = fill.to;
  } else {
    const own = model.stations.findIndex(
      (station) => station.hole?.siteId === holeId && station.hole.state === "filled",
    );
    if (own < 0) return undefined;
    from = own;
    to = own;
  }
  const start = Math.max(0, from - 1);
  const end = Math.min(model.stations.length - 1, to + 1);
  const stations = model.stations.slice(start, end + 1).map((station, i) => {
    const at = start + i;
    const ghost = at < from || at > to;
    const { typing: _typing, ...rest } = station;
    void _typing;
    return ghost ? { ...rest, ghost: true as const } : rest;
  });
  const rails = model.rails.flatMap((rail) =>
    rail.kind === undefined && rail.from >= start && rail.to <= end && rail.to === rail.from + 1
      ? [{ ...rail, from: rail.from - start, to: rail.to - start }]
      : [],
  );
  const includesLast = end === model.stations.length - 1;
  return {
    arcs: [],
    bands: [],
    fills: fill === undefined ? [] : [{ ...fill, from: from - start, to: to - start }],
    live: false,
    rails,
    runningIndex: undefined,
    stations,
    ...(includesLast && model.tailStub !== undefined ? { tailStub: model.tailStub } : {}),
  };
}
