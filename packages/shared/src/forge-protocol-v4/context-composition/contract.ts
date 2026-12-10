// The v4 wire format of Context composition (extension process P1).
// Spec: apps/spark-cli/docs/design/v2/model/context-composition.md.
//
// This file is the sole definition of the wire format: validated before the CLI produces it and after the App receives it, using the same set of schemas.
// Discipline of this package: only schema and pure functions, no IO.
import { z } from "zod";
import { modelSelectionSchema } from "../../model-selection.js";
import { forgeContextUsageBreakdownSourceSchema } from "../../forge-protocol-legacy-types.js";

/** Fine categories; the order is the display order. */
export const CONTEXT_COMPOSITION_CATEGORY_IDS = [
  "system_prompt",
  "meta_user_context",
  "skills",
  "tool_prompt",
  "system_tool_schemas",
  "mcp_tool_schemas",
  "app_tool_schemas",
  "deferred_tool_schemas",
  "reminders",
  "compact_summary",
  "messages",
] as const;
export type ContextCompositionCategoryId = (typeof CONTEXT_COMPOSITION_CATEGORY_IDS)[number];

/** The maximum number of entries returned per category. */
export const CONTEXT_COMPOSITION_MAX_ITEMS = 50;
/** The maximum number of characters of an entry name; the excess is truncated. */
export const CONTEXT_COMPOSITION_MAX_ITEM_NAME_CHARS = 200;

/**
 * The 7 coarse categories of the ring wire format. The same enum as `forgeContextUsageBreakdownSourceSchema`:
 * the CLI of a remote workspace can be newer than the App, and adding a value to a strict enum would make the old side fail to parse, so here it is only referenced, not extended.
 */
export type ContextCompositionUsageSource = z.infer<typeof forgeContextUsageBreakdownSourceSchema>;

/** When a lazily loaded tool is projected onto the ring, it is classified by the tool's own source. */
export type ContextCompositionToolOrigin = "system" | "mcp";

const USAGE_SOURCE_BY_CATEGORY: Record<
  Exclude<ContextCompositionCategoryId, "deferred_tool_schemas">,
  ContextCompositionUsageSource
> = {
  system_prompt: "system_prompt",
  meta_user_context: "meta_user_context",
  skills: "skills",
  tool_prompt: "tool_prompt",
  system_tool_schemas: "system_tool_schemas",
  mcp_tool_schemas: "mcp_tool_schemas",
  // Page tools were counted as built-in tools before the change; the ring keeps the original classification.
  app_tool_schemas: "system_tool_schemas",
  // Reminders belong to "other" in the ring.
  reminders: "meta_user_context",
  compact_summary: "messages",
  messages: "messages",
};

/** The sole mapping from fine category -> ring coarse category (a pure function). */
export function contextCompositionUsageSource(
  id: ContextCompositionCategoryId,
  toolOrigin: ContextCompositionToolOrigin = "system",
): ContextCompositionUsageSource {
  if (id === "deferred_tool_schemas") {
    return toolOrigin === "mcp" ? "mcp_tool_schemas" : "system_tool_schemas";
  }
  return USAGE_SOURCE_BY_CATEGORY[id];
}

const countSchema = z.number().int().nonnegative();

export const contextCompositionCategoryIdSchema = z.enum(CONTEXT_COMPOSITION_CATEGORY_IDS);

export const contextCompositionItemSchema = z
  .object({
    name: z.string().min(1).max(CONTEXT_COMPOSITION_MAX_ITEM_NAME_CHARS),
    tokens: countSchema,
  })
  .strict();
export type ContextCompositionItem = z.infer<typeof contextCompositionItemSchema>;

export const contextCompositionCategorySchema = z
  .object({
    id: contextCompositionCategoryIdSchema,
    tokens: countSchema,
    chars: countSchema,
    // In descending order of token, at most CONTEXT_COMPOSITION_MAX_ITEMS entries; only name and size, with no body.
    items: z.array(contextCompositionItemSchema).max(CONTEXT_COMPOSITION_MAX_ITEMS).optional(),
  })
  .strict();
export type ContextCompositionCategory = z.infer<typeof contextCompositionCategorySchema>;

export const contextCompositionPhaseSchema = z.enum(["request", "draft-preview"]);
export type ContextCompositionPhase = z.infer<typeof contextCompositionPhaseSchema>;

export const contextCompositionSchema = z
  .object({
    sessionId: z.string().min(1),
    // Monotonically increasing per session; the owner is the tracker of the CLI protocol layer.
    revision: countSchema,
    phase: contextCompositionPhaseSchema,
    measuredAt: countSchema,
    model: z
      .object({
        providerId: z.string().min(1),
        modelId: z.string().min(1),
        contextWindow: z.number().int().positive().nullable(),
      })
      .strict(),
    tokenMethod: z.literal("estimated"),
    estimatedTokens: countSchema,
    // Only at phase=request: the input tokens reported by that request's provider, for comparison with the estimate.
    providerInputTokens: countSchema.optional(),
    // Only at phase=request: the value computed by the same function and the same usage as the input box usage ring (V4 state usage.contextWindow.usedTokens),
    // that is, input + the output of this reply. Consumers who need to align with the ring should use it, and not add up themselves.
    providerContextTokens: countSchema.optional(),
    // null when contextWindow is unknown.
    freeTokens: countSchema.nullable(),
    categories: z
      .array(contextCompositionCategorySchema)
      .max(CONTEXT_COMPOSITION_CATEGORY_IDS.length),
  })
  .strict();
export type ContextComposition = z.infer<typeof contextCompositionSchema>;

/** `v4/conversation/contextComposition` request parameters. */
export const v4ConversationContextCompositionParamsSchema = z
  .object({
    sessionId: z.string().min(1),
    // The complete model selection (including thinking level); when omitted the session's current model is used.
    modelSelection: modelSelectionSchema.optional(),
  })
  .strict();
export type V4ConversationContextCompositionParams = z.infer<
  typeof v4ConversationContextCompositionParamsSchema
>;

/** `v4/conversation/contextComposition` result: null when the session is not in memory or there is no available model. */
export const v4ConversationContextCompositionResultSchema = z
  .object({ composition: contextCompositionSchema.nullable() })
  .strict();
export type V4ConversationContextCompositionResult = z.infer<
  typeof v4ConversationContextCompositionResultSchema
>;

/** `v4/conversation/contextCompositionChanged` notification parameters: carries only the revision number, and consumers pull on demand. */
export const v4ConversationContextCompositionChangedSchema = z
  .object({
    sessionId: z.string().min(1),
    revision: countSchema,
  })
  .strict();
export type ContextCompositionChangedEvent = z.infer<
  typeof v4ConversationContextCompositionChangedSchema
>;

/** Truncate the entry name to the wire format limit. */
export function truncateContextCompositionItemName(name: string): string {
  return name.length > CONTEXT_COMPOSITION_MAX_ITEM_NAME_CHARS
    ? name.slice(0, CONTEXT_COMPOSITION_MAX_ITEM_NAME_CHARS)
    : name;
}
