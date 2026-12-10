import { isSessionToolName } from "@/ToolCallBlocks/session/contract.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import * as workflowToolNames from "@/lib/workflowToolNames.js";
import { isSparkCuaToolName } from "@/lib/cuaPermissionAction.js";
import { joinFilePath } from "@/lib/path.js";
import { readRawToolCallFileSummaries } from "@/ToolCallBlocks/fileSummaries.js";
import { resolveToolCallIdentity } from "@/lib/toolIdentity.js";
import type { ConversationRow, SubagentRow, ToolCallRow } from "@spark/shared/zcode-protocol-v4";
import { isShellToolCallAwaitingCommand } from "@/lib/exploreToolCall.js";
import {
  isConversationReasoningRowVisible,
  type ConversationReasoningVisibility,
} from "@/v4/conversationRowContext.js";
import type { AssistantWorkRow } from "@/v4/conversationTurnRenderUnits.js";
import { toolCallRowToLegacyNode } from "@/v4/toolCallRowAdapter.js";

export type ConversationAssistantWorkRenderItem =
  | { kind: "row"; key: string; row: AssistantWorkRow }
  | { kind: "agentToolCall"; key: string; row: ToolCallRow; subagentRow: SubagentRow };

const SUBAGENT_TOOL_NAMES = new Set(["Agent", "Task", "subagent"]);
const isToolCallRow = (row: AssistantWorkRow): row is ToolCallRow => row.kind === "toolCall";
const isAgentToolCallRow = (row: AssistantWorkRow): row is ToolCallRow =>
  isToolCallRow(row) && SUBAGENT_TOOL_NAMES.has(row.toolName);

function shouldDeferUnclassifiedShellToolCall(row: AssistantWorkRow): boolean {
  if (!isToolCallRow(row) || (row.status !== "inputStreaming" && row.status !== "running")) {
    return false;
  }
  const legacyNode = toolCallRowToLegacyNode(row);
  return isShellToolCallAwaitingCommand({
    kind: legacyNode.toolCall.kind,
    input: legacyNode.toolCall.input,
  });
}

/**
 * Agent tool rows <-> subagent rows must be paired exactly by parentToolCallId.
 *
 * The tool call rows of concurrent Agent tools in the same turn appear in model output order, but SubagentSpawned
 * events arrive in async scheduling order; the old FIFO would join one Agent's title with another's childSessionId.
 * Only for historical data lacking the new field is the unambiguous compatibility of "the single remaining pair in the same turn" kept.
 */
function pairSubagentRows(rows: readonly AssistantWorkRow[]): {
  subagentByAgentToolRowId: Map<number, SubagentRow>;
  claimedSubagentRowIds: Set<number>;
} {
  const subagentByAgentToolRowId = new Map<number, SubagentRow>();
  const claimedSubagentRowIds = new Set<number>();
  const agentToolByTurnAndCallId = new Map<string, ToolCallRow>();
  const agentToolRows: ToolCallRow[] = [];
  const subagentRows: SubagentRow[] = [];
  const legacySubagentRows: SubagentRow[] = [];

  for (const row of rows) {
    if (isAgentToolCallRow(row)) {
      agentToolRows.push(row);
      agentToolByTurnAndCallId.set(`${row.turnId}\0${row.toolCallId}`, row);
    } else if (row.kind === "subagent") {
      subagentRows.push(row);
    }
  }
  for (const row of subagentRows) {
    if (!row.parentToolCallId) {
      legacySubagentRows.push(row);
      continue;
    }
    const host = agentToolByTurnAndCallId.get(`${row.turnId}\0${row.parentToolCallId}`);
    if (host && host.turnId === row.turnId && !subagentByAgentToolRowId.has(host.rowId)) {
      subagentByAgentToolRowId.set(host.rowId, row);
      claimedSubagentRowIds.add(row.rowId);
    }
  }

  const remainingAgentToolsByTurn = new Map<string, ToolCallRow[]>();
  for (const row of agentToolRows) {
    if (subagentByAgentToolRowId.has(row.rowId)) continue;
    const turnRows = remainingAgentToolsByTurn.get(row.turnId);
    if (turnRows) {
      turnRows.push(row);
    } else {
      remainingAgentToolsByTurn.set(row.turnId, [row]);
    }
  }
  const legacySubagentsByTurn = new Map<string, SubagentRow[]>();
  for (const row of legacySubagentRows) {
    const turnRows = legacySubagentsByTurn.get(row.turnId);
    if (turnRows) {
      turnRows.push(row);
    } else {
      legacySubagentsByTurn.set(row.turnId, [row]);
    }
  }
  for (const [turnId, subagentRows] of legacySubagentsByTurn) {
    const toolRows = remainingAgentToolsByTurn.get(turnId);
    if (toolRows?.length !== 1 || subagentRows.length !== 1) continue;
    const host = toolRows[0];
    const subagent = subagentRows[0];
    if (!host || !subagent) continue;
    subagentByAgentToolRowId.set(host.rowId, subagent);
    claimedSubagentRowIds.add(subagent.rowId);
  }

  return { subagentByAgentToolRowId, claimedSubagentRowIds };
}

export function buildAssistantWorkRenderItems(
  rows: readonly AssistantWorkRow[],
  reasoningVisibility: ConversationReasoningVisibility & { messageStreamShowTodos?: boolean },
): ConversationAssistantWorkRenderItem[] {
  const visibleRows = rows.filter(
    (row) =>
      (row.kind !== "reasoning" ||
        ((row.state !== "streaming" || row.text.length > 0) &&
          isConversationReasoningRowVisible(row.rowId, reasoningVisibility))) &&
      (row.kind !== "toolCall" ||
        reasoningVisibility.messageStreamShowTodos === true ||
        resolveToolCallIdentity(toolCallRowToLegacyNode(row).toolCall).family !== "todo") &&
      !shouldDeferUnclassifiedShellToolCall(row),
  );
  const { subagentByAgentToolRowId, claimedSubagentRowIds } = pairSubagentRows(visibleRows);
  const items: ConversationAssistantWorkRenderItem[] = [];
  for (const row of visibleRows) {
    if (row.kind === "subagent" && claimedSubagentRowIds.has(row.rowId)) continue;
    const subagentRow = isToolCallRow(row) ? subagentByAgentToolRowId.get(row.rowId) : undefined;
    if (isToolCallRow(row) && subagentRow) {
      items.push({ kind: "agentToolCall", key: `agent:${row.rowId}`, row, subagentRow });
    } else {
      items.push({ kind: "row", key: `row:${row.rowId}`, row });
    }
  }
  return items;
}

type AssistantSummaryToolCategory = "explore" | "run" | "change" | "session" | null;
// When the streaming tail row updates, grouping, statistics and icons used to repeatedly adapt and classify all historical tools.
// Tool rows are immutable, so derived results are reused by object; a new row object is recomputed, and an old row released is not retained by the cache.
const summaryCategoryByRow = new WeakMap<ToolCallRow, AssistantSummaryToolCategory>();

export function getAssistantSummaryToolCategory(
  row: AssistantWorkRow,
): AssistantSummaryToolCategory {
  if (row.kind !== "toolCall" || row.status === "pendingApproval") return null;
  const cached = summaryCategoryByRow.get(row);
  if (cached !== undefined) return cached;
  const category = resolveAssistantSummaryToolCategory(row);
  summaryCategoryByRow.set(row, category);
  return category;
}

function resolveAssistantSummaryToolCategory(row: ToolCallRow): AssistantSummaryToolCategory {
  const tool = toolCallRowToLegacyNode(row).toolCall;
  // Reuse the name judgment of the dedicated renderer, to avoid a snake_case workflow being swallowed by the generic list/search classification.
  if (Object.values(workflowToolNames).some((matches) => matches(tool))) return null;
  // Session tools keep an independent category to maintain the representative icon priority, and statistics merge them into the execution count by call count.
  if (isSessionToolName(tool.toolName ?? tool.kind)) return "session";
  const family = resolveToolCallIdentity(tool).family;
  if (["file-read", "search", "web-fetch", "explore"].includes(family)) return "explore";
  if (
    family === "shell" ||
    family === "node-repl" ||
    [tool.toolName, tool.kind].some(isSparkCuaToolName)
  )
    return "run";
  if (family === "file-write") return "change";
  return null;
}

/** Body, Workflow, Subagent and uncategorized tools are boundaries; real tool relationships are not re-joined. */
export function groupConsecutiveAssistantSummaries(
  items: readonly ConversationAssistantWorkRenderItem[],
) {
  const groups: { key: string; items: ConversationAssistantWorkRenderItem[] }[] = [];
  let current: (typeof groups)[number] | undefined;
  for (const item of items) {
    const summary =
      item.kind !== "agentToolCall" &&
      (item.row.kind === "reasoning" || getAssistantSummaryToolCategory(item.row) !== null);
    if (!summary) {
      groups.push({ key: item.key, items: [item] });
      current = undefined;
      continue;
    }
    if (!current) {
      current = { key: item.key, items: [] };
      groups.push(current);
    }
    current.items.push(item);
  }
  return groups;
}

// Tool rows are immutable; in the past only the path was cached, and the file list still rebuilt the diff on every render. Both places now share the full summary cache.
const fileSummariesByRow = new WeakMap<
  ToolCallRow,
  ReturnType<typeof readRawToolCallFileSummaries>
>();
function fileSummaries(row: ToolCallRow) {
  const cached = fileSummariesByRow.get(row);
  if (cached) return cached;
  const tool = toolCallRowToLegacyNode(row).toolCall;
  const summaries = readRawToolCallFileSummaries(tool.raw, tool);
  fileSummariesByRow.set(row, summaries);
  return summaries;
}
function changedPaths(row: ToolCallRow): readonly string[] {
  // filePath is the directory display field; counting uses the original full path including the file name.
  return fileSummaries(row)
    .map((file) => file.path)
    .filter(Boolean);
}

// Path aliases used to be treated as different files; counting and the list must share a lexical dedup key, without depending on the host file system.
function summaryFilePath(path: string, workspacePath?: string): string {
  const joined = (workspacePath ? joinFilePath(workspacePath, path) : path).replace(/\\/g, "/");
  const root = joined.startsWith("//")
    ? (joined.match(/^\/\/[^/]+\/[^/]+/)?.[0] ?? "//")
    : (joined.match(/^[A-Za-z]:\//)?.[0] ?? (joined.startsWith("/") ? "/" : ""));
  const parts: string[] = [];
  for (const part of joined.slice(root.length).split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else if (part !== ".." || !root) parts.push(part);
  }
  return root + (root && !root.endsWith("/") && parts.length ? "/" : "") + parts.join("/");
}

export function formatAssistantSummaryStatistics(
  items: readonly ConversationAssistantWorkRenderItem[],
  intl: IntlInstance,
  workspacePath?: string,
  completed = false,
): string {
  let explore = 0,
    run = 0,
    unresolved = 0;
  const files = new Set<string>();
  for (const item of items) {
    const category =
      item.kind === "agentToolCall" ? null : getAssistantSummaryToolCategory(item.row);
    if (category === "explore") explore++;
    // Count tool calls, not the number of returned targets; multiple operations of the same session are also counted separately.
    if (category === "run" || category === "session") run++;
    if (category === "change" && item.row.kind === "toolCall") {
      const paths = changedPaths(item.row);
      if (!paths.length) unresolved++;
      for (const path of paths) files.add(summaryFilePath(path, workspacePath));
    }
  }
  const parts = (
    [
      ["explore", explore],
      ["run", run],
      ["change", files.size],
      ["unresolved", unresolved],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([category, count]) =>
      // The project intl only replaces placeholders and does not parse ICU; reuse the one/other keys, to avoid showing the raw template to the user.
      intl.formatMessage(
        {
          id: `chat.summaryGroup.${category}.${completed ? "completed." : ""}${count === 1 ? "one" : "other"}`,
        },
        { count },
      ),
    );
  return (
    parts.join(intl.formatMessage({ id: "chat.summaryGroup.separator" })) ||
    intl.formatMessage({ id: "chat.summaryGroup.reasoning" })
  );
}

/** The visible tail item of the whole turn decides which groups can be appended to; the display split of history/body must not be treated as an independent lifecycle. */
export function getAssistantSummaryTailRowId(
  rows: readonly ConversationRow[],
  visibility: ConversationReasoningVisibility & { messageStreamShowTodos?: boolean },
): number | undefined {
  if (rows.at(-1)?.kind === "userInput") return undefined;
  const workRows = rows.filter(
    (row): row is AssistantWorkRow => row.kind !== "turnHeader" && row.kind !== "userInput",
  );
  return buildAssistantWorkRenderItems(workRows, visibility).at(-1)?.row.rowId;
}

/** The activity summary and structural closure are derived separately; temporarily having no activity item must not be misjudged as closed. */
export function getActiveAssistantSummaryItem(
  items: readonly ConversationAssistantWorkRenderItem[],
) {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    const row = item.row;
    if (
      row.kind === "reasoning"
        ? row.state === "streaming"
        : row.kind === "toolCall" && (row.status === "inputStreaming" || row.status === "running")
    )
      return item;
  }
  return undefined;
}

/** Pick the representative icon for statistics only, without changing the tool order or the icon of the activity summary. */
export function getAssistantSummaryIconItem(items: readonly ConversationAssistantWorkRenderItem[]) {
  let selected: ConversationAssistantWorkRenderItem | undefined;
  let selectedPriority = Infinity;
  for (const item of items) {
    const category = getAssistantSummaryToolCategory(item.row);
    if (!category || item.row.kind !== "toolCall") continue;
    const tool = toolCallRowToLegacyNode(item.row).toolCall;
    const priority = [tool.toolName, tool.kind].some(isSparkCuaToolName)
      ? 0
      : resolveToolCallIdentity(tool).family === "node-repl"
        ? 1
        : category === "change"
          ? 2
          : category === "run"
            ? 3
            : 4;
    if (priority < selectedPriority) {
      selected = item;
      selectedPriority = priority;
    }
  }
  return selected;
}

/** Only a Change count can show files; thinking is not counted, and mixed tools keep the original statistics. */
export function getAssistantSummaryChangeFiles(
  items: readonly ConversationAssistantWorkRenderItem[],
  workspacePath?: string,
) {
  const files = new Map<string, ReturnType<typeof readRawToolCallFileSummaries>[number]>();
  let unresolved = 0;
  for (const item of items) {
    const category = getAssistantSummaryToolCategory(item.row);
    if (category && category !== "change") return undefined;
    if (category !== "change" || item.row.kind !== "toolCall") continue;
    const summaries = fileSummaries(item.row);
    if (!summaries.length) unresolved++;
    for (const file of summaries) {
      const path = summaryFilePath(file.path, workspacePath);
      if (!files.has(path)) files.set(path, { ...file, path });
    }
  }
  return files.size ? { files: [...files.values()], unresolved } : undefined;
}
