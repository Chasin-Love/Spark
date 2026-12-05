// ============================================================
// Workflow analysis -> display - the sole projection from static-analysis results to the display graph / result card.
// ============================================================
//
// The display graph is assembled from **three** analysis projections: the causality graph gives stations and lanes, the control-flow graph the phase vocabulary and phase edges, the handoff graph the
// per-phase subagent cards and handoff edges. Missing any one, the graph silently lacks a layer - a run detail panel launched directly by the hub
// had no timeline and no subagents, and the root cause was exactly that the launch path passed only the causality graph. So "analysis results ->
// bounded display graph" is assembled only here; CreateWorkflow's handler, the confirmation-window gate and the direct launch call it,
// none hand-assembling `boundCausalityGraph(...)` arguments at the call site anymore.

import {
  CREATE_WORKFLOW_TOOL_NAME,
  type CreateWorkflowCausalityGraph,
  type CreateWorkflowOutput,
  type ToolResultDisplayPayload,
} from "@spark/contracts";
import type { AnalyzeResult } from "@spark/dynamic-workflow";
import { createCreateWorkflowDisplay } from "../executor/result-display.js";
import { boundCausalityGraph } from "./create-workflow-graph-bounds.js";

/** The bounded display graph of the analysis results; absent when the script yields not one station (compile fails before the causality graph). */
export function boundGraphOfAnalysis(
  analysis: AnalyzeResult,
): CreateWorkflowCausalityGraph | undefined {
  return analysis.causality === undefined
    ? undefined
    : boundCausalityGraph(analysis.causality, analysis.flow, analysis.handoff);
}

/**
 * The analysis results' `create_workflow` display (confirmation window, launch-turn metadata). The model-facing `response` has no content for these
 * readers - the display projection itself does not read it either. AmendWorkflow passes its own tool name: the two launch tools
 * share the same display kind.
 */
export function displayOfAnalysis(
  analysis: AnalyzeResult,
  toolName: string = CREATE_WORKFLOW_TOOL_NAME,
): ToolResultDisplayPayload | undefined {
  const causalityGraph = boundGraphOfAnalysis(analysis);
  return createCreateWorkflowDisplay(toolName, {
    diagnostics: analysis.diagnostics,
    ok: analysis.ok,
    response: "",
    ...(causalityGraph === undefined ? {} : { causalityGraph }),
  } satisfies CreateWorkflowOutput);
}
