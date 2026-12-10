import type { WorkflowRunState } from "@spark/shared/forge-protocol-v4";
import { laneRefsById, type LaneRef } from "@/components/workflow-graph/lane-name.js";
import {
  collapseStatuses,
  liveParticipantView,
  participantStatus,
  participantsOfPhase,
  withImplicitPhase,
} from "@/components/workflow-graph/participant-model.js";
import { phaseBinder } from "@/components/workflow-graph/instance-phases.js";
import type { PhaseNaming } from "@/components/workflow-graph/phase-name.js";
import { phaseMembers } from "@/components/workflow-graph/phase-model.js";
import { workflowRunOverlay } from "@/components/workflow-graph/run-status.js";
import {
  laneClassOf,
  type LaneClass,
  type StepRunStatus,
  type WorkflowCausalityGraphData,
} from "@/components/workflow-graph/types.js";
import { sharedTimelineModel } from "./timeline-cache.js";
import {
  isCurrentPhase,
  phaseStreamIndexes,
  stageStatuses,
  stationStatus,
  streamInk,
} from "./stage-lamps.js";
import {
  holeTable,
  railTouchesHole,
  stationFillOf,
  tailStubOf,
  timelineHoleGraph,
  type HoleLabels,
  type TimelineFill,
  type TimelineHole,
} from "./timeline-holes.js";
import {
  observePhase,
  phaseEntryFor,
  siteIdsOf,
  stationUnlisted,
  type StationUnlisted,
} from "./station-observation.js";
import {
  assignAirLanes,
  bandOf,
  foldPhaseBands,
  foldPhaseEdges,
  trackOf,
  type RailSpec,
  type TimelineRailKind,
} from "./timeline-bands.js";

/**
 * The timeline model.
 *
 * One pure function folds the bounded display and the `workflowRuns` projection into three things: stations (phases), rail segments (between two adjacent stations
 * with an edge), and arcs (non-adjacent edges). The chat card, the confirmation window, and the sidebar list all start from here - invariant 1
 * "one model, three consumers". No React, no DOM, no time.
 *
 * Order is **declaration order** (payload `phases[]` = the order of the first `phase()` markers), with no more ranks: two sibling phases sharing only a predecessor
 * line up in a column in declaration order, and the edge between them becomes an arc. Back edges are judged by **direction** (the target station is on the left), without reading the payload's
 * `back` - the analyzer marks a re-entry (a second `phase("plan")` marker) as a forward edge, and on screen it still points left.
 */

export type TimelineInk = "faint" | "strong" | "march";
export type { TimelineRailKind } from "./timeline-bands.js";
// Arc lane assignment is pure index combinatorics, living with the band fold in timeline-bands.ts; re-exported here so the render layer's entry point stays unchanged.
export { arcLaneCount, assignArcLanes } from "./timeline-bands.js";

export interface TimelinePill {
  /** The split participant id (instance card `${participant}@${ordinal}`); the React key and the handle for opening an instance. */
  key: string;
  lane: LaneRef;
  laneClass: LaneClass;
  /** The runtime name the engine emitted (a persona may rewrite the name in the script); when absent the lane display name is rendered. */
  runtimeName?: string;
  /** The avatar number assigned within a workflow by agent identity, reused across phases. */
  avatarIndex?: number;
  /** undefined when there is no run (a static pill, pixel-identical to pending). */
  status: StepRunStatus | undefined;
  /** The instance this pill corresponds to in the projection; synthetic lanes (workspace / unknown) have none. */
  instance?: { siteId: string; ordinal: number; sessionId?: string };
  /**
   * The slot identity the pill hands over: with an instance it is the instance's ordinal; without one it is the ordinal it **will**
   * have - member cards `member.index + 1`, single cards and `many` cards 1 (the engine numbers by site order). Only agent lanes in a live
   * run have it; with it, a sub-agent not yet started can also open a placeholder transcript tab.
   */
  slot?: { siteId: string; ordinal: number };
  /**
   * The handle the script pill hands over:
   * it has no instance and no session, and what it can open is the **whole run's script transcript**, landing on this station's first card.
   * Mutually exclusive with `slot`: only workspace lanes in a live run have it; with no run there is nothing to open.
   */
  workspace?: { phaseId: string };
  /** This participant's step ids in this phase (material for the sidebar row's activity and counts). */
  stepIds: string[];
  /** This instance has a pending escalated question (`run.pendingQuestions`); the roster's pin rule reads it. */
  asking?: true;
}

export interface TimelineStation {
  id: string;
  naming: PhaseNaming;
  pills: TimelinePill[];
  /** The fold of member step status; undefined when there is no run. */
  status: StepRunStatus | undefined;
  /** Any node in the projection lands on this station's site. */
  visited: boolean;
  /** The largest ordinal of nodes on this station's site; 0 = not arrived. */
  rounds: number;
  /** Is the source or target of any back edge (a leftward arc) - only such stations show `⟳ n`. */
  onLoop: boolean;
  /** The rail it is on (`timeline-bands.ts`); always 0 outside a band, i.e. the main line. */
  track: number;
  /** `settled / observed`; absent when not a single node was observed. Outside-table settled instances are also in these two numbers. */
  fraction?: { settled: number; observed: number };
  /** The outside-table entries the cap spent at this station (`station-observation.ts`); absent when none are missing. */
  unlisted?: StationUnlisted;
  /** The last station not yet closed in a streaming draft. */
  typing?: true;
  /** This station is a hole (`timeline-holes.ts`): dashed lamp, type badge; while waiting it is the current station. */
  hole?: TimelineHole;
  /** This station was written in by a fill (`fill` on the display phase): on hover, the fill region it belongs to lights up. */
  fill?: string;
  /** A neighbor station in the fill row's draft phase line: context only, 40% ink. */
  ghost?: true;
}

/** A stretch of rail between two consecutively joined stations on one rail; indices point into `stations`. */
export interface TimelineRail {
  from: number;
  to: number;
  ink: TimelineInk;
  /**
   * Absent = an ordinary segment on one rail; a band's two ends are `fork` / `merge`, two adjacent stations across rails within a band are `twin`, and a phase stream
   * between two adjacent stations on the same rail is `stream` (ink: both ends running `march`, something has passed `strong`).
   */
  kind?: TimelineRailKind;
  /** Touches an open / waiting hole: drawn dashed (it is not yet code there). */
  dashed?: true;
}

/**
 * A non-adjacent edge: `to < from` is a back edge. `lane` starts from 0, the one close to the rail is 0; only arcs that **intersect** in x get separate lanes
 * (see {@link assignArcLanes}), and unrelated arcs share the same height.
 */
export interface TimelineArc {
  from: number;
  to: number;
  lane: number;
  ink: TimelineInk;
  /** Which rail's air it is drawn in; lane assignment is computed per air, so `arcLaneCount` must first filter by `air`. */
  air: number;
  /** A non-adjacent phase stream: ink by the stream's rules, does not march, and does not put a loop on stations. */
  stream?: true;
}

/** A rail within a band; `stations` are its members, in declaration order. */
export interface TimelineTrack {
  stations: number[];
  /** The ink of the fork entering this rail; with no predecessor, by whether the first station has been reached. */
  entry: TimelineInk;
  /** The ink of this rail merging out; with no merge station, by whether the last station has been reached. */
  exit: TimelineInk;
}

/** A band: a contiguous stretch of stations in declaration order, split onto several rails; arcs treat it as one node (`timeline-bands.ts`). */
export interface TimelineBand {
  from: number;
  to: number;
  /** The predecessor station where it forks; when absent there is only a small tail on screen. */
  pred?: number;
  /** The successor station where it merges; when absent there is only a small stub on screen. */
  join?: number;
  tracks: TimelineTrack[];
}

export interface WorkflowTimelineModel {
  stations: TimelineStation[];
  rails: TimelineRail[];
  arcs: TimelineArc[];
  /** Bands folded from parallel phases, in ascending `from` order; empty for a timeline with no `alongside`. */
  bands: TimelineBand[];
  /** The running station (the rightmost when several); undefined if none. */
  runningIndex: number | undefined;
  /** Whether a run projection takes part (decides whether lamps / ink have anything to say). */
  live: boolean;
  /** Streaming draft: stations are written out character by character by the pen, sub-agents are only counted not drawn (`draft-scan.ts`). The analyzer's model does not have it. */
  draft?: { agents: number };
  /** The heads left by fills with phases (`timeline-holes.ts`), in ascending `from` order; empty when there are no fills. */
  fills?: TimelineFill[];
  /** Hole id → the id of the hole wrapping it (holeParentsOf in `timeline-holes.ts`); on hover the outer region lights up by it. */
  holeParents?: Readonly<Record<string, string>>;
  /** The last station is a tail hole: `open` draws a 40px fading dashed stub, `filled` keeps only 40px of room. */
  tailStub?: "open" | "filled";
}

/**
 * One model, three consumers (invariant 1): the card, the details page, and the sidebar list get the **same** model object in the same frame,
 * memoized by the object identity of (graph, run) - why identity is the right key is in `timeline-cache.ts`. The model is read-only,
 * and no consumer changes it, so sharing is also incidentally the source of reference stability.
 */
export function buildWorkflowTimeline(
  input: WorkflowCausalityGraphData,
  run: WorkflowRunState | undefined,
  /**
   * Names and types of filled holes (docs/dynamic-workflow/presentation.md "Holes on the timeline"): for a static graph with no run
   * (confirmation window, fill row) passed in from the tool input. Giving it bypasses the shared cache - that table is keyed by (graph, run).
   */
  holeLabels?: HoleLabels,
): WorkflowTimelineModel {
  if (holeLabels !== undefined) return computeWorkflowTimeline(input, run, holeLabels);
  return sharedTimelineModel(input, run, () => computeWorkflowTimeline(input, run, undefined));
}

function computeWorkflowTimeline(
  input: WorkflowCausalityGraphData,
  run: WorkflowRunState | undefined,
  holeLabels: HoleLabels | undefined,
): WorkflowTimelineModel {
  // A hole phase already represented by a head does not become a station; the parent table is computed from the graph before shrinking, so nesting does not break (timeline-holes.ts).
  const { graph, parents, phases } = timelineHoleGraph(withImplicitPhase(input));
  const index = new Map(phases.map((phase, i) => [phase.id, i]));
  const members = phaseMembers(graph);
  const holes = holeTable(graph, phases, run, holeLabels, parents);
  const overlay = workflowRunOverlay(run, graph);
  const live = liveParticipantView(graph, run);
  const binder = phaseBinder(graph, run);
  const laneRefs = laneRefsById(graph.lanes);
  const sessionByInstance = new Map(
    (run?.actors ?? []).map((actor) => [`${actor.siteId}@${actor.ordinal}`, actor.sessionId]),
  );
  const askingInstances = new Set(
    (run?.pendingQuestions ?? [])
      .filter(
        (question) => question.actorSiteId !== undefined && question.actorOrdinal !== undefined,
      )
      .map((question) => `${question.actorSiteId}@${question.actorOrdinal}`),
  );

  // Edges: first de-duplicate by index (self-loops and edges pointing at unlisted phases have nothing to say at this granularity), then hand to the band fold -
  // adjacent ones become rail segments, the rest become arcs, and the band eats the few for fork and merge (`timeline-bands.ts`).
  const edges: { from: number; to: number }[] = [];
  const seen = new Set<string>();
  for (const edge of graph.phaseEdges ?? []) {
    const from = index.get(edge.from);
    const to = index.get(edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    const key = `${from}>${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ from, to });
  }
  // Phase streams (spec "Streams"): likewise de-duplicated by index; they take stages on one line out of the band.
  const streams = phaseStreamIndexes(graph.phaseStreams, index);
  const alongsideIndexes = phases.map((phase) =>
    (phase.alongside ?? []).flatMap((id) => {
      const at = index.get(id);
      return at === undefined ? [] : [at];
    }),
  );
  const folded = foldPhaseBands(phases.length, alongsideIndexes, streams);
  const fold = foldPhaseEdges(phases.length, folded, edges, streams);
  const arcPairs = [...fold.arcs].sort(
    (left, right) => Math.abs(left.from - left.to) - Math.abs(right.from - right.to),
  );
  // Both ends of a back edge get a loop; when an endpoint is in a band the whole band gets the loop - a band is one node, and what is re-entered is the whole band.
  const onLoop = new Set<number>();
  for (const arc of arcPairs) {
    if (arc.to >= arc.from || arc.stream) continue;
    for (const end of [arc.from, arc.to]) {
      const band = bandOf(folded, end);
      if (band === undefined) onLoop.add(end);
      else for (let i = band.from; i <= band.to; i += 1) onLoop.add(i);
    }
  }

  // Name hashes collide; assign consecutive numbers by instance identity, so the same agent keeps the same avatar across phases.
  const avatarIndexes = new Map<string, number>();
  const nodeStatuses: (StepRunStatus | undefined)[] = [];
  const entered: boolean[] = [];
  const hasMembers: boolean[] = [];
  const stations: TimelineStation[] = phases.map((phase, i) => {
    const memberSteps = members.get(phase.id) ?? [];
    const unlisted = stationUnlisted(run, binder, phase.id);
    const observed = observePhase(
      run,
      siteIdsOf(memberSteps),
      phaseEntryFor(run, phase.name),
      (node) => binder.has(phase.id, node.phaseName),
      unlisted,
    );
    const pills: TimelinePill[] = participantsOfPhase(live.graph, phase.id).map((participant) => {
      const instance = live.instances[participant.id];
      const lane = laneRefs.get(participant.lane) ?? {
        id: participant.lane,
        laneClass: laneClassOf(participant.lane),
      };
      // An empty fold = this sub-agent did nothing at this station in this run: hollow is honest. undefined is left only for
      // static pills with no run.
      const status =
        run === undefined
          ? undefined
          : (participantStatus(participant, overlay.statuses, live.participantStatuses) ??
            "pending");
      const sessionId =
        instance === undefined
          ? undefined
          : sessionByInstance.get(`${participant.lane}@${instance.ordinal}`);
      const slot =
        run !== undefined && lane.laneClass === "agent"
          ? {
              ordinal: instance?.ordinal ?? (participant.member?.index ?? 0) + 1,
              siteId: participant.lane,
            }
          : undefined;
      const avatarKey = `${participant.lane}@${instance?.ordinal ?? (participant.member?.index ?? 0) + 1}`;
      if (lane.laneClass === "agent" && !avatarIndexes.has(avatarKey)) {
        avatarIndexes.set(avatarKey, avatarIndexes.size);
      }
      return {
        ...(lane.laneClass === "agent" ? { avatarIndex: avatarIndexes.get(avatarKey)! } : {}),
        key: participant.id,
        lane,
        laneClass: lane.laneClass,
        ...(instance?.name === undefined ? {} : { runtimeName: instance.name }),
        status,
        ...(instance === undefined
          ? {}
          : {
              instance: {
                ordinal: instance.ordinal,
                siteId: participant.lane,
                ...(sessionId === undefined ? {} : { sessionId }),
              },
            }),
        ...(slot === undefined ? {} : { slot }),
        ...(run !== undefined && lane.laneClass === "workspace"
          ? { workspace: { phaseId: phase.id } }
          : {}),
        stepIds: [...participant.steps],
        ...(instance !== undefined && askingInstances.has(`${participant.lane}@${instance.ordinal}`)
          ? { asking: true as const }
          : {}),
      };
    });
    const nodeStatus = collapseStatuses(
      memberSteps.map((step) => step.id),
      overlay.statuses,
    );
    nodeStatuses.push(nodeStatus);
    entered.push(observed.entered);
    hasMembers.push(memberSteps.length > 0);
    // A run parked on a hole: that station is the current station (the segment entering it marches, the camera aims at it), and how the lamp is drawn is said by `hole`.
    const hole = holes.byPhase.get(phase.id);
    const waiting = hole?.state === "waiting";
    return {
      id: phase.id,
      naming: { id: phase.id, ...(phase.name === undefined ? {} : { name: phase.name }) },
      pills,
      status: waiting
        ? "running"
        : stationStatus(run, nodeStatus, isCurrentPhase(run, phase.name), observed.entered),
      visited: observed.visited || waiting,
      rounds: observed.rounds,
      ...(hole === undefined ? {} : { hole }),
      ...stationFillOf(phase, hole),
      onLoop: onLoop.has(i),
      track: trackOf(folded, i),
      ...(observed.observed === 0
        ? {}
        : { fraction: { observed: observed.observed, settled: observed.settled } }),
      ...(unlisted === undefined ? {} : { unlisted }),
    };
  });

  // Stage lamps (spec "Station status"): a station that is parallel or has a stream, and has member steps, looks only at its own nodes and the stations feeding it.
  const staged = stageStatuses({
    alongside: alongsideIndexes,
    entered,
    hasMembers,
    nodeStatuses,
    run,
    sequential: stations.map((station) => station.status),
    streams,
  });
  // A hole waiting for a fill stays running as before (the run is parked on it): it is also a parallel station while in a future, so do not let the stage rule
  // change it by "no nodes → pending" (two rules aligned when dwf-recursive and dwf-pipeline-display merged).
  stations.forEach((station, i) => {
    if (station.hole?.state !== "waiting") station.status = staged[i];
  });

  const visited = (i: number): boolean => stations[i]?.visited === true;
  let runningIndex: number | undefined;
  for (let i = stations.length - 1; i >= 0; i -= 1) {
    if (stations[i]?.status === "running") {
      runningIndex = i;
      break;
    }
  }

  const rails: TimelineRail[] = fold.rails.map((rail: RailSpec) => ({
    from: rail.from,
    ink:
      rail.kind === "stream"
        ? streamInk(stations[rail.from]!, stations[rail.to]!)
        : visited(rail.from) && visited(rail.to)
          ? ("strong" as TimelineInk)
          : "faint",
    ...(rail.kind === undefined ? {} : { kind: rail.kind }),
    to: rail.to,
    ...(railTouchesHole(stations, rail) ? { dashed: true as const } : {}),
  }));
  const lanes = assignAirLanes(arcPairs);
  const arcs: TimelineArc[] = arcPairs.map((arc, at) => {
    const back = arc.to < arc.from;
    const strong = back
      ? visited(arc.from) && (stations[arc.to]?.rounds ?? 0) >= 2
      : visited(arc.from) && visited(arc.to);
    return {
      air: arc.air,
      from: arc.from,
      ink: arc.stream
        ? streamInk(stations[arc.from]!, stations[arc.to]!)
        : strong
          ? "strong"
          : "faint",
      lane: lanes[at] ?? 0,
      ...(arc.stream ? { stream: true as const } : {}),
      to: arc.to,
    };
  });

  // Marching edge: the one entering the running phase from the previous settled phase. The projection has no timestamps, so by three rules
  // take the most honest one: re-entry back edge > rail segment entering the station > any arc landing on the station.
  // Each running station goes through once - two rails in a band can run at the same time, and each of their forks should light.
  for (let r = 0; r < stations.length; r += 1) {
    if (stations[r]?.status !== "running") continue;
    const entry = bandOf(folded, r)?.from ?? r;
    // Stream rails and stream arcs do not take part (spec "March", last paragraph): their ink already says whether anything is passing.
    const reentry = arcs.find(
      (arc) =>
        !arc.stream &&
        arc.to === entry &&
        arc.from > arc.to &&
        visited(arc.from) &&
        stations[r]!.rounds >= 2,
    );
    if (reentry !== undefined) {
      reentry.ink = "march";
      continue;
    }
    // A double segment is not a road the control flow walked; it only says "these two stations are parallel" and never marches.
    const inbound = rails.filter(
      (rail) =>
        rail.to === r && rail.kind !== "twin" && rail.kind !== "stream" && visited(rail.from),
    );
    if (inbound.length > 0) {
      for (const rail of inbound) rail.ink = "march";
      continue;
    }
    const landing = arcs.find((arc) => !arc.stream && arc.to === r && visited(arc.from));
    if (landing !== undefined) landing.ink = "march";
  }

  const railInk = (from: number, to: number): TimelineInk =>
    rails.find((rail) => rail.from === from && rail.to === to && rail.kind !== "twin")?.ink ??
    "faint";
  const bands: TimelineBand[] = fold.bands.map((band) => ({
    from: band.from,
    ...(band.join === undefined ? {} : { join: band.join }),
    ...(band.pred === undefined ? {} : { pred: band.pred }),
    to: band.to,
    tracks: band.tracks.map((members) => {
      const head = members[0]!;
      const tail = members[members.length - 1]!;
      return {
        entry:
          band.pred === undefined
            ? ((visited(head) ? "strong" : "faint") as TimelineInk)
            : railInk(band.pred, head),
        exit:
          band.join === undefined
            ? ((visited(tail) ? "strong" : "faint") as TimelineInk)
            : railInk(tail, band.join),
        stations: [...members],
      };
    }),
  }));

  const tailStub = tailStubOf(stations);
  return {
    arcs,
    bands,
    fills: holes.fills,
    ...(Object.keys(holes.parents).length === 0 ? {} : { holeParents: holes.parents }),
    live: run !== undefined,
    rails,
    runningIndex,
    stations,
    ...(tailStub === undefined ? {} : { tailStub }),
  };
}
