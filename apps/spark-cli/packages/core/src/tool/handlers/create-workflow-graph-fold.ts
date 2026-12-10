// ============================================================
// Stage-edge folding and reduction - the display graph stage layer's only edge-cutting point
// ============================================================
// Split out of create-workflow-graph-bounds.ts: the folding itself is a self-contained piece of pure graph theory (ordered-pair folding +
// strongly connected components + the analyzer's reduction run on the condensation), while the rest of the trim layer speaks of referential integrity and caps. Split out,
// this logic reads and pins down on its own, and it leaves the bounds file max-lines headroom.

import {
  reduceOrdering,
  type ReducibleEdge,
  // For the same reason as bounds: the /projections subpath instead of the root barrel, which would drag the typescript compiler
  // into the browser bundle too (portfolio replay reuses this chain in the browser).
} from "@spark/dynamic-workflow/projections";

/** An edge before folding: its kind has already collapsed into 'is it a back edge'.*/
export interface RawEdge {
  from: string;
  to: string;
  back: boolean;
}

/**
 * Stage-edge folding (handoff edges arrive already reduced by the analyzer with the same algorithm, untouched here):
 *
 * 1. Each ordered pair folds into one (first-seen order); `back` holds if and only if **all** pre-fold edges were back edges - any
 * forward fact makes it forward: rather give the ranking one constraint too many than one too few. Self-loops are dropped.
 *
 * 2. The reduction runs on the **condensation**, not the original graph. Take the strongly connected components of the forward edges (back edges excluded): edges inside
 * one component are kept unconditionally; cross-component edges, deduplicated by (component pair, kind), feed the analyzer's greedy irreducible reduction (forward edges share one
 * kind and back edges act as carry (`carryOf: "seq"`), so it degrades to untyped reduction), then expand back to the original edges by surviving component pairs.
 * The output keeps input order.
 *
 * Feeding the raw graph straight to the reduction is wrong: a witness path can loop back around a cycle.
 * When two unrelated if/else groups reuse the same pair of stage names, both A->B and B->A are ordinary branch edges in the quotient,
 * and the reduction would judge choice->A implied by choice->B->A and delete it - the picture then says 'the conditional always goes to B, A is a
 * detour off B', a falsehood. A path passing through a node co-cyclic with its endpoint asserts nothing about 'can control get there', so
 * witnesses hold only on the condensation, a DAG.
 */
export function foldPhaseEdges(raw: readonly RawEdge[]): RawEdge[] {
  const folded = foldPairs(raw);
  const componentOf = componentsOf(folded);
  const component = (id: string): string => componentOf.get(id) ?? id;
  const keyOf = (from: string, to: string, back: boolean): string => `${from} ${to} ${back}`;

  // Cross-component edges deduplicate by (component pair, kind), first-seen order; intra-component edges never enter the reduction - on the condensation they are self-loops
  // saying nothing about reachability on the DAG.
  const order: string[] = [];
  const byKey = new Map<string, ReducibleEdge>();
  for (const edge of folded) {
    const from = component(edge.from);
    const to = component(edge.to);
    if (from === to) continue;
    const key = keyOf(from, to, edge.back);
    if (byKey.has(key)) continue;
    order.push(key);
    byKey.set(
      key,
      edge.back ? { carryOf: "seq", from, kind: "carry", to } : { from, kind: "seq", to },
    );
  }
  const condensed = order.map((key) => byKey.get(key) as ReducibleEdge);
  const kept = new Set(
    reduceOrdering(condensed).map((edge) => keyOf(edge.from, edge.to, edge.kind === "carry")),
  );
  return folded.filter((edge) => {
    const from = component(edge.from);
    const to = component(edge.to);
    return from === to || kept.has(keyOf(from, to, edge.back));
  });
}

/** Each ordered pair folds into one, first-seen order; `back` is the conjunction of the folded members; self-loops dropped.*/
function foldPairs(raw: readonly RawEdge[]): RawEdge[] {
  const order: string[] = [];
  const byKey = new Map<string, RawEdge>();
  for (const edge of raw) {
    if (edge.from === edge.to) continue;
    const key = `${edge.from} ${edge.to}`;
    const seen = byKey.get(key);
    if (seen === undefined) {
      order.push(key);
      byKey.set(key, { ...edge });
    } else {
      seen.back = seen.back && edge.back;
    }
  }
  return order.map((key) => byKey.get(key) as RawEdge);
}

/**
 * Each node -> the representative of its strongly connected component (the component's first-appearing node). Forward edges only: a back edge speaks of
 * 'the next iteration', and counting it into components would collapse a whole loop body into one point, so the body's truly redundant edges could never be cut.
 *
 * Mutual reachability instead of Tarjan: the stage graph caps at 32 nodes (`CREATE_WORKFLOW_GRAPH_MAX_PHASES`),
 * the cost is irrelevant, and 'a reaches b and b reaches a' is the component definition itself, needing no further proof to read.
 */
function componentsOf(folded: readonly RawEdge[]): Map<string, string> {
  const nodes: string[] = [];
  const seen = new Set<string>();
  const next = new Map<string, string[]>();
  for (const edge of folded) {
    for (const id of [edge.from, edge.to]) {
      if (seen.has(id)) continue;
      seen.add(id);
      nodes.push(id);
    }
    if (edge.back) continue;
    const list = next.get(edge.from);
    if (list === undefined) next.set(edge.from, [edge.to]);
    else list.push(edge.to);
  }

  const reach = new Map<string, Set<string>>();
  for (const start of nodes) {
    const reached = new Set<string>();
    const stack = [...(next.get(start) ?? [])];
    while (stack.length > 0) {
      const node = stack.pop() as string;
      if (reached.has(node)) continue;
      reached.add(node);
      stack.push(...(next.get(node) ?? []));
    }
    reach.set(start, reached);
  }

  const componentOf = new Map<string, string>();
  for (const node of nodes) {
    if (componentOf.has(node)) continue;
    componentOf.set(node, node);
    for (const other of reach.get(node) ?? []) {
      if (componentOf.has(other)) continue;
      if (reach.get(other)?.has(node) === true) componentOf.set(other, node);
    }
  }
  return componentOf;
}
