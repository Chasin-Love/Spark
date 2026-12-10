// ============================================================
// CreateWorkflow display graph bounding - a bounded projection of the tool output boundary
// ============================================================
// Split out of create-workflow.ts: the stage vocabulary pushed the
// handler file past the max-lines cap, and the trimming itself is a self-contained piece of pure logic - the analyzer's full graph in, the contract
// shape out, no I/O, no memo, no ports. The same precedent as zcode-protocol-v4/create-workflow-display.ts split out of
// rows.ts.
//
// What lives here is a **display graph**, no longer a mirror of the causal graph. The second layer is subagent-oriented: the step layer keeps only the site table
// (keys for run state and the inspector; no longer drawn, no longer carrying edges); the participant layer (each stage's subagent card + handoff edges) is fed by the
// analyzer's handoff-graph projection, with this layer only bounding and forwarding; the stage layer is still the control-flow graph's stage quotient, still reduced by this layer
// (folding and condensation reductions in create-workflow-graph-fold.ts). Edges have only one shape, `{from, to, back?}`;
// region / certainty / edge kinds stay in the analyzer and the GUI never reads them. Function names and payload field names follow history.

import {
  CREATE_WORKFLOW_GRAPH_MAX_HANDOFF_TYPES,
  CREATE_WORKFLOW_GRAPH_MAX_HANDOFFS,
  CREATE_WORKFLOW_GRAPH_MAX_HOLES,
  CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS,
  CREATE_WORKFLOW_GRAPH_MAX_LANES,
  CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS,
  CREATE_WORKFLOW_GRAPH_MAX_PARTICIPANTS,
  CREATE_WORKFLOW_GRAPH_MAX_PHASE_EDGES,
  CREATE_WORKFLOW_GRAPH_MAX_PHASES,
  CREATE_WORKFLOW_GRAPH_MAX_STEPS,
  type CreateWorkflowCausalityGraph,
  type CreateWorkflowEdge,
  type CreateWorkflowHandoff,
  type CreateWorkflowHole,
  type CreateWorkflowLane,
  type CreateWorkflowNamePattern,
  type CreateWorkflowParticipant,
  type CreateWorkflowPhase,
  type CreateWorkflowStep,
  type CreateWorkflowStream,
} from "@spark/contracts";
import {
  FLOW_ABORT,
  FLOW_ENTRY,
  FLOW_SINK,
  type CausalityGraph,
  type ControlFlowGraph,
  type FlowHole,
  type HandoffGraph,
  UNPHASED,
  // The browser-side replay view reuses this function directly: it goes through the /projections
  // subpath rather than the root barrel, which would drag the typescript compiler into the browser bundle. Semantics identical to the root-barrel export.
} from "@spark/dynamic-workflow/projections";
// The folding and reduction of stage edges (including condensation rules on cyclic input) is its own module; see that file's header.
import { foldPhaseEdges, type RawEdge } from "./create-workflow-graph-fold.js";

// display does not pass through the tool result budget: the graph must be length-capped independently before entering the tool output (and thence live events and persisted
// metadata). The sets reference each other, so the trim order is fixed - steps first (source order, tail-truncated to keep the
// script's beginning), then converge to the lanes they reference, finally filter edges and sinks by surviving steps. Referential integrity outranks
// quantity kept: rather draw less than hand the UI ids pointing at nonexistent nodes.
export function boundCausalityGraph(
  graph: CausalityGraph,
  flow?: ControlFlowGraph,
  handoff?: HandoffGraph,
): CreateWorkflowCausalityGraph {
  let truncated = graph.steps.length > CREATE_WORKFLOW_GRAPH_MAX_STEPS;
  const headSteps = graph.steps.slice(0, CREATE_WORKFLOW_GRAPH_MAX_STEPS);

  // 1. Lanes: only the ones the surviving steps stand in, in the graph's lane order
  //    (workspace first, actors in creation order).
  const wantedLanes = new Set<string>();
  for (const step of headSteps) {
    wantedLanes.add(step.lane);
    for (const lane of step.lanes ?? []) wantedLanes.add(lane);
  }
  const laneList = graph.lanes.filter((lane) => wantedLanes.has(lane.id));
  truncated = truncated || laneList.length > CREATE_WORKFLOW_GRAPH_MAX_LANES;
  const keptLanes = laneList.slice(0, CREATE_WORKFLOW_GRAPH_MAX_LANES);
  const laneIds = new Set(keptLanes.map((lane) => lane.id));

  // 2. A step whose own lane got dropped has nowhere to sit; a may-set narrows instead.
  const steps = headSteps.filter((step) => laneIds.has(step.lane));
  truncated = truncated || steps.length < headSteps.length;
  const stepIds = new Set(steps.map((step) => step.id));

  // 3. Participants and hand-offs (the analyzer's projection, already reduced and in
  //    stack order). A card's steps narrow to the surviving ones and a card left with none
  //    goes; the list then truncates in order (the opener survives, the tail does not),
  //    and hand-offs touching a dropped card go with it. A dropped card's steps stay in
  //    `steps` — run status still joins on them, they just have no card.
  const laneOk = (lane: string): boolean => laneIds.has(lane);
  const participantList: CreateWorkflowParticipant[] = [];
  for (const participant of handoff?.participants ?? []) {
    if (!laneOk(participant.lane)) continue;
    const memberSteps = participant.steps.filter((id) => stepIds.has(id));
    if (memberSteps.length === 0) continue;
    participantList.push({
      id: boundGraphText(participant.id, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
      phase: boundGraphText(participant.phase, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
      lane: boundGraphText(participant.lane, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
      steps: memberSteps
        .slice(0, CREATE_WORKFLOW_GRAPH_MAX_STEPS)
        .map((id) => boundGraphText(id, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS)),
      ...(participant.member === undefined ? {} : { member: { ...participant.member } }),
      ...(participant.many === true ? { many: true as const } : {}),
    });
  }
  truncated = truncated || participantList.length < (handoff?.participants.length ?? 0);
  truncated = truncated || participantList.length > CREATE_WORKFLOW_GRAPH_MAX_PARTICIPANTS;
  const participants = participantList.slice(0, CREATE_WORKFLOW_GRAPH_MAX_PARTICIPANTS);
  const participantIds = new Set(participants.map((participant) => participant.id));
  const handoffList: CreateWorkflowHandoff[] = (handoff?.handoffs ?? [])
    .filter((edge) => participantIds.has(edge.from) && participantIds.has(edge.to))
    .map((edge) => {
      const types = (edge.types ?? [])
        .slice(0, CREATE_WORKFLOW_GRAPH_MAX_HANDOFF_TYPES)
        .map((type) => boundGraphText(type, CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS))
        .filter((type) => type.length > 0);
      return {
        from: boundGraphText(edge.from, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
        to: boundGraphText(edge.to, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
        ...(edge.back === true ? { back: true as const } : {}),
        ...(types.length > 0 ? { types } : {}),
      };
    });
  truncated = truncated || handoffList.length < (handoff?.handoffs.length ?? 0);
  truncated = truncated || handoffList.length > CREATE_WORKFLOW_GRAPH_MAX_HANDOFFS;
  const handoffs = handoffList.slice(0, CREATE_WORKFLOW_GRAPH_MAX_HANDOFFS);

  const sink = (graph.sink?.fedBy ?? [])
    .filter((id) => stepIds.has(id))
    .slice(0, CREATE_WORKFLOW_GRAPH_MAX_STEPS)
    .map((id) => boundGraphText(id, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS));

  // 4. Phases: the vocabulary is all-or-nothing and comes from the
  //    CONTROL-FLOW projection — every phase some occurrence carries, member steps or not
  //    (a marker-only phase is a position control passes through, so it must show). Edges
  //    touching `entry` / `abort` have no node to land on; edges into `sink` become
  //    `exits`; self-loops say nothing at quotient granularity. Over either bound and the
  //    whole vocabulary goes, `phase` stripped from every step with it: a step naming an
  //    unlisted phase is a dangling reference, and referential integrity beats retention.
  const declaredPhases = flow?.phases;
  const phaseIds = new Set((declaredPhases ?? []).map((phase) => phase.id));
  const rawPhaseEdges: RawEdge[] = [];
  const exitSet = new Set<string>();
  for (const edge of flow?.phaseEdges ?? []) {
    if (edge.from === FLOW_ENTRY || edge.from === FLOW_ABORT || edge.to === FLOW_ABORT) continue;
    if (!phaseIds.has(edge.from)) continue;
    if (edge.to === FLOW_SINK) {
      exitSet.add(edge.from);
      continue;
    }
    if (!phaseIds.has(edge.to)) continue;
    rawPhaseEdges.push({ back: edge.kind === "loop", from: edge.from, to: edge.to });
  }
  const phaseEdges: CreateWorkflowEdge[] = foldPhaseEdges(rawPhaseEdges).map((edge) => ({
    from: boundGraphText(edge.from, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    to: boundGraphText(edge.to, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    ...(edge.back ? { back: true as const } : {}),
  }));
  const phaseStreams = boundPhaseStreams(graph, declaredPhases, phaseIds);
  // The edge cap governs what goes out, so it is judged **after** the reduction.
  const phaseVocabularyDropped =
    declaredPhases !== undefined &&
    (declaredPhases.length > CREATE_WORKFLOW_GRAPH_MAX_PHASES ||
      phaseEdges.length > CREATE_WORKFLOW_GRAPH_MAX_PHASE_EDGES ||
      phaseStreams.length > CREATE_WORKFLOW_GRAPH_MAX_PHASE_EDGES);
  truncated = truncated || phaseVocabularyDropped;
  const emitPhases = declaredPhases !== undefined && !phaseVocabularyDropped;

  const boundPhases: CreateWorkflowPhase[] = (declaredPhases ?? []).map((phase) => {
    // The synthetic stage `unphased` has no name (UI-localized); an empty name is likewise treated as 'unnamed' rather than failing the whole output's
    // parse - the same posture as lane names.
    const name = phase.name ? boundGraphText(phase.name, CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS) : undefined;
    // `alongside`: the other stages still running when this stage is entered (strands not joined). The same referential-integrity
    // rule as edges - references to unlisted stages are dropped, self-references dropped (nothing runs parallel to itself), deduplicated keeping order, capped the same as the
    // stage table. It does **not** pass through foldEdges / reduceOrdering: this is a node fact, not an edge, control never
    // transferred from there, and reduction would treat it as a runs-after and cut real edges. Entering and leaving with the vocabulary is automatic
    // - the whole boundPhases table enters the payload only when emitPhases is true.
    const alongside: string[] = [];
    const alongsideSeen = new Set<string>();
    for (const id of phase.alongside ?? []) {
      if (id === phase.id || !phaseIds.has(id) || alongsideSeen.has(id)) continue;
      if (alongside.length >= CREATE_WORKFLOW_GRAPH_MAX_PHASES) break;
      alongsideSeen.add(id);
      alongside.push(boundGraphText(id, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS));
    }
    return {
      id: boundGraphText(phase.id, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
      ...(name === undefined ? {} : { name }),
      ...(phase.loc === undefined ? {} : { line: phase.loc.line, column: phase.loc.column }),
      ...(alongside.length === 0 ? {} : { alongside }),
      // A stage written in by a fill carries the hole id that filled it; when the control-flow graph's stage table does not mark it, fall back to the causal graph's same-id stage's mark.
      ...fillMark(
        phase,
        graph.phases?.find((candidate) => candidate.id === phase.id),
      ),
    };
  });
  const exits = (declaredPhases ?? [])
    .filter((phase) => exitSet.has(phase.id))
    .map((phase) => boundGraphText(phase.id, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS));

  const boundLanes: CreateWorkflowLane[] = keptLanes.map((lane) => {
    // An empty name (e.g. agent("")) would violate the contract's min(1); treated as 'unnamed' rather than failing the whole output's parse.
    const name = lane.name ? boundGraphText(lane.name, CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS) : undefined;
    const namePattern = boundNamePattern(lane.namePattern);
    return {
      id: boundGraphText(lane.id, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
      ...(name === undefined ? {} : { name }),
      ...(namePattern === undefined ? {} : { namePattern }),
      ...(lane.loc === undefined ? {} : { line: lane.loc.line, column: lane.loc.column }),
    };
  });

  const boundSteps: CreateWorkflowStep[] = steps.map((step) => {
    const lanes = (step.lanes ?? []).filter((lane) => laneIds.has(lane));
    // An ask's label comes from a script literal and may be empty; the contract demands min(1), so fall back to the step id.
    const label = step.label ? boundGraphText(step.label, CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS) : step.id;
    const labelPattern = boundNamePattern(step.labelPattern);
    return {
      id: boundGraphText(step.id, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
      kind: step.kind,
      label,
      ...(labelPattern === undefined ? {} : { labelPattern }),
      line: step.loc.line,
      column: step.loc.column,
      lane: boundGraphText(step.lane, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
      ...(lanes.length > 1 ? { lanes } : {}),
      // The association key of a may-set copy: the site it points at was replaced by the copy, so it does **not** join the referential-integrity
      // convergence above (that rule governs the nodes edges and sinks point at). The field is optional - omitting it escapes the schema, only
      // silently breaking the live overlay's association with the instance.
      ...(step.source === undefined
        ? {}
        : { source: boundGraphText(step.source, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS) }),
      // When the vocabulary degrades wholesale, `phase` must disappear with it, and a `phase` pointing at an unlisted stage disappears the same way: a card carrying
      // a stage id not in `phases` is a dangling reference, and the UI would query a nonexistent stage. The analyzer guarantees
      // 'every issue's stage is some node's stage', so this tightening changes zero behavior on normal input; the trim layer's
      // posture remains self-defense, not trusting the producer.
      ...(emitPhases && step.phase !== undefined && phaseIds.has(step.phase)
        ? { phase: boundGraphText(step.phase, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS) }
        : {}),
      ...(step.repeat === undefined ? {} : { repeat: step.repeat }),
      // A site written in by a fill carries the hole id that filled it (docs/dynamic-workflow/presentation.md 'Holes on the timeline').
      // It is only moved, never validated against the hole it points at: that hole was already filled, is not in `holes`, and is not any node.
      ...fillMark(step),
    };
  });

  // A card's stage follows the same rule as a step's `phase`: vocabulary degraded, or pointing at an unlisted stage -> folded into `unphased`
  // (contract: `participant.phase` is in `phases[].id`, or all are `unphased` when `phases` is absent). The card id does not
  // change - it is an opaque key both handoff edges and run state associate by; the UI's implicit module reads only the `phase` field.
  const boundParticipants: CreateWorkflowParticipant[] = participants.map((participant) =>
    emitPhases && phaseIds.has(participant.phase)
      ? participant
      : { ...participant, phase: UNPHASED },
  );

  // 5. Open holes (docs/dynamic-workflow/presentation.md「The display contract」): source order,
  //    capped like the phase table. A hole's `phase` follows the step rule — dropped when the
  //    vocabulary went or the phase is unlisted — so the payload never references a phase it
  //    does not carry.
  const openHoles: readonly FlowHole[] = flow?.holes ?? [];
  truncated = truncated || openHoles.length > CREATE_WORKFLOW_GRAPH_MAX_HOLES;
  const holes: CreateWorkflowHole[] = openHoles
    .slice(0, CREATE_WORKFLOW_GRAPH_MAX_HOLES)
    .map((hole) => ({
      siteId: boundGraphText(hole.siteId, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
      name: hole.name
        ? boundGraphText(hole.name, CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS)
        : hole.siteId,
      type: hole.type ? boundGraphText(hole.type, CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS) : "unknown",
      ...(emitPhases && hole.phase !== undefined && phaseIds.has(hole.phase)
        ? { phase: boundGraphText(hole.phase, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS) }
        : {}),
      ...(hole.tail === true ? { tail: true as const } : {}),
    }));

  return {
    steps: boundSteps,
    lanes: boundLanes,
    participants: boundParticipants,
    handoffs,
    ...(emitPhases ? { phases: boundPhases, phaseEdges, exits } : {}),
    ...(emitPhases && phaseStreams.length > 0 ? { phaseStreams } : {}),
    ...(sink.length > 0 ? { sink } : {}),
    ...(holes.length > 0 ? { holes } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * 6. Stage streams (docs/dynamic-workflow/presentation.md 'Streams'): two future stages strung together by a channel are,
 *    in the control-flow view, just two strands mutually `alongside`, with no arrow; the causal graph's stage quotient has a producer ->
 *    consumer `data` edge (send is a container write, for await reads it back). A stream = those `data` edges whose ends are mutually alongside:
 *    between two strands both alive, data can pass only through a shared container, and that is a channel. A `data` edge entering a
 *    stage it is **not** alongside (a writer after a join) is a control arrow's business, not a stream's.
 *    The causal quotient was already reduced by the analyzer; here only referential integrity (unlisted stages, self-loops), the alongside filter and dedup,
 *    no further reduction; and it is **not** merged into phaseEdges - arrows still only say runs after. The cap is judged by the caller together with the edges.
 */
function boundPhaseStreams(
  graph: CausalityGraph,
  declaredPhases: ControlFlowGraph["phases"] | undefined,
  phaseIds: ReadonlySet<string>,
): CreateWorkflowStream[] {
  const alongside = new Set<string>();
  for (const phase of declaredPhases ?? []) {
    for (const id of phase.alongside ?? []) {
      alongside.add(`${phase.id}>${id}`);
      alongside.add(`${id}>${phase.id}`);
    }
  }
  const streams: CreateWorkflowStream[] = [];
  const seen = new Set<string>();
  for (const edge of graph.phaseEdges ?? []) {
    if (edge.kind !== "data" || edge.from === edge.to) continue;
    if (!phaseIds.has(edge.from) || !phaseIds.has(edge.to)) continue;
    const key = `${edge.from}>${edge.to}`;
    if (!alongside.has(key) || seen.has(key)) continue;
    seen.add(key);
    streams.push({
      from: boundGraphText(edge.from, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
      to: boundGraphText(edge.to, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS),
    });
  }
  return streams;
}

/**
 * The fill marker (`fill: <hole id>`, marked by the analyzer on the causal graph's Step / Phase and the control-flow graph's FlowPhase): the first
 * candidate's marker is carried over; the second candidate (the causal graph's same-id stage) backs up when the first is unmarked. The id is analyzer-generated ASCII; the cap
 * always passes.
 */
function fillMark(...nodes: ({ fill?: string } | undefined)[]): { fill?: string } {
  for (const node of nodes) {
    const fill = node?.fill;
    if (fill !== undefined && fill.length > 0) {
      return { fill: boundGraphText(fill, CREATE_WORKFLOW_GRAPH_MAX_ID_CHARS) };
    }
  }
  return {};
}

// Bug prevention: actor names / ask labels come from script string literals (external input), and a direct slice may cut a
// UTF-16 surrogate pair; handled the same as result-display's MCP text cap - when the boundary lands after a high
// surrogate, the half character is dropped, keeping the payload safely serializable. Ids are analyzer-generated ASCII; slice always passes.
function boundGraphText(value: string, maxChars: number): string {
  const bounded = value.slice(0, maxChars);
  const lastCodeUnit = bounded.charCodeAt(bounded.length - 1);
  return lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff ? bounded.slice(0, -1) : bounded;
}

/**
 * The name pattern's cap: the two affixes likewise come from script literals and take the same surrogate-safe truncation.
 *
 * After truncation, no affix may remain (the analyzer theoretically guaranteed non-empty, but the contract's min(1) should not rest on an upstream
 * guarantee) - then the whole field is absent, rather than sending a `{}` that passes `.strict()` yet renders a lonely
 * ellipsis.
 */
function boundNamePattern(
  pattern: { head?: string; tail?: string } | undefined,
): CreateWorkflowNamePattern | undefined {
  if (pattern === undefined) return undefined;
  const head = pattern.head ? boundGraphText(pattern.head, CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS) : "";
  const tail = pattern.tail ? boundGraphText(pattern.tail, CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS) : "";
  if (head === "" && tail === "") return undefined;
  return {
    ...(head === "" ? {} : { head }),
    ...(tail === "" ? {} : { tail }),
  };
}
