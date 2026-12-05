import type { ToolResultSettlement } from "./contract.js";

/** Hand the original Runtime and the whole batch of results back to the same settlement method; no history copy, no re-execution of tools.*/
export function exampleToolResultSettlement(
  settle: ToolResultSettlement,
  runtime: ThisParameterType<ToolResultSettlement>,
  ...args: Parameters<ToolResultSettlement>
): Promise<void> {
  return settle.call(runtime, ...args);
}
