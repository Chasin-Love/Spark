import { UNPHASED_ID } from "./constants.js";
import type { OrderEvent, PhaseInfo } from "./causality-order.js";
import { KIND_RANK, reduceOrdering, type OrderKind } from "./causality-reduce.js";
import type { CausalityGraph, Certainty, OrderEdge, Phase, Step } from "./causality-graph.js";

/**
 * The phase view: the grouping the author imposes with `phase("name")` markers, and its **quotient graph** over the causality graph.
 *
 * The causality graph body is untouched - only two things happen here, both mechanical rewrites of the finished graph:
 *
 *  - **Cross-phase copies**: a step claimed by k>1 phases becomes k copies (`~`-suffixed ids + a `source` join
 *    key, the same mechanism and separator as may-set lane copies), making the full partition
 *    "every step has exactly one phase" hold;
 *  - **Quotient graph**: the reduced step edges are projected onto phase pairs by the claiming relation, deduped, then the same
 *    {@link reduceOrdering}。
 *
 * A zero-marker script is the identity function here: all three fields absent, existing snapshots byte-for-byte untouched. This is not an optimization but a
 * contract - the UI view-switch condition is exactly "whether the phase vocabulary is present".
 *
 * A separate module rather than stuffed into causality-graph.ts: that file already sits on max-lines, and phases are a
 * view layer above it, just as the causality graph is a view layer above the site graph.
 */

/** The copy id separator: the same one as may-set lane copies (the two expansions stacking reads like `ask#2~actor#1~phase#2`). */
const COPY_SEPARATOR = "~";

/** The claiming relation: who belongs to which phase, and how certain that claim is. Keyed throughout by **site id**. */
interface PhaseClaims {
  /** Site -> the phases claiming it, deduped in issue order. */
  bySite: Map<string, string[]>;
  /** `${site}|${phase}` -> the claim certainty inside that phase. */
  certainty: Map<string, Certainty>;
  /** Phase -> the clock position of the first member issue; the sort key of quotient-graph facts. */
  position: Map<string, number>;
  /** `${site}|${phase}` -> the first / last issue position of that site in that phase (time-feasibility judgment). */
  firstIssue: Map<string, number>;
  lastIssue: Map<string, number>;
}

/** The quotient-graph input: the reduced step edges (sink edges already removed), certainty inherited via endpoints. */
export interface PhaseSourceFact {
  from: string;
  to: string;
  kind: OrderKind;
  certainty: Certainty;
  /** The underlying kind of a carry edge before reshaping; carry minimization judges witness strength by it. */
  carryOf?: Exclude<OrderKind, "carry">;
  /**
   * The set of phases of the issue events witnessing this fact (only seq facts produced by await barriers carry it; see
   * `Fact.toPhases` of causality-graph.ts). Head-side narrowing follows {@link headPhasesOf}.
   */
  toPhases?: ReadonlySet<string>;
}

/**
 * Which phases the head end of an edge should land on: **intersect when source information exists, fully expand otherwise**.
 *
 * Copy rewriting and quotient-graph projection must use the same rule, otherwise `phaseEdges` and the step edges in drill-down would tell two different
 * stories - that is the entire reason both consumers are bound to one function.
 *
 * The intersection in practice equals `toPhases` itself (the witness phases of a barrier fact are necessarily the claiming phases of the head site); writing the intersection
 * keeps upstream changes like "a phase dropped / narrowed" from hanging an edge onto a nonexistent phase.
 */
function headPhasesOf(claiming: readonly string[], toPhases: ReadonlySet<string> | undefined): string[] {
  if (toPhases === undefined) return [...claiming];
  const narrowed = claiming.filter((phase) => toPhases.has(phase));
  return narrowed.length > 0 ? narrowed : [...claiming];
}

/**
 * Reads the claiming relation out of issue events. An issue is the identity moment of a step, so this pass is all the attribution logic there is.
 *
 * The certainty of each (site, phase) is derived separately: within that phase there **exists** one region-chain-certain issue, and the
 * step is not the target of a control edge. Verbatim correspondence to `certaintyOf` of causality-graph.ts, only swapping "all
 * issues" for "the issues of that phase" - when a shared helper keeps one copy each in preflight (top level) and gate (inside loops + branches),
 * the two copies may therefore differ in certainty, which is exactly why each copy derives its own.
 */
export function collectPhaseClaims(
  events: readonly OrderEvent[],
  steps: ReadonlySet<string>,
  certainChain: (chain: readonly string[]) => boolean,
  controlled: ReadonlySet<string>,
): PhaseClaims {
  const bySite = new Map<string, string[]>();
  const position = new Map<string, number>();
  const firstIssue = new Map<string, number>();
  const lastIssue = new Map<string, number>();
  const certainSeen = new Set<string>();
  // The same clock as causality-graph.ts: every issue event advances one tick, whether or not it lands on a step in the graph.
  let clock = 0;
  for (const event of events) {
    if (event.at !== "issue") continue;
    const at = clock;
    clock += 1;
    if (!steps.has(event.step)) continue;
    const claiming = bySite.get(event.step);
    if (claiming === undefined) bySite.set(event.step, [event.phase]);
    else if (!claiming.includes(event.phase)) claiming.push(event.phase);
    if (!position.has(event.phase)) position.set(event.phase, at);
    const key = `${event.step}|${event.phase}`;
    if (!firstIssue.has(key)) firstIssue.set(key, at);
    lastIssue.set(key, at);
    if (certainChain(event.regions)) certainSeen.add(key);
  }

  const certainty = new Map<string, Certainty>();
  for (const [site, claiming] of bySite) {
    for (const phase of claiming) {
      const key = `${site}|${phase}`;
      certainty.set(key, certainSeen.has(key) && !controlled.has(site) ? "always" : "maybe");
    }
  }
  return { bySite, certainty, firstIssue, lastIssue, position };
}

/**
 * Adds the phase vocabulary onto the finished causality graph: copies, `Step.phase`, the phase table, phase edges.
 *
 * Runs **after** `expandMaySetLanes` (claiming per lane copy), and is likewise "a mechanical
 * rewrite of the finished graph": the existing contents of the step set, lanes, regions, and step edges are not recomputed.
 */
export function projectPhaseGraph(
  graph: CausalityGraph,
  phases: readonly PhaseInfo[],
  claims: PhaseClaims,
  facts: readonly PhaseSourceFact[],
  sharesIteration: (a: string, b: string) => boolean,
): CausalityGraph {
  if (phases.length === 0) return graph; // Zero markers -> zero vocabulary, the graph byte-for-byte untouched

  const claimsOf = (siteId: string): string[] => claims.bySite.get(siteId) ?? [UNPHASED_ID];
  const certaintyOfClaim = (siteId: string, phase: string): Certainty =>
    claims.certainty.get(`${siteId}|${phase}`) ?? "maybe";

  /**
   * Time feasibility: whether an a->b edge can land on the copy pair (a@P, b@Q).
   *
   * Each phase copy **occupies one time position**, its fundamental difference from may-set lane copies - lane copies of the same rank
   * sit side by side, a full expansion asserting no order; a phase-copy full expansion would assert false order ("the bench settle of gate comes before
   * the bench issue of preflight"). And here the walk does have the information: the issue position of each (site, phase).
   * Ambiguity about order is the permitted direction; wrong order is not.
   *
   * Two channels, an or-relation:
   *  - **Position**: b has at least one issue in Q landing after the first issue of a in P;
   *  - **Repetition**: the two sites share one closed iteration region. This one is **not optional** - the producer of round k feeds
   *    the copy of round k+1, positionally "earlier" yet actually realizable (the reduce-accumulator lesson). Removing it
   *    would make loop-carried data across phases vanish wholesale, and that is fabricating concurrency out of nothing, the only forbidden direction.
   *
   * Shares the same `sharesIteration` with `realizableCarry` of causality-graph.ts: the same question over the same relation,
   * which two places must not answer differently.
   */
  const admits = (from: string, fromPhase: string, to: string, toPhase: string): boolean => {
    const firstFrom = claims.firstIssue.get(`${from}|${fromPhase}`);
    const lastTo = claims.lastIssue.get(`${to}|${toPhase}`);
    if (firstFrom === undefined || lastTo === undefined) return true; // No position to judge by: not blocked
    return lastTo > firstFrom || sharesIteration(from, to);
  };
  /**
   * The kinds subject to time feasibility. `carry` is excluded: its realizability was already judged in `realizableCarry`,
   * and what a carry asserts is "the next round", so position comparison is meaningless for it. `fifo` is excluded: the lane rule already decides
   * it, and two copies of the same site share a lane and are indeed FIFO-ordered relative to each other.
   */
  const ADMITTED_KINDS = new Set<OrderKind>(["data", "control", "seq"]);

  // --- 1. Cross-phase copies ---------------------------------------------------------------
  // A copy is **both-run, not a candidate** - do not casually switch it to maybe by analogy with may-set copies. The site is truly
  // emitted by each of the two callers (the shared helper runs once each in preflight and gate), and both copies execute; the
  // certainty of each copy only reflects how certain the claim of **its own phase** is, never "one of the two".
  //
  // `region` and `repeat` are **site-level facts** (taken from the site first issue), deliberately not recomputed per phase: a copy is
  // a mechanical rewrite of the finished graph, and recomputing region attribution wants a per-phase region tree, which is another decision. So
  // the gate bench copy carries the `region` and `stack` of the preflight first issue - do not "fix" it
  // without a decision.
  const copiesOf = new Map<string, (Step & { phase: string })[]>();
  for (const step of graph.steps) {
    const siteId = step.source ?? step.id;
    const claiming = claimsOf(siteId);
    if (claiming.length < 2) continue;
    copiesOf.set(
      step.id,
      claiming.map((phase) => ({
        ...step,
        certainty: weakest([step.certainty, certaintyOfClaim(siteId, phase)]),
        id: `${step.id}${COPY_SEPARATOR}${phase}`,
        phase,
        // `source` is the site id actually reported at runtime, **set only once**: lane copies already carry it, reused here.
        source: siteId,
      })),
    );
  }

  const steps: Step[] = graph.steps.flatMap((step) => {
    const copies = copiesOf.get(step.id);
    if (copies !== undefined) return copies;
    // k = 1: the claim is unique, so the certainty of that phase equals the step own certainty verbatim (all issues are in
    // this phase), no override needed.
    return [{ ...step, phase: claimsOf(step.source ?? step.id)[0] as string }];
  });

  // --- 2. Edge rewriting: mirroring the expandMaySetLanes mechanism --------------------------------------
  const stepById = new Map(graph.steps.map((step) => [step.id, step]));
  const siteOf = (id: string): string => {
    const step = stepById.get(id);
    return step === undefined ? id : (step.source ?? step.id);
  };
  // Fact source information is indexed by **site pairs** (facts predate both kinds of copies, and each ordered pair has only one), so
  // the edges of lane copies are first folded back to site pairs before lookup.
  const provenance = new Map<string, ReadonlySet<string>>();
  for (const fact of facts) {
    if (fact.toPhases !== undefined) provenance.set(`${fact.from}|${fact.to}`, fact.toPhases);
  }

  const endpointsOf = (
    id: string,
    toPhases?: ReadonlySet<string>,
  ): { certainty: Certainty; id: string; lane?: string; phase: string }[] => {
    const copies = copiesOf.get(id);
    if (copies !== undefined) {
      const heads = new Set(headPhasesOf(claimsOf(siteOf(id)), toPhases));
      return copies
        .filter((copy) => heads.has(copy.phase))
        .map((copy) => ({
          certainty: copy.certainty,
          id: copy.id,
          lane: copy.lane,
          phase: copy.phase,
        }));
    }
    const step = stepById.get(id);
    return [
      {
        certainty: step?.certainty ?? "maybe",
        id,
        lane: step?.lane,
        phase: claimsOf(siteOf(id))[0] as string,
      },
    ];
  };

  const edges: OrderEdge[] = [];
  for (const edge of graph.edges) {
    // Both ends non-copies -> kept as-is. This early return is also the constructive guarantee of "zero markers, byte-for-byte unchanged": single-endpoint pairs
    // never pass through any rule below.
    if (!copiesOf.has(edge.from) && !copiesOf.has(edge.to)) {
      edges.push(edge);
      continue;
    }
    const fromSite = siteOf(edge.from);
    const toSite = siteOf(edge.to);
    // The tail end is not narrowed by provenance (settle events carry no phase), but **the tail end is equally subject to time feasibility** -
    // this is where that tail-side phantom edge (a copy ordered before the ask producing its own argument) ends up.
    const pairs: { certainty: Certainty; from: string; to: string }[] = [];
    const admitted: typeof pairs = [];
    for (const tail of endpointsOf(edge.from)) {
      for (const head of endpointsOf(edge.to, provenance.get(`${fromSite}|${toSite}`))) {
        // fifo matches by lane, the same rule as lane expansion. Phase copies of the same site share a lane, so the
        // fifo edges among them survive - which is right: the two emissions of one site are indeed FIFO-ordered relative to each other.
        if (edge.kind === "fifo" && tail.lane !== head.lane) continue;
        // A copy to itself: holds only when the original edge was already a self-edge (copy ids of different sites cannot be equal),
        // so this is writing down an invariant, not a branch any corpus has reached.
        if (tail.id === head.id && edge.from !== edge.to) continue;
        const pair = {
          certainty: weakest([edge.certainty, tail.certainty, head.certainty]),
          from: tail.id,
          to: head.id,
        };
        pairs.push(pair);
        if (!ADMITTED_KINDS.has(edge.kind) || admits(fromSite, tail.phase, toSite, head.phase)) {
          admitted.push(pair);
        }
      }
    }
    // All blocked -> falling back to full expansion, the same posture as {@link headPhasesOf}: a real order realizable
    // nowhere means the position judgment misled us, and silently deleting a real order is fabricating concurrency out of nothing.
    for (const pair of admitted.length > 0 ? admitted : pairs) {
      edges.push({ ...edge, ...pair });
    }
  }

  // --- 3. The phase table: phases with members, unphased first -------------------------------------
  const members = new Set<string>(steps.map((step) => step.phase as string));
  const phaseList: Phase[] = [];
  if (members.has(UNPHASED_ID)) phaseList.push({ id: UNPHASED_ID });
  for (const phase of phases) {
    // Phases with zero members are dropped (may-set narrowing may take away every step of a phase) - an empty node has no home to point to.
    if (!members.has(phase.id)) continue;
    phaseList.push({
      id: phase.id,
      loc: phase.loc,
      name: phase.name,
      ...(phase.fill === undefined ? {} : { fill: phase.fill }),
    });
  }
  const live = new Set(phaseList.map((phase) => phase.id));

  // --- 4. The quotient graph: computed over the claiming relation, not relying on copy materialization ------------------------------------
  const quotient: PhaseSourceFact[] = [];
  for (const fact of facts) {
    // Rule-for-rule identical with copy rewriting: head narrowing ({@link headPhasesOf}) + time feasibility ({@link admits}),
    // likewise in effect only when at least one end is copied. The two consumers must not tell different stories - `phaseEdges` and the
    // step edges in drill-down must tell the same thing.
    const tails = claimsOf(fact.from);
    const heads = headPhasesOf(claimsOf(fact.to), fact.toPhases);
    const copied = tails.length > 1 || claimsOf(fact.to).length > 1;
    const gated = copied && ADMITTED_KINDS.has(fact.kind);
    const pairs: { from: string; to: string }[] = [];
    const admitted: typeof pairs = [];
    for (const from of tails) {
      for (const to of heads) {
        pairs.push({ from, to });
        if (!gated || admits(fact.from, from, fact.to, to)) admitted.push({ from, to });
      }
    }
    for (const { from, to } of admitted.length > 0 ? admitted : pairs) {
      if (!live.has(from) || !live.has(to)) continue;
      // Intra-phase order does not enter the graph; an intra-phase carry is the drawing of "a loop living wholly inside one phase", kept as a self-loop.
      if (from === to && fact.kind !== "carry") continue;
      quotient.push({
        certainty: fact.certainty,
        from,
        kind: fact.kind,
        to,
        ...(fact.carryOf === undefined ? {} : { carryOf: fact.carryOf }),
      });
    }
  }

  const position = (id: string): number => claims.position.get(id) ?? 0;
  const deduped = dedupePhaseFacts(quotient).sort(
    (a, b) =>
      position(a.from) - position(b.from) ||
      position(a.to) - position(b.to) ||
      a.kind.localeCompare(b.kind),
  );
  // Phase edges carry no `exact`: that is the taint-witness bit of a data edge, undefined on the quotient.
  const phaseEdges: OrderEdge[] = reduceOrdering(deduped).map((fact) => ({
    certainty: fact.certainty,
    from: fact.from,
    kind: fact.kind,
    to: fact.to,
  }));

  const sink = graph.sink;
  return {
    edges,
    lanes: graph.lanes,
    phaseEdges,
    phases: phaseList,
    regions: graph.regions,
    steps,
    // Phase-level sink edges do not enter the graph (the UI derives them from the phase of the fedBy step), but fedBy itself follows the copies.
    ...(sink === undefined
      ? {}
      : { sink: { fedBy: sink.fedBy.flatMap((id) => endpointsOf(id).map((end) => end.id)) } }),
  };
}

/**
 * One fact is kept per ordered phase pair: kind takes the strongest ({@link KIND_RANK}), certainty maybe-wins -
 * a **verbatim mirror of step-level `dedupeFacts`**, consistency first ("any always witness means always" reads
 * semantically more accurate on the quotient).
 */
function dedupePhaseFacts(facts: readonly PhaseSourceFact[]): PhaseSourceFact[] {
  const byPair = new Map<string, PhaseSourceFact>();
  for (const fact of facts) {
    const key = `${fact.from}|${fact.to}`;
    const existing = byPair.get(key);
    if (existing === undefined) {
      byPair.set(key, { ...fact });
      continue;
    }
    if (KIND_RANK[fact.kind] > KIND_RANK[existing.kind]) existing.kind = fact.kind;
    if (existing.carryOf === undefined && fact.carryOf !== undefined) existing.carryOf = fact.carryOf;
    if (fact.certainty === "maybe") existing.certainty = "maybe";
  }
  return [...byPair.values()];
}

function weakest(values: readonly Certainty[]): Certainty {
  return values.includes("maybe") ? "maybe" : "always";
}
