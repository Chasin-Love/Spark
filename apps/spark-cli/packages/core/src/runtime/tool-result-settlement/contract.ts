/** The whole batch of results enters Runtime history first, then awaits the existing persistence; original caller, error and cancel semantics kept.*/
export type ToolResultSettlement =
  typeof import("../methods/tool-result-settlement.js").settleToolResults;
export type { ToolResultPart } from "../methods/tool-result-settlement.js";
