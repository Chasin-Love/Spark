import type {
  ConversationRow,
  ConversationRowsPartition,
  ToolCallRow,
} from "@spark/shared/forge-protocol-v4";
import type { OfficialMcpToolErrorCode } from "@spark/shared";
import { memoizeByRows } from "@/v4/conversationProjectionStore.js";

/**
 * The fact that the official Server MCP was judged unavailable within this session (quota exhausted / no Coding Plan).
 *
 * The fact source is `display.unavailable` on the tool row - the CLI side fills it only for official MCP results with isError,
 * so there is no need to judge the source again here.
 */
export interface McpUnavailableNotice {
  code: OfficialMcpToolErrorCode;
  serverName: string;
  toolName: string;
  /** For dedup: the same call prompts only once, and a new failed call prompts again. */
  rowId: number;
}

function toolKeyOf(display: { serverName: string; toolName: string }): string {
  return `${display.serverName}\u0000${display.toolName}`;
}

/** The latest MCP call of each tool, ordered by position from newest to oldest. */
function latestMcpRowsPerTool(rows: readonly ConversationRow[]): ToolCallRow[] {
  const latest: ToolCallRow[] = [];
  const seenTools = new Set<string>();
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind !== "toolCall" || row.display?.kind !== "mcp_tool") continue;
    const toolKey = toolKeyOf(row.display);
    if (seenTools.has(toolKey)) continue;
    seenTools.add(toolKey);
    latest.push(row);
  }
  return latest;
}

const latestMcpRowsByRows = memoizeByRows(latestMcpRowsPerTool);

function toNotice(row: ToolCallRow): McpUnavailableNotice | null {
  const display = row.display;
  if (display?.kind !== "mcp_tool" || !display.unavailable) return null;
  return {
    code: display.unavailable.code,
    rowId: row.rowId,
    serverName: display.serverName,
    toolName: display.toolName,
  };
}

/**
 * Take the latest official MCP tool call in the window carrying an unavailable marker; the result is the same as a whole-window reverse scan over history ++ tail.
 *
 * Take the "latest" rather than the "first": in the same session it may first hit the quota and, after switching connection, hit the entitlement, and the hint must follow the most recent fact.
 * The latest success of the same tool overrides an old failure, so each tool looks only at its latest one.
 * Note rows is a window view, and after scrolling far the old marker leaves the window and the hint disappears with it - a call that just happened is certainly in the window,
 * which is an acceptable tradeoff.
 *
 * Root cause of the bug: with no unavailable marker the original implementation scanned the whole window in reverse, executed on every streaming frame, with cost growing linearly with history.
 * Now each of the two segments takes the "latest one per tool" (the history segment cached by reference): the tail segment's rows are all newer than the history segment's, so look at the tail first,
 * then at the tools in the history segment that did not appear in the tail, with an order consistent with a whole-window reverse scan.
 */
export function resolveMcpUnavailableNoticeInPartition(
  partition: ConversationRowsPartition | null,
): McpUnavailableNotice | null {
  if (!partition) return null;
  const history = latestMcpRowsByRows(partition.history);
  const tail = latestMcpRowsByRows(partition.tail);
  for (const row of tail) {
    const notice = toNotice(row);
    if (notice) return notice;
  }
  const tailTools = new Set(
    tail.flatMap((row) => (row.display?.kind === "mcp_tool" ? [toolKeyOf(row.display)] : [])),
  );
  for (const row of history) {
    if (row.display?.kind !== "mcp_tool" || tailTools.has(toolKeyOf(row.display))) continue;
    const notice = toNotice(row);
    if (notice) return notice;
  }
  return null;
}
