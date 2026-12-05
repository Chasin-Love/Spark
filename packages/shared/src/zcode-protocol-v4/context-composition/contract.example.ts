/**
 * Standard call example of context-composition: the App validates after receiving the query result, shows by fine category, or projects back to the 7 coarse categories of the ring.
 */
import {
  contextCompositionUsageSource,
  v4ConversationContextCompositionResultSchema,
  type ContextCompositionUsageSource,
} from "./contract.js";

export function exampleContextCompositionUsage(
  raw: unknown,
): Map<ContextCompositionUsageSource, number> | null {
  const { composition } = v4ConversationContextCompositionResultSchema.parse(raw);
  // null: the session is not in memory or there is no available model; the caller shows an empty state and does not retry.
  if (!composition) return null;
  const tokensBySource = new Map<ContextCompositionUsageSource, number>();
  for (const category of composition.categories) {
    // The wire format does not carry the tool source; lazily loaded tools are classified here by the default source, used only to illustrate the projection rule.
    const source = contextCompositionUsageSource(category.id);
    tokensBySource.set(source, (tokensBySource.get(source) ?? 0) + category.tokens);
  }
  return tokensBySource;
}
