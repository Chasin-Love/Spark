import { workflowRunStepCounts, type WorkflowRunState } from "@spark/shared/forge-protocol-v4";
import type { WorkflowCausalityGraphData } from "@/components/workflow-graph/types.js";
import { workflowSubagentModelCardLabel } from "./subagent-model-label.js";
import type { WorkflowTimelineModel } from "./timeline-model.js";

/**
 * Copy material for the card header details and the footer summary row. The sidebar status head's summary row also reads here - the same run must say the same sentence on both surfaces.
 *
 * Pure functions + an injected formatMessage: this repo's lightweight intl has no ICU plurals, so singular and plural each get a key.
 */
type FormatMessage = (
  descriptor: { id: string },
  values?: Record<string, string | number>,
) => string;

export interface TimelineCounts {
  phases: number;
  /** The number of distinct sub-agent lanes (synthetic lanes do not count). */
  agents: number;
  steps: number;
}

export function timelineCounts(
  model: WorkflowTimelineModel,
  graph: WorkflowCausalityGraphData | undefined,
): TimelineCounts {
  const lanes = new Set<string>();
  for (const station of model.stations) {
    for (const pill of station.pills) if (pill.laneClass === "agent") lanes.add(pill.lane.id);
  }
  // A draft draws no pills, and the sub-agent count is given directly by the scanner.
  const agents = model.draft?.agents ?? lanes.size;
  return { agents, phases: model.stations.length, steps: graph?.steps.length ?? 0 };
}

/** The most rounds a station on a loop has reached; 0 when there is no loop or none reached yet. */
export function timelineRounds(model: WorkflowTimelineModel): number {
  let rounds = 0;
  for (const station of model.stations) {
    if (station.onLoop && station.rounds > rounds) rounds = station.rounds;
  }
  return rounds;
}

function count(format: FormatMessage, one: string, many: string, value: number): string {
  return format({ id: value === 1 ? one : many }, { count: value.toLocaleString() });
}

/**
 * The right side of the confirmation window header says only the phase count - the sub-agent count and step count
 * are visible at a glance on the timeline below, and the header repeating them would be noise.
 */
export function workflowPhasesDetail(
  format: FormatMessage,
  model: WorkflowTimelineModel,
  graph: WorkflowCausalityGraphData | undefined,
): string {
  const counts = timelineCounts(model, graph);
  // Open holes do not count as phases (docs/dynamic-workflow/presentation.md "Holes on the timeline"): "2 phases · 2 holes".
  const holes = model.stations.filter(
    (station) => station.hole !== undefined && station.hole.state !== "filled",
  ).length;
  const phases = count(
    format,
    "chat.toolCall.workflow.card.phase",
    "chat.toolCall.workflow.card.phases",
    counts.phases - holes,
  );
  return holes === 0
    ? phases
    : `${phases} · ${count(format, "chat.toolCall.workflow.card.hole", "chat.toolCall.workflow.card.holes", holes)}`;
}

/** The sub-agent segment: while running, count the working ones; after finishing, count the total (the larger of projection and static graph). */
function agentsPart(
  format: FormatMessage,
  model: WorkflowTimelineModel,
  run: WorkflowRunState | undefined,
): string {
  if (run !== undefined && (run.status === "pending" || run.status === "running")) {
    const working = run.actors.filter((actor) => actor.status === "running").length;
    return count(
      format,
      "chat.toolCall.workflow.card.agentWorking",
      "chat.toolCall.workflow.card.agentsWorking",
      working,
    );
  }
  const agents = Math.max(run?.actors.length ?? 0, timelineCounts(model, undefined).agents);
  return count(
    format,
    "chat.toolCall.workflow.card.agent",
    "chat.toolCall.workflow.card.agents",
    agents,
  );
}

/**
 * The right-side details of the card header: **only phase count and sub-agent count** (the card should not show "steps", only
 * phases and sub-agents). While authoring / awaiting confirmation it counts from the static graph; once connected to a run the phase count stays and sub-agents become
 * "n working" (running) or the total (finished). Step count, tokens, rounds, and artifact count no longer go on the header - they stay in the
 * run details page's summary row (`workflowSummaryParts`).
 */
export function workflowHeaderDetail(
  format: FormatMessage,
  model: WorkflowTimelineModel,
  graph: WorkflowCausalityGraphData | undefined,
  run: WorkflowRunState | undefined,
  /**
   * The sub-agent model name (resolved, see subagent-model-label.ts): the details string already says "how many sub-agents", and the model name
   * follows it as the last segment, in the same faint text - no chip, no prefix. Strength and canonical string are left to the tooltip.
   * A run that never specified a model lacks this segment.
   */
  subagentModelName?: string,
): string {
  const parts = [workflowPhasesDetail(format, model, graph), agentsPart(format, model, run)];
  if (subagentModelName !== undefined) {
    parts.push(subagentModelName);
  }
  return parts.join(" · ");
}

/**
 * The header details string + its tooltip, computed in one go: the two cards (the v4 turn-tail summary, the legacy host run card) must say the same sentence,
 * so "whether to add the model name" and "what goes in the tooltip" have only this one implementation. When the timeline model cannot be built the whole block is absent.
 */
export function workflowCardDetail(
  format: FormatMessage,
  model: WorkflowTimelineModel | undefined,
  graph: WorkflowCausalityGraphData | undefined,
  run: WorkflowRunState | undefined,
  /** providerId → provider name; when absent the composed name falls back to the bare modelId (never shows the provider id). */
  providerName?: (providerId: string) => string | undefined,
): { detail: string; title?: string } | undefined {
  if (model === undefined) {
    return undefined;
  }
  const subagentModel = workflowSubagentModelCardLabel(run?.subagentModel, {
    formatMessage: format,
    ...(providerName === undefined ? {} : { providerName }),
  });
  return {
    detail: workflowHeaderDetail(format, model, graph, run, subagentModel?.name),
    ...(subagentModel === undefined ? {} : { title: subagentModel.title }),
  };
}

/**
 * The segments of the run details page summary row: `1 agent working · 4/7 steps · 42,118 tokens · round 2`; in a terminal state it becomes
 * `3 agents · 11/11 steps · … · 3 rounds · 2 artifacts`. The return value is only strings, and the separator is drawn by the renderer.
 * The last segment counts **artifacts** (outputs a script delivers to the user via `artifact.*`), not `report` entries: the Results section has been
 * withdrawn, and "results" no longer has a landing on screen.
 * Cards in chat (tool card footer, turn-tail summary) no longer use it - the card says only phases and sub-agents
 * (`workflowHeaderDetail`); only the details page still reads this row.
 */
export function workflowSummaryParts(
  format: FormatMessage,
  model: WorkflowTimelineModel,
  run: WorkflowRunState,
  options: {
    tokens?: boolean;
    /**
     * The sub-agent model name (resolved, see subagent-model-label.ts): when present it is the summary row's **first segment** -
     * this row is already "this run's few numbers", and the model is its first word. The status head therefore no longer puts a model chip.
     */
    subagentModelName?: string;
  } = {},
): string[] {
  const parts: string[] = [];
  if (options.subagentModelName !== undefined) {
    parts.push(
      format(
        { id: "chat.toolCall.workflow.run.subagentModel.label" },
        { model: options.subagentModelName },
      ),
    );
  }
  const active = run.status === "pending" || run.status === "running";
  if (active) {
    const working = run.actors.filter((actor) => actor.status === "running").length;
    parts.push(
      count(
        format,
        "chat.toolCall.workflow.card.agentWorking",
        "chat.toolCall.workflow.card.agentsWorking",
        working,
      ),
    );
  } else {
    const agents = Math.max(run.actors.length, timelineCounts(model, undefined).agents);
    parts.push(
      count(
        format,
        "chat.toolCall.workflow.card.agent",
        "chat.toolCall.workflow.card.agents",
        agents,
      ),
    );
  }
  // The step count goes through the single implementation in @spark/shared: in-table + outside-table (instances that did not enter the table after hitting the cap still count as steps).
  const { settled, total } = workflowRunStepCounts(run);
  parts.push(format({ id: "chat.toolCall.workflow.card.steps" }, { done: settled, total }));
  if (options.tokens !== false) {
    parts.push(
      format(
        { id: "chat.toolCall.workflow.card.tokens" },
        { count: run.usage.spentTokens.toLocaleString() },
      ),
    );
  }
  const rounds = timelineRounds(model);
  if (rounds >= 2) {
    parts.push(
      active
        ? format({ id: "chat.toolCall.workflow.card.round" }, { count: rounds })
        : format({ id: "chat.toolCall.workflow.card.rounds" }, { count: rounds }),
    );
  }
  const artifacts = run.artifacts?.length ?? 0;
  if (artifacts > 0) {
    parts.push(
      count(
        format,
        "chat.toolCall.workflow.card.artifact",
        "chat.toolCall.workflow.card.artifacts",
        artifacts,
      ),
    );
  }
  return parts;
}
