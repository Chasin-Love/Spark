import type { ConversationRow } from "@spark/shared/forge-protocol-v4";
import type { PluginUiRowDisposition } from "./pluginUiInstancePolicy.js";

/** The verdict provided by the render layer by toolCallId: the derived result + the user's manual pin / collapse. */
export interface PluginUiRowPinContext {
  disposition?: PluginUiRowDisposition;
  /** The user's manual pin (true) or collapse (false); undefined follows the default rule. */
  manualPinned?: boolean;
}

export type PluginUiRowPinResolver = (toolCallId: string) => PluginUiRowPinContext | undefined;

/**
 * Whether a tool row with plugin UI stays outside the "Worked N seconds" collapsed area:
 * failed / cancelled rows collapse as usual; a row superseded by a newer successful result goes into the collapsed area (an ordinary tool record); the rest follow manual state → forced resident → auto-expanded in the latest three turns.
 * Callers without a resolver (the read-only share timeline) keep "all resident".
 */
export function isPluginUiPinnedToolRow(
  row: ConversationRow,
  resolve?: PluginUiRowPinResolver,
): boolean {
  if (row.kind !== "toolCall") return false;
  if (row.status === "error" || row.status === "cancelled") return false;
  const display = row.display;
  if (display?.kind !== "mcp_tool" || display.ui === undefined) return false;
  // An MCP isError does not necessarily map to a row-level error; it must be excluded first, and then the pin/latest-turns policy applied, to avoid an error card staying resident.
  if (display.ui.isError === true) return false;
  if (!resolve) return true;
  const context = resolve(row.toolCallId);
  if (!context) return true;
  if (context.disposition?.superseded) return false;
  if (context.manualPinned !== undefined) return context.manualPinned;
  if (!context.disposition) return true;
  return context.disposition.forcedInline || context.disposition.autoExpand;
}
