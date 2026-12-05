import type { RegionKind } from "./constants.js";
import type { OrderKind } from "./causality-reduce.js";
import type { SiteLoc, NamePattern } from "./types.js";

// causality-graph.ts hit the oxlint max-lines limit (400 lines); the public types of the causality graph
// (Step / Region / OrderEdge / Lane / Phase / CausalityGraph and the three lane constants) and the internal
// Fact are split into this file; the public surface is still exported from causality-graph.ts (re-exported verbatim there). This file does not import
// `typescript`, so the browser-side `./projections` barrel can safely reach it.

/** `hole`: an OPEN `hole<T>()` — the script waits there for the main agent's fill. */
export type StepKind = "ask" | "world-read" | "hole";
export type Certainty = "always" | "maybe";

/** The single lane every `files.*` read runs in. */
export const WORKSPACE_LANE = "workspace";
/** The main agent's lane: where every open hole waits (docs/analysis.md「Sites」). */
export const MAIN_LANE = "main";
/** Lane of an ask whose receiver the analysis could not resolve to any actor site. */
export const UNKNOWN_LANE = "unknown";
/** The terminal marker: the artifact the script returns. */
export const SINK_ID = "sink";

export interface Step {
  /** A site id (`ask#3`, `world-read#1`); it is also the runtime instance's key. */
  id: string;
  kind: StepKind;
  label: string;
  /** When `label` only gets the fallback string, the template shape of the inline `agent()` receiver. */
  labelPattern?: NamePattern;
  loc: SiteLoc;
  /** Actor site id, or `workspace` / `unknown`. For an unexpanded may-set, `lanes[0]`. */
  lane: string;
  /** Present only when the ask receiver is dynamically selected: the candidate lanes. */
  lanes?: string[];
  /**
   * The step this one was expanded from, emitted only on a may-set copy (see
   * `expandMaySetLanes` in causality-graph-lanes.ts). It is the site id a runtime instance
   * actually reports, which is what makes it the live overlay's join key (`source ?? id`
   * against `node.siteId`, narrowed by `node.actorSiteId === lane`).
   *
   * This composes with future per-callsite specialization rather than competing with it. Once
   * specialization lands, the expanded-from id IS the specialized site id —
   * `ask#3/2~actor#1` carries source `ask#3/2` — so the join stays stable under both
   * features. On a copy the field means "the site the runtime reports", NOT "the site
   * before specialization".
   */
  source?: string;
  /** Innermost enclosing region id. */
  region: string;
  certainty: Certainty;
  /**
   * The author-declared phase this step belongs to (`phase#2`, or the reserved
   * `unphased`). Present only when the script declares at least one `phase()` marker, in
   * which case EVERY step carries one — a step claimed by k>1 phases is expanded into k
   * copies to keep the partition total (see phase-graph.ts).
   */
  phase?: string;
  /**
   * How this step's instances relate when an enclosing region repeats:
   *   `stack`  — they coexist, which is the one multiplicity cue (stacked cards);
   *   `serial` — they follow one another, already visible as the cycle-closing arrow.
   * Absent when the step runs at most once. Finding: the cue splits on
   * CONCURRENCY, not cardinality — a step is `serial` exactly when a barrier inside
   * the repeating region settles it, or when a fixed actor's mailbox serializes it.
   */
  repeat?: "stack" | "serial";
  /**
   * The filled hole whose body wrote this step: the `hole#<hash>/` prefix of its site id, or,
   * for an open hole (whose id is a bare name key), the site table's `fill`. Absent outside
   * every fill.
   */
  fill?: string;
}

export interface Region {
  id: string;
  kind: RegionKind;
  parent?: string;
  loc?: SiteLoc;
  /** Derivable literal round count of a `for`; model-only, never displayed. */
  bound?: number;
  label?: string;
}

export interface OrderEdge {
  from: string;
  to: string;
  kind: OrderKind;
  certainty: Certainty;
  /** `data` edges only: the taint witness path's exactness bit. Model-only. */
  exact?: boolean;
}

export interface Lane {
  id: string;
  /** The author's verbatim word, when `agent()` was given a literal. Never a reconstruction. */
  name?: string;
  /**
   * When `name` is absent and the first argument of `agent()` is a holed template string, the static shape of that name. The ellipsis is added at render time.
   */
  namePattern?: NamePattern;
  loc?: SiteLoc;
  /**
   * Enclosing iteration regions of the `agent()` call, outermost first. A non-empty
   * list makes the lane a family — one fresh actor per element — and nested iterations
   * MULTIPLY, so multiplicity is the product and a single id cannot express it.
   */
  families?: string[];
}

/**
 * An author-declared phase: a name for a group of steps, and the position of the marker
 * that opened it. The synthetic fallback `unphased` carries neither — the UI shows a
 * localized word for it, exactly as it does for the `workspace` / `unknown` lanes.
 */
export interface Phase {
  id: string;
  name?: string;
  loc?: SiteLoc;
  /** The filled hole whose body wrote this phase (a filled hole's own phase names itself). */
  fill?: string;
}

export interface CausalityGraph {
  steps: Step[];
  regions: Region[];
  lanes: Lane[];
  edges: OrderEdge[];
  /** Step ids whose artifacts reach the script's return; absent when it returns nothing. */
  sink?: { fedBy: string[] };
  /**
   * The phase vocabulary, present TOGETHER WITH `phaseEdges` and `Step.phase` or not at
   * all: a script with no `phase()` markers gets none of the three and its graph is
   * byte-identical to what it was before the feature. `unphased` first when it has
   * members, then the author's phases in first-reach order.
   */
  phases?: Phase[];
  /** The quotient of `edges` by the phase partition. Never carries `exact`. */
  phaseEdges?: OrderEdge[];
}

/** The ordered facts inside the projection (dedupe, back-edge typing, the reduction input); not on the public surface of the package. */
export interface Fact {
  from: string;
  to: string;
  kind: OrderKind;
  certainty: Certainty;
  exact?: boolean;
  /** The underlying kind of a carry edge (the forward kind before reshaping); carry minimization judges witness strength by it. */
  carryOf?: Exclude<OrderKind, "carry">;
  /**
   * The set of phases of the issue events witnessing this fact (**only seq facts produced by await barriers** carry it).
   * Phase copies narrow edge heads by it: a barrier fact is witnessed on one concrete issue, and the current "one site, one step"
   * design merges the multiple issues of one site at different call sites into a single step, so dropping this provenance would
   * treat "the gate bench was emitted after cargo test had settled" as also holding for the preflight bench -
   * a wrong-direction time assertion (ambiguity about order is permitted, wrong order is not).
   *
   * Absent = no source information = the head fully expands (data/control/fifo and region-repetition facts fully expand by contract).
   *
   * The tail end has no symmetric source information (settle events carry no phase), but **the tail side is no longer a gap**: the time-
   * feasibility judgment of phase copies (`admits` of phase-graph.ts) intercepts **both ends** equally by position, so phantom edges like "a copy ordered
   * before the step producing its own argument" are eliminated by that rule, not by source information here.
   */
  toPhases?: Set<string>;
  /**
   * This `seq` fact can only hold in **the next round**: `from` was emitted inside a branch arm ending with `continue`,
   * `to` sits later in the same loop body. The linear timing walk, by may semantics, keeps walking the loop body,
   * recording "fixer@k precedes juries@k+1" as a same-round forward order; the control-flow projection gives
   * `loop via=continue` for the same place. A fact carrying this mark is treated as carry at back-edge typing (counts only when every fact in the pair carries it,
   * see `dedupeFacts`, causality-graph-lanes.ts). An arm ending with `break` is stronger: a step inside it simply
   * cannot precede a later step of the same loop, and such a fact is not emitted at all.
   */
  viaJump?: true;
}
