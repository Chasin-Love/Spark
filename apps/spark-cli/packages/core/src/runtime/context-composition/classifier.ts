// Pure classification functions for context composition: one request -> fine categories; fine categories -> the ring's 7 coarse categories; fine categories -> line format.
// Spec: apps/spark-cli/docs/design/v2/model/context-composition.md section 3.1.
//
// The only place this is computed. The ring (ModelComplete.contextUsageBreakdown) and the v4 query both take numbers from here,
// and the coarse categories project only from shared's contextCompositionUsageSource - no second reckoning.
import {
  CONTEXT_COMPOSITION_CATEGORY_IDS,
  CONTEXT_COMPOSITION_MAX_ITEMS,
  contextCompositionUsageSource,
  truncateContextCompositionItemName,
  type ContextCompositionCategory,
  type ContextCompositionCategoryId,
  type ContextCompositionToolOrigin,
  type ContextCompositionUsageSource,
} from "@spark/shared/zcode-protocol-v4";
import {
  isKnownSystemReminderSource,
  isRuntimeAttachmentEntry,
  type ModelInputMessage,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import type { ContextSection } from "../../context/types.js";
import { estimateTokens } from "../../context/utils.js";
import type { ModelToolContract } from "../deps.js";
import { isMetaUserContextMessage } from "../helpers/conversation.js";
import { parseMcpToolName, stringifyForEstimation } from "../helpers/tool-result.js";

const APP_TOOL_NAME_PREFIX = "app__";
const SECTION_SOURCE_TOOLS = "tools";
const SECTION_TARGET_SYSTEM = "system";
const REMINDER_SOURCE_CONTEXT_PREFIX = "context_prefix";
const REMINDER_SOURCE_SKILLS_LISTING = "skills_listing";
const TASK_NOTIFICATION_PRESENTATION = "task_notification";
const ROLE_SYSTEM = "system";

/** The coarse categories' fixed order (matching the pre-change buildContextUsageSnapshot categories order).*/
export const CONTEXT_USAGE_SOURCE_ORDER: readonly ContextCompositionUsageSource[] = [
  "system_prompt",
  "meta_user_context",
  "skills",
  "tool_prompt",
  "system_tool_schemas",
  "mcp_tool_schemas",
  "messages",
];

export interface ContextCompositionBreakdownItem {
  name: string;
  chars: number;
  tokens: number;
  /** The entry count of message-role entries.*/
  count?: number;
  /** Only on deferred-loaded tools: when projecting to the ring, it is classed built-in or MCP by this.*/
  toolOrigin?: ContextCompositionToolOrigin;
}

export interface ContextCompositionBreakdownCategory {
  id: ContextCompositionCategoryId;
  chars: number;
  tokens: number;
  items: ContextCompositionBreakdownItem[];
}

/** One request's complete breakdown; categories is always the 11 fine categories in CONTEXT_COMPOSITION_CATEGORY_IDS order, zero values included.*/
export interface ContextCompositionBreakdown {
  categories: ContextCompositionBreakdownCategory[];
}

export interface ContextCompositionNamedSize {
  name: string;
  chars: number;
  tokens: number;
}

export interface ContextCompositionClassifierInput {
  /** The sections of the context prefix this request used; the system message is composed of them.*/
  sections: readonly Pick<
    ContextSection,
    "name" | "source" | "injectionTarget" | "chars" | "tokens"
  >[];
  /** The messages actually sent to the provider (after provider projection).*/
  messages: readonly ModelInputMessage[];
  /**
   * All origin entries at the same indices as messages (the provider projection's originEntries). Preferred:
   * MCS-merged reminders and reminders folded into tool results can be attributed only from here.
   */
  originEntries?: readonly (readonly RuntimeMessageEntry[])[];
  /** Representative entries at the same indices as messages; used when there are no originEntries, with only the message shape as further fallback.*/
  sourceEntries?: readonly (RuntimeMessageEntry | undefined)[];
  /** The tools actually sent to the provider (after ToolSearch exposure).*/
  tools: readonly ModelToolContract[];
  /** Skill entries (names and metadata sizes); serve only as skills-category entries, with the category size from the announcement's real text.*/
  skillItems?: readonly ContextCompositionNamedSize[];
  /** Instruction-file entries; serve only as meta_user_context-category entries.*/
  instructionItems?: readonly ContextCompositionNamedSize[];
}

interface Accumulator {
  chars: number;
  tokens: number;
  items: Map<string, ContextCompositionBreakdownItem>;
}

export function classifyContextComposition(
  input: ContextCompositionClassifierInput,
): ContextCompositionBreakdown {
  const accumulators = new Map<ContextCompositionCategoryId, Accumulator>(
    CONTEXT_COMPOSITION_CATEGORY_IDS.map((id) => [id, { chars: 0, tokens: 0, items: new Map() }]),
  );
  const add = (
    id: ContextCompositionCategoryId,
    item: ContextCompositionBreakdownItem,
    options: { countsTowardTotal?: boolean } = {},
  ) => {
    const accumulator = accumulators.get(id)!;
    if (options.countsTowardTotal !== false) {
      accumulator.chars += item.chars;
      accumulator.tokens += item.tokens;
    }
    const key = `${item.toolOrigin ?? ""}\0${item.name}`;
    const existing = accumulator.items.get(key);
    if (!existing) {
      accumulator.items.set(key, { ...item });
      return;
    }
    existing.chars += item.chars;
    existing.tokens += item.tokens;
    if (item.count !== undefined) existing.count = (existing.count ?? 0) + item.count;
  };

  for (const section of input.sections) {
    const id = sectionCategory(section);
    if (!id) continue;
    add(id, { name: section.name, chars: section.chars, tokens: section.tokens });
  }

  input.messages.forEach((message, index) => {
    const content = stringifyForEstimation({
      role: message.role,
      content: message.content,
      toolCalls: message.toolCalls,
      toolCallId: message.toolCallId,
      toolName: message.toolName,
    });
    const origins = input.originEntries?.[index];
    const parts =
      origins && origins.length > 0
        ? origins.map((origin) => ({
            placement: entryCategory(origin, entryMessage(origin) ?? message),
            weight: originWeight(origin),
          }))
        : [{ placement: entryCategory(input.sourceEntries?.[index], message), weight: 1 }];
    // When one message is composed of several origins (MCS-merged reminders, reminders folded into tool results), the size is split by each origin's body length.
    // The skipped parts (the context prefix's system message is counted by sections) still keep their own share and do not distribute it to other origins.
    const shares = apportion(
      { chars: content.length, tokens: estimateTokens(content) },
      parts.map((part) => part.weight),
    );
    parts.forEach((part, partIndex) => {
      if (!part.placement) return;
      add(part.placement.id, {
        name: part.placement.itemName,
        ...shares[partIndex]!,
        ...(part.placement.id === "messages" ? { count: 1 } : {}),
      });
    });
  });

  for (const tool of input.tools) {
    const { id, content, toolOrigin } = toolCategory(tool);
    add(id, {
      name: tool.name,
      chars: content.length,
      tokens: estimateTokens(content),
      ...(toolOrigin ? { toolOrigin } : {}),
    });
  }

  // Skill and instruction entries come from their own metadata, and category sizes already follow the announcements' real text; entries are not double-counted.
  const skills = accumulators.get("skills")!;
  if (skills.tokens > 0) {
    skills.items.clear();
    for (const item of input.skillItems ?? []) add("skills", item, { countsTowardTotal: false });
  }
  const instructions = accumulators.get("meta_user_context")!;
  if (instructions.tokens > 0 && (input.instructionItems?.length ?? 0) > 0) {
    instructions.items.clear();
    for (const item of input.instructionItems ?? [])
      add("meta_user_context", item, { countsTowardTotal: false });
  }

  return {
    categories: CONTEXT_COMPOSITION_CATEGORY_IDS.map((id) => {
      const accumulator = accumulators.get(id)!;
      return {
        id,
        chars: accumulator.chars,
        tokens: accumulator.tokens,
        items: [...accumulator.items.values()],
      };
    }),
  };
}

/** Fine categories -> the ring's 7 coarse categories; returns only non-zero coarse categories in CONTEXT_USAGE_SOURCE_ORDER order.*/
export function projectContextCompositionToUsageSources(
  breakdown: ContextCompositionBreakdown,
): Array<{ source: ContextCompositionUsageSource; chars: number; tokens: number }> {
  const totals = new Map<ContextCompositionUsageSource, { chars: number; tokens: number }>();
  const add = (source: ContextCompositionUsageSource, chars: number, tokens: number) => {
    const current = totals.get(source) ?? { chars: 0, tokens: 0 };
    current.chars += chars;
    current.tokens += tokens;
    totals.set(source, current);
  };
  for (const category of breakdown.categories) {
    if (category.id === "deferred_tool_schemas") {
      // A deferred-loaded tool's category size equals the sum of its entries, projected per tool by its source.
      for (const item of category.items)
        add(contextCompositionUsageSource(category.id, item.toolOrigin), item.chars, item.tokens);
      continue;
    }
    add(contextCompositionUsageSource(category.id), category.chars, category.tokens);
  }
  return CONTEXT_USAGE_SOURCE_ORDER.flatMap((source) => {
    const total = totals.get(source);
    return total && total.tokens > 0 ? [{ source, ...total }] : [];
  });
}

/** Fine categories -> line format: drops zero categories; entries sorted by tokens descending, at most 50, names truncated to 200 characters.*/
export function toContextCompositionCategories(
  breakdown: ContextCompositionBreakdown,
): ContextCompositionCategory[] {
  return breakdown.categories
    .filter((category) => category.tokens > 0)
    .map((category) => {
      const items = category.items
        .filter((item) => item.name.length > 0)
        .toSorted((left, right) => right.tokens - left.tokens)
        .slice(0, CONTEXT_COMPOSITION_MAX_ITEMS)
        .map((item) => ({
          name: truncateContextCompositionItemName(item.name),
          tokens: item.tokens,
        }));
      return {
        id: category.id,
        tokens: category.tokens,
        chars: category.chars,
        ...(items.length > 0 ? { items } : {}),
      };
    });
}

function sectionCategory(
  section: ContextCompositionClassifierInput["sections"][number],
): ContextCompositionCategoryId | undefined {
  // meta_user-injected sections have all become announcements in history, counted by their real text in the request; only the system message's composition is counted here.
  if (section.injectionTarget !== SECTION_TARGET_SYSTEM) return undefined;
  if (section.source === SECTION_SOURCE_TOOLS) return "tool_prompt";
  return "system_prompt";
}

function entryMessage(entry: RuntimeMessageEntry): ModelInputMessage | undefined {
  return isRuntimeAttachmentEntry(entry) ? undefined : entry.message;
}

function originWeight(entry: RuntimeMessageEntry): number {
  const content = isRuntimeAttachmentEntry(entry)
    ? entry.content
    : stringifyForEstimation(entry.message.content);
  return Math.max(1, content.length);
}

/** Splits an integer size among parts by weight; the last part absorbs the rounding error, keeping the total unchanged.*/
function apportion(
  total: { chars: number; tokens: number },
  weights: readonly number[],
): Array<{ chars: number; tokens: number }> {
  if (weights.length === 1) return [total];
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  let charsLeft = total.chars;
  let tokensLeft = total.tokens;
  return weights.map((weight, index) => {
    if (index === weights.length - 1) return { chars: charsLeft, tokens: tokensLeft };
    const chars = Math.round((total.chars * weight) / weightSum);
    const tokens = Math.round((total.tokens * weight) / weightSum);
    charsLeft -= chars;
    tokensLeft -= tokens;
    return { chars, tokens };
  });
}

function entryCategory(
  entry: RuntimeMessageEntry | undefined,
  message: ModelInputMessage,
): { id: ContextCompositionCategoryId; itemName: string } | undefined {
  const metadata = entry?.metadata;
  if (!metadata) {
    // The context prefix's system message is counted by sections and skipped here, avoiding double counting.
    if (message.role === ROLE_SYSTEM) return undefined;
    // A `<system-reminder>` user message with no source marker is an old-version context prefix.
    if (isMetaUserContextMessage(message))
      return { id: "meta_user_context", itemName: REMINDER_SOURCE_CONTEXT_PREFIX };
    return { id: "messages", itemName: message.role };
  }
  if (metadata.compactBoundary) return { id: "compact_summary", itemName: "compact_summary" };
  // Fix reason: a new-turn notification carries a wrapper and looks like a reminder, but it is input for the model to process, so it counts as a message.
  if (metadata.inputPresentation === TASK_NOTIFICATION_PRESENTATION)
    return { id: "messages", itemName: message.role };
  if (metadata.source === REMINDER_SOURCE_CONTEXT_PREFIX)
    return { id: "meta_user_context", itemName: REMINDER_SOURCE_CONTEXT_PREFIX };
  if (metadata.source === REMINDER_SOURCE_SKILLS_LISTING)
    return { id: "skills", itemName: REMINDER_SOURCE_SKILLS_LISTING };
  // Fix reason: reminders used to be excluded wholesale over their `<system-reminder>` shape (under MCS they are system messages, excluded just the same),
  // so environment, subagent lists, ToolSearch announcements and more truly present in the request went uncounted. They now count as reminders by source.
  if (isKnownSystemReminderSource(metadata.source) || (entry && isRuntimeAttachmentEntry(entry)))
    return { id: "reminders", itemName: metadata.source };
  return { id: "messages", itemName: message.role };
}

function toolCategory(tool: ModelToolContract): {
  id: ContextCompositionCategoryId;
  content: string;
  toolOrigin?: ContextCompositionToolOrigin;
} {
  const mcp = parseMcpToolName(tool.name) !== undefined;
  if (tool.deferLoading === true) {
    // Fix reason: a deferred-loaded tool puts only its name and description into context; counting the full schema would overestimate.
    return {
      id: "deferred_tool_schemas",
      content: stringifyForEstimation({ name: tool.name, description: tool.description }),
      toolOrigin: mcp ? "mcp" : "system",
    };
  }
  const content = stringifyForEstimation({
    name: tool.name,
    description: tool.description,
    capability: tool.capability,
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
    readOnly: tool.readOnly,
    destructive: tool.destructive,
    sideEffectScope: tool.sideEffectScope,
    permission: tool.permission,
    resultBudget: tool.resultBudget,
  });
  if (mcp) return { id: "mcp_tool_schemas", content };
  // Fix reason: page tools (app__) used to count as built-in tools merely for lacking the mcp__ prefix.
  if (tool.name.startsWith(APP_TOOL_NAME_PREFIX)) return { id: "app_tool_schemas", content };
  return { id: "system_tool_schemas", content };
}
