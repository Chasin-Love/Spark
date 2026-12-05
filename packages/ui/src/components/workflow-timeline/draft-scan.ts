import type { TimelineStation, WorkflowTimelineModel } from "./timeline-model.js";

/**
 * Streaming draft: while the model is still writing the
 * script and the analyzer has not yet run, the card first draws the **phase line** - only stations and faint-ink rail segments, no pills, no arcs, no
 * status; sub-agents are only counted (the header's `N phases · M agents`), and the picture is left to the analyzer. This is a **regex-level scanner**,
 * not a parser - it only recognizes `phase("…")` and `agent("…")`, and misrecognizing is harmless: once display arrives the whole model is replaced by the
 * analyzer's (invariant 10).
 *
 * A second `phase("implement")` with the same name is a return to that station (the analyzer folds it into a back edge), not a new station - a draft
 * only adds, never subtracts, so the station count matches the analyzer's and no station disappears at handoff. The last unclosed `phase("ver` gives the last station
 * `typing`.
 */
export interface WorkflowDraftPhase {
  name: string;
  typing?: true;
}

export interface WorkflowDraft {
  phases: WorkflowDraftPhase[];
  /** Sub-agent names de-duplicated in order of appearance (counted only, not drawn). */
  agents: string[];
}

const TOKEN = /\b(phase|agent)\(\s*(?:(["'`])([^"'`\n]*)(\2)?)?/gu;

export function scanWorkflowDraft(script: string): WorkflowDraft {
  const phases: WorkflowDraftPhase[] = [];
  const agents: string[] = [];
  for (const match of script.matchAll(TOKEN)) {
    const [, kind, quote, body, closing] = match;
    if (quote === undefined) continue;
    // An interpolation in a template literal takes only the head: `研究员${i}` is recorded as "研究员" - a name's shape beats leaving it empty.
    const name = (body ?? "").split("${")[0]!.trim();
    const closed = closing !== undefined;
    if (kind === "phase") {
      // A station already in typing is this very marker: under streaming the same spot is scanned several times, so name it rather than open another station.
      const last = phases[phases.length - 1];
      if (last?.typing === true) {
        last.name = name;
        if (closed) delete last.typing;
        continue;
      }
      if (closed && phases.some((phase) => phase.name === name)) continue;
      phases.push({ name, ...(closed ? {} : { typing: true }) });
      continue;
    }
    if (!closed || name.length === 0) continue;
    if (!agents.includes(name)) agents.push(name);
  }
  return { agents, phases };
}

/** Draft → timeline model: only stations and faint-ink rail segments, no pills, no arcs, no status. */
export function draftTimeline(draft: WorkflowDraft): WorkflowTimelineModel {
  const stations: TimelineStation[] = draft.phases.map((phase, i) => ({
    id: `draft:${i}`,
    naming: { id: `draft:${i}`, name: phase.name },
    onLoop: false,
    pills: [],
    rounds: 0,
    status: undefined,
    track: 0,
    visited: false,
    ...(phase.typing === true ? { typing: true as const } : {}),
  }));
  return {
    arcs: [],
    bands: [],
    draft: { agents: draft.agents.length },
    live: false,
    rails: stations.slice(1).map((_, i) => ({ from: i, ink: "faint" as const, to: i + 1 })),
    runningIndex: undefined,
    stations,
  };
}
