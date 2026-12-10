import type { ContextUsageCategory, ContextUsageMetric } from "../types.js";

type ContextUsageContributorKind = "context_section" | "tool_schema" | "skill" | "message_role";

/**
 * Contributors of each coarse category in the context_usage_snapshot debug log.
 * Contributors are generated from the fine-category entries classified by context-composition (methods/context-usage.ts) and go only into the debug log.
 */
export interface ContextUsageContributor extends ContextUsageMetric {
  cacheHint?: string;
  categorySource: ContextUsageCategory["source"];
  count?: number;
  injectionTarget?: string;
  kind: ContextUsageContributorKind;
  label: string;
  name?: string;
  path?: string;
  readOnly?: boolean;
  role?: string;
  scope?: string;
  serverName?: string;
  sideEffectScope?: string;
  source?: string;
}
