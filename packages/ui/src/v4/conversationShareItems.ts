import {
  buildConversationTurnNavigatorItems,
  type BuildConversationTurnNavigatorItemsOptions,
  type ConversationTurnNavigatorItem,
} from "@/v4/conversationTurnNavigatorHelpers.js";
import type { ConversationTurnRenderUnit } from "@/v4/conversationTurnRenderUnits.js";

/** The share selection is a complete product turn; question navigation lists only realUser, and cannot stand in for the share catalog. */
export function buildConversationShareItems(
  units: readonly ConversationTurnRenderUnit[],
  options: BuildConversationTurnNavigatorItemsOptions,
): ConversationTurnNavigatorItem[] {
  const queries = buildConversationTurnNavigatorItems(units, options);
  // Filtering all queries per turn in a long session creates quadratic cost; one grouping pass still keeps the original query order.
  const queriesByUnit = new Map<number, ConversationTurnNavigatorItem[]>();
  for (const query of queries) {
    const group = queriesByUnit.get(query.unitIndex);
    if (group) group.push(query);
    else queriesByUnit.set(query.unitIndex, [query]);
  }
  return units.flatMap((unit, unitIndex) => {
    const existing = queriesByUnit.get(unitIndex);
    if (existing) return existing;
    if (
      !unit.header ||
      unit.timelineOnly ||
      (!unit.assistantTextRows.length &&
        !unit.workflowLaunch &&
        !unit.header.originMeta?.workflowNotification)
    )
      return [];
    return [
      {
        key: `${unit.key}:share`,
        turnId: unit.turnId,
        unitIndex,
        rowId: unit.header.rowId,
        userPreview:
          unit.header.originMeta?.title ?? unit.workflowLaunch?.name ?? options.userFallbackPreview,
        assistantPreview:
          unit.assistantTextRows
            .map((row) => row.text)
            .join("\n")
            .slice(0, 320) || options.assistantEmptyPreview,
        assistantPreviewKind: "text" as const,
        isRunning: unit.isRunning,
      },
    ];
  });
}
