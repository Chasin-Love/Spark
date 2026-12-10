import { resolvePluginIconSource } from "@/lib/pluginIconSource.js";
import type { SparkPluginReferenceCatalogEntry } from "@spark/shared";
import type { ConversationRowsPartition } from "@spark/shared/forge-protocol-v4";
import { memoizeByRows, type ConversationStoreStatus } from "@/v4/conversationProjectionStore.js";

export function isSessionPluginCatalogReady(
  projectionStatus: ConversationStoreStatus,
  sessionId: string | null,
  snapshotSessionId: string | null | undefined,
): boolean {
  return Boolean(projectionStatus === "live" && sessionId && snapshotSessionId === sessionId);
}

export function hasPluginReferenceRows(
  rows: readonly {
    kind: string;
    text?: string;
    display?: { ui?: { pluginId?: string }; kind?: string };
  }[],
): boolean {
  return rows.some(
    (row) =>
      (row.kind === "userInput" && row.text?.includes("(plugin://")) ||
      (row.kind === "toolCall" && Boolean(row.display?.ui?.pluginId)),
  );
}

const pluginReferenceRowsByRows = memoizeByRows(hasPluginReferenceRows);

/**
 * The same result as hasPluginReferenceRows(history ++ tail).
 * Root cause of the bug: SessionPane scanned all history row by row on every render (every frame while streaming); once the history segment judgment is cached by reference only the tail turn is scanned.
 */
export function hasPluginReferenceRowsInPartition(partition: ConversationRowsPartition): boolean {
  return pluginReferenceRowsByRows(partition.history) || pluginReferenceRowsByRows(partition.tail);
}

/**
 * The display-only projection of a sent Plugin chip.
 *
 * Historical messages can rebuild their display only from the canonical stable ID; if the workspace
 * authority were misused, an existing Session would show data that does not belong to its own identity boundary after a Plugin is enabled or disabled.
 * So only an explicit Session authority may build the icon map, and every other case fails closed uniformly.
 */
export function buildSessionPluginIconMap(
  authority: "session" | "workspace" | null,
  entries: readonly SparkPluginReferenceCatalogEntry[],
): ReadonlyMap<string, string> {
  if (authority !== "session") {
    return new Map();
  }

  const iconById = new Map<string, string>();
  for (const entry of entries) {
    const icon = resolvePluginIconSource(entry.pluginId, entry.icon);
    if (icon) {
      iconById.set(entry.pluginId, icon);
    }
  }
  return iconById;
}
