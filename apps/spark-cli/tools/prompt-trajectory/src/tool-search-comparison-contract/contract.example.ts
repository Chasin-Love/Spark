import { toolSearchComparisonMessages, type OpenAiMessage } from "./contract.js";

/** The comparison copy and the raw request are kept separately; the exporter keeps using original. */
export function exampleToolSearchComparison(original: readonly OpenAiMessage[]) {
  return { original, comparison: toolSearchComparisonMessages(original) };
}
