import { ModelRequestSessionFeature } from "@spark/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import { readSessionFeatures, recordSessionFeature } from "./contract.js";

/** After instrumentation, the very next model request from the same runtime reads this label in its snapshot.*/
export function exampleRecordThenRead(runtime: AgentRuntimeInternal): readonly string[] {
  recordSessionFeature.call(runtime, { feature: ModelRequestSessionFeature.WorkflowCmd });
  return readSessionFeatures(runtime);
}
