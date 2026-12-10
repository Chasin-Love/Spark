import type { WorkflowRunState } from "@spark/shared/forge-protocol-v4";
import type { WorkflowCausalityGraphData } from "@/components/workflow-graph/types.js";

/**
 * Build the timeline model only once per (graph, run) pair (the Cost paragraph of docs/dynamic-workflow/presentation.md "The timeline
 * model"). Lives in a separate file from `timeline-model.ts`: that one is the model itself, this is only its
 * memo, and the oxlint max-lines gate is already tight over there.
 *
 * Why keying by **object identity** is right: both inputs are immutable protocol objects - the graph is the `causalityGraph` in the validated
 * display payload on the row, and the run is one entry of the `workflowRuns` projection; the projection's reduction and key-level
 * increments are shallow rebuilds (the changed entry gets a new object, unchanged elements keep their reference as-is). So "the same object" is equivalent to
 * "the same content", and when content changes it necessarily becomes a new object - the cache never feeds out a stale model.
 *
 * Why not rely on each side's own `useMemo`: the run card and the run details page draw the same run in the same frame, and each useMemo only
 * recognizes its own copy, so it is built twice in one frame (a dozen milliseconds per pass at the cap). A two-level WeakMap (run first, then graph) turns the second
 * place into one table lookup. Keys are weak references: the projection issues a new run object every frame, so last frame's entry becomes collectable and the table does not grow.
 */
const BY_RUN = new WeakMap<object, WeakMap<object, unknown>>();

/** A static graph with no run (confirmation window, compile feedback card) also goes through the same table, using a module-level sentinel to occupy the run level. */
const NO_RUN: object = {};

export function sharedTimelineModel<Model>(
  graph: WorkflowCausalityGraphData,
  run: WorkflowRunState | undefined,
  build: () => Model,
): Model {
  const runKey: object = run ?? NO_RUN;
  let byGraph = BY_RUN.get(runKey);
  if (byGraph === undefined) {
    byGraph = new WeakMap<object, unknown>();
    BY_RUN.set(runKey, byGraph);
  }
  // `has` rather than `get() !== undefined`: the model is always an object, but the check should not depend on that.
  if (byGraph.has(graph)) return byGraph.get(graph) as Model;
  const model = build();
  byGraph.set(graph, model);
  return model;
}
