import {
  isSyntheticLaneId,
  type WorkflowCausalityGraphData,
} from "@/components/workflow-graph/types.js";
import { isPlainRecord } from "@/ToolCallBlocks/renderers/createWorkflowInput.js";

/**
 * The target hole of a FillWorkflowHole row (docs/dynamic-workflow/presentation.md "The fill row"): `run_id` /
 * `hole_id` come from the row's input (written by the model); **the name, draft path and line number come from the display's `fill` block**, which the tool
 * writes into its output from the resolved hole and the projection carries verbatim. The input's `hole` block is backfilled by resolveInput for permission rules; the transcript
 * does not store it (first relay test on 2026-09-28: a row reading only input got the title `hole#1`) - we still read it here, only so the confirmation window's path
 * that has resolved input can reach it; when display is present, display wins. Split out of createWorkflowInput.ts (max-lines gate).
 */
export interface WorkflowHoleTarget {
  runId: string | undefined;
  holeId: string | undefined;
  name: string | undefined;
  draftPath: string | undefined;
  line: number | undefined;
}

/** The display's `fill` block (same shape as shared's toolCallCreateWorkflowDisplaySchema.fill), as parsed. */
export interface WorkflowDisplayFill {
  siteId: string;
  name: string;
  draftPath?: string;
  line?: number;
}

function trimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length > 0 ? text : undefined;
}

export function readWorkflowHoleTarget(
  input: unknown,
  fill?: WorkflowDisplayFill,
): WorkflowHoleTarget | undefined {
  if (!isPlainRecord(input)) return undefined;
  const hole = isPlainRecord(input.hole) ? input.hole : undefined;
  const line = fill?.line ?? hole?.line;
  return {
    runId: trimmed(input.run_id),
    holeId: trimmed(input.hole_id) ?? trimmed(fill?.siteId),
    name: trimmed(fill?.name) ?? trimmed(hole?.name),
    draftPath: trimmed(fill?.draftPath) ?? trimmed(hole?.draft_path),
    line: typeof line === "number" && Number.isInteger(line) && line > 0 ? line : undefined,
  };
}

/** The fill body (`script`): same channel as CreateWorkflow's script; the streaming draft's pen scans phases from it. */
export function readWorkflowHoleBody(input: unknown): string | undefined {
  return isPlainRecord(input) && typeof input.script === "string" ? input.script : undefined;
}

/**
 * How many phases and sub-agents one fill wrote ("hole filled - {name} - {k} phases - {m} sub-agents"):
 * phases and sites on the valid script's graph carry `fill === holeId`. The hole's own phase (a fill with no phases) does not count as a phase.
 */
export function workflowFillCounts(
  graph: WorkflowCausalityGraphData | undefined,
  holeId: string,
): { phases: number; agents: number } {
  if (graph === undefined) return { agents: 0, phases: 0 };
  const phases = (graph.phases ?? []).filter((phase) => phase.fill === holeId).length;
  const lanes = new Set<string>();
  for (const step of graph.steps) {
    // An open inner hole (kind `hole`, lane `main`) written in by a fill is not a sub-agent.
    if (step.fill === holeId && step.kind !== "hole" && !isSyntheticLaneId(step.lane)) {
      lanes.add(step.lane);
    }
  }
  return { agents: lanes.size, phases };
}
