import type { AnalysisCore } from "./core.js";
import { UNPHASED_ID } from "./constants.js";
import type { ControlFlowGraph } from "./flow-graph.js";

/**
 * Site -> birth-phase **name**, a compile-time table (docs/analysis.md "Phases"; engine side see execution-engine.md).
 * 「Identity: sites, ordinals, phases」）。
 *
 * The birth-phase stamp the engine puts on an instance used to look only at "the marker the script most recently passed" - not wrong under single-line narrative, but after two futures,
 * each starting with its own marker, run concurrently, a producer second ask emitted after its first await would be stamped with
 * the last marker run, namely the consumer stretch. So the stamp changed to **lexical first**: the analyzer timing walk long ago recorded,
 * by inline semantics (helpers inlined at call sites, callbacks placed at registration, future bodies at the call), the phase of the moment for every issue;
 * when every issue of a site (every spawn for an actor site) lands in **the same named phase**, that is its
 * birth phase, consistent with the graph the confirmation window draws for the user. A site landing in two phases (a helper called from two places) or only in unphased
 * does not enter the table; the engine falls back to the dynamic current phase for it.
 *
 * Sourced from the trace, not the projection graph: projection phase-copies steps that cross phases, while what is needed here is exactly "whether unique".
 * Names (not phase ids) enter the table, because both the engine stamp and the `phase-entered` event use the author original words.
 */
/**
 * The declared phase table of a run (the `phaseNames` / `holes` of execution-engine.md "run-launched"): the control-flow projection
 * phase table **named** phases, names taken in order - a hole stands at its position by name - plus the aligned index table `holes`,
 * marking which of them are **open holes**, the sidebar mini-rail drawing those stations dashed accordingly. Without a phase vocabulary both tables are
 * empty arrays (the submitting side omits the fields entirely accordingly).
 *
 * The same source as `createWorkflowPhaseNames` (contracts) (the control-flow projection phase table, marker-only phases included),
 * so the table recomputed after a completion aligns with the launch-time table by the same rule.
 */
export function collectPhaseNames(flow: Pick<ControlFlowGraph, "phases" | "holes"> | undefined): {
  phaseNames: string[];
  holes: number[];
} {
  const phaseNames: string[] = [];
  const holes: number[] = [];
  const open = new Set((flow?.holes ?? []).map((hole) => hole.siteId));
  for (const phase of flow?.phases ?? []) {
    if (phase.name === undefined) continue;
    if (open.has(phase.id)) holes.push(phaseNames.length);
    phaseNames.push(phase.name);
  }
  return { holes, phaseNames };
}

export function collectSitePhases(core: AnalysisCore): ReadonlyMap<string, string> {
  const nameOf = new Map<string, string>();
  for (const phase of core.trace.phases) nameOf.set(phase.id, phase.name);

  const claims = new Map<string, Set<string>>();
  const claim = (site: string, phase: string): void => {
    const set = claims.get(site);
    if (set === undefined) claims.set(site, new Set([phase]));
    else set.add(phase);
  };
  for (const event of core.trace.events) {
    if (event.at === "issue") claim(event.step, event.phase);
    else if (event.at === "actor") claim(event.actor, event.phase);
  }

  const table = new Map<string, string>();
  for (const [site, phases] of claims) {
    if (phases.size !== 1) continue;
    const [phase] = phases;
    if (phase === undefined || phase === UNPHASED_ID) continue;
    const name = nameOf.get(phase);
    if (name !== undefined) table.set(site, name);
  }
  return table;
}
