import type { ToolEntry } from "../types.js";
export {
  AmendWorkflowInputSchema,
  FillWorkflowHoleInputSchema,
  ListModelsInputSchema,
} from "@spark/contracts";

/** Reuses the original ToolEntry and executor contract, wrapping no handler and copying no tool config. */
export interface WorkflowToolEntrypoints {
  readonly amendWorkflow: ToolEntry;
  readonly listModels: ToolEntry;
  readonly fillWorkflowHole: ToolEntry;
}
