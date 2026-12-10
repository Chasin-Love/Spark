import type {
  ConversationRow,
  ConversationRowsPartition,
  ToolCallRow,
} from "@spark/shared/forge-protocol-v4";
import { resolvePluginUiLogicalScope } from "./pluginUiLogicalScope.js";

/** : plugin cards of the latest few turns are expanded by default, and earlier ones go into the collapsed area by default. */
export const PLUGIN_UI_AUTO_EXPAND_TURNS = 3;

/** One logical UI: shared only by an explicit surface or a widgetSessionId with consistent permission scope; other calls are independent. */
export interface PluginUiLogicalInstance {
  key: string;
  /** The currently displayed call: the latest successful one (not isError); if none succeeded, the latest one. */
  activeToolCallId: string;
  /** A successful call superseded by a newer successful result; it builds no sandbox and keeps only an ordinary tool record. */
  supersededToolCallIds: string[];
}

/** The display verdict of a single plugin tool row; the render layer uses it to decide whether it goes into the collapsed area and whether to build a sandbox. */
export interface PluginUiRowDisposition {
  key: string;
  superseded: boolean;
  /** Its turn is within the latest PLUGIN_UI_AUTO_EXPAND_TURNS turns. */
  autoExpand: boolean;
  /** Tool-level `openai/widgetShowCodexWidgetInline` (display.ui.showInline). */
  forcedInline: boolean;
}

export interface PluginUiInstanceDerivation {
  instances: PluginUiLogicalInstance[];
  byToolCallId: Readonly<Record<string, PluginUiRowDisposition>>;
}

export const EMPTY_PLUGIN_UI_INSTANCE_DERIVATION: PluginUiInstanceDerivation = {
  instances: [],
  byToolCallId: {},
};

function isPluginUiToolRow(row: ConversationRow): row is ToolCallRow {
  return (
    row.kind === "toolCall" && row.display?.kind === "mcp_tool" && row.display.ui !== undefined
  );
}

function isSuccessfulUiRow(row: ToolCallRow): boolean {
  return (
    row.status === "success" &&
    !(row.display?.kind === "mcp_tool" && row.display.ui?.isError === true)
  );
}

/**
 * A pure function: derives logical UI instances and the display verdict of each row from projection rows (V-a).
 * The key binds source, server, resource, permissions and logical view together; within the same key the latest successful result supersedes earlier successful results,
 * and rows that are running / failed / isError neither supersede others nor are superseded (each shows its own state).
 * autoExpand takes the latest N turns in the turn order of all rows (a turn with no plugin card also counts as a turn).
 */
export function deriveLogicalUiInstances(
  rows: readonly ConversationRow[],
  options: { autoExpandTurns?: number } = {},
): PluginUiInstanceDerivation {
  // domain does not use Map / Set (a module boundary constraint), and uses arrays and plain objects throughout.
  const turnOrder: string[] = [];
  // Streaming appends re-derive the whole window repeatedly; array includes dedup would become quadratic cost as the number of historical turns grows.
  const seenTurns: Record<string, true | undefined> = Object.create(null);
  for (const row of rows) {
    if (!seenTurns[row.turnId]) {
      seenTurns[row.turnId] = true;
      turnOrder.push(row.turnId);
    }
  }
  const recentTurns = Object.fromEntries(
    turnOrder
      .slice(-(options.autoExpandTurns ?? PLUGIN_UI_AUTO_EXPAND_TURNS))
      .map((id) => [id, true]),
  );
  const groupKeys: string[] = [];
  const groups: Record<string, ToolCallRow[]> = {};
  for (const row of rows) {
    if (!isPluginUiToolRow(row)) continue;
    const display = row.display;
    if (display?.kind !== "mcp_tool" || !display.ui) continue;
    const logical = resolvePluginUiLogicalScope(display.ui, {
      kind: "toolCall",
      toolCallId: row.toolCallId,
    });
    const key = JSON.stringify([
      display.ui.pluginId,
      display.serverName,
      display.ui.resourceUri,
      logical,
    ]);
    const group = groups[key];
    if (group) group.push(row);
    else {
      groups[key] = [row];
      groupKeys.push(key);
    }
  }
  const instances: PluginUiLogicalInstance[] = [];
  const byToolCallId: Record<string, PluginUiRowDisposition> = {};
  for (const key of groupKeys) {
    const group = groups[key]!;
    const successes = group.filter(isSuccessfulUiRow);
    const active = successes.at(-1) ?? group.at(-1)!;
    const superseded = successes.filter((row) => row !== active).map((row) => row.toolCallId);
    const supersededById = Object.fromEntries(superseded.map((id) => [id, true]));
    instances.push({ key, activeToolCallId: active.toolCallId, supersededToolCallIds: superseded });
    for (const row of group) {
      byToolCallId[row.toolCallId] = {
        key,
        superseded: Object.hasOwn(supersededById, row.toolCallId),
        autoExpand: Object.hasOwn(recentTurns, row.turnId),
        forcedInline: row.display?.kind === "mcp_tool" && row.display.ui?.showInline === true,
      };
    }
  }
  return { instances, byToolCallId };
}

function sameRefs<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * deriveLogicalUiInstances reads only the plugin UI rows and the turn order of all rows.
 *
 * Bug root cause: the timeline re-derived the whole rows on every frame, and during long-session streaming the cost grew linearly with history length.
 * The caller passes in the "history + tail turn" partition corresponding to rows (the two segments of turns are disjoint, see
 * docs/ui/chat-virtual-scroll.md "Per-frame derivation cost"): when the history segment reference is unchanged, and the tail turn's turn sequence and the plugin UI
 * row references are both unchanged, the derivation input is exactly the same and the previous result is reused directly; otherwise the whole window is re-derived.
 */
export function createLogicalUiInstancesSelector() {
  let previous: {
    history: readonly ConversationRow[];
    tailTurnIds: string[];
    tailUiRows: ToolCallRow[];
    result: PluginUiInstanceDerivation;
  } | null = null;
  return (
    rows: readonly ConversationRow[],
    partition: ConversationRowsPartition,
  ): PluginUiInstanceDerivation => {
    const tailTurnIds: string[] = [];
    const tailUiRows: ToolCallRow[] = [];
    for (const row of partition.tail) {
      if (!tailTurnIds.includes(row.turnId)) tailTurnIds.push(row.turnId);
      if (isPluginUiToolRow(row)) tailUiRows.push(row);
    }
    if (
      previous?.history === partition.history &&
      sameRefs(previous.tailTurnIds, tailTurnIds) &&
      sameRefs(previous.tailUiRows, tailUiRows)
    ) {
      return previous.result;
    }
    const result = deriveLogicalUiInstances(rows);
    previous = { history: partition.history, tailTurnIds, tailUiRows, result };
    return result;
  };
}
