/** Offline trajectory comparison only derives a view, separate from the runtime search state. */
export const toolSearchComparisonModule = {
  id: "tool-search-comparison",
  requires: ["spark-cli"],
  provides: ["tool-search-comparison"],
  publicEntrypoints: ["contract.ts", "../tool-search-comparison.ts"],
} as const;
