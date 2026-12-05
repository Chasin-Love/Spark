/**
 * CreateWorkflow's result-card display construction. Split out of result-display.ts (the 400-line discipline):
 * same family as workflow-observation-display.ts - dispatch by tool name, safeParse the output schema,
 * independent display-side length caps.
 */

import {
  AMEND_WORKFLOW_TOOL_NAME,
  CREATE_WORKFLOW_DISPLAY_MAX_DIAGNOSTICS,
  CREATE_WORKFLOW_DISPLAY_MAX_MESSAGE_CHARS,
  CREATE_WORKFLOW_TOOL_NAME,
  CreateWorkflowOutputSchema,
  FILL_WORKFLOW_HOLE_TOOL_NAME,
  type ToolResultDisplayPayload,
} from "@spark/contracts";

/**
 * The three tools sharing the `create_workflow` display: the two launch tools, plus hole-filling - its output is exactly
 * CreateWorkflowOutput, the graph is the valid script's graph, and the UI's same row renderer recognizes "this is a fill" by tool name
 * (docs/dynamic-workflow/presentation.md "Holes on the timeline", "The fill row").
 */
const CREATE_WORKFLOW_DISPLAY_TOOL_NAMES: ReadonlySet<string> = new Set([
  CREATE_WORKFLOW_TOOL_NAME,
  AMEND_WORKFLOW_TOOL_NAME,
  FILL_WORKFLOW_HOLE_TOOL_NAME,
]);

/**
 * WARNING: this projection's field set is **frozen** (the contracts schema comment says why). Gate-specific
 * facts - like a saved run's origin and the resolved script - always travel the **tool input** channel, never display.
 */
export function createCreateWorkflowDisplay(
  toolName: string,
  output: unknown,
): ToolResultDisplayPayload | undefined {
  // The two launch tools share one display kind: graph, draft pen and diagnostics card have a single implementation on the UI side.
  if (!CREATE_WORKFLOW_DISPLAY_TOOL_NAMES.has(toolName)) return undefined;
  const parsed = CreateWorkflowOutputSchema.safeParse(output);
  if (!parsed.success) return undefined;
  // In-place concurrency adjustment has no display (docs/dynamic-workflow/launch.md "Changing only the parallelism of a
  // live run"): that path compiles not one line of script, while `create_workflow`'s payload `ok` reads on the UI as
  // "compiled". The criterion is the **explicit `retuned` block**, not the shape - "ok with no status" on this tool also
  // comes from "no run port, typecheck only". The tool card accordingly falls back to the response-body stretch.
  if (parsed.data.retuned !== undefined) return undefined;

  const { causalityGraph, diagnostics, fill, ok } = parsed.data;
  // display does not pass the tool result budget: diagnostic count and per-message length must both be capped independently before entering live events and
  // persisted metadata, or type errors would inflate continuous/replayable messages into unbounded payloads.
  // causalityGraph is already length-capped at the tool output boundary (the handler's boundCausalityGraph + the output schema),
  // passed through directly.
  const errorCount = diagnostics.length;
  const bounded = diagnostics
    .slice(0, CREATE_WORKFLOW_DISPLAY_MAX_DIAGNOSTICS)
    .map((diagnostic) => ({
      line: diagnostic.line,
      column: diagnostic.column,
      code: diagnostic.code,
      message: diagnostic.message.slice(0, CREATE_WORKFLOW_DISPLAY_MAX_MESSAGE_CHARS),
    }));
  const truncated = errorCount > bounded.length;

  return {
    kind: "create_workflow",
    ok,
    errorCount,
    diagnostics: bounded,
    ...(causalityGraph === undefined ? {} : { causalityGraph }),
    ...(truncated ? { truncated: true } : {}),
    // The block where a fill row names itself (contracts' CreateWorkflowOutputSchema.fill explains why it goes through display).
    ...(fill === undefined ? {} : { fill }),
  };
}
