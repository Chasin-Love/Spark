import { isMcpToolName } from "../mcp/name.js";

const SORTED_PROVIDER_TOOL_NAMES = new Set([
  "Agent",
  "AskUserQuestion",
  "Bash",
  "CronCreate",
  "CronDelete",
  "CronList",
  "CronUpdate",
  "Edit",
  "EnterPlanMode",
  "EnterWorktree",
  "ExitPlanMode",
  "ExitWorktree",
  "Glob",
  "Grep",
  "LSP",
  "NotebookEdit",
  "Read",
  "ScheduleWakeup",
  "SendMessage",
  "Skill",
  "TaskCreate",
  "TaskGet",
  "TaskList",
  "TaskOutput",
  "TaskStop",
  "TaskUpdate",
  "TodoRead",
  "TodoWrite",
  "ToolSearch",
  "WaitForMcpServers",
  "WebFetch",
  "WebSearch",
  "Workflow",
  "Write",
]);

// Listed tools sort by name, unlisted tools follow in registration order;
// MCP tools sort by name and come last, in an order independent of server connection order.
export function orderProviderVisibleToolContracts<T extends { name: string }>(
  tools: readonly T[],
): T[] {
  const referenceTools: T[] = [];
  const localTools: T[] = [];
  const mcpTools: T[] = [];
  for (const tool of tools) {
    if (SORTED_PROVIDER_TOOL_NAMES.has(tool.name)) {
      referenceTools.push(tool);
    } else if (isMcpToolName(tool.name)) {
      mcpTools.push(tool);
    } else {
      localTools.push(tool);
    }
  }

  return [...referenceTools.sort(byName), ...localTools, ...mcpTools.sort(byName)];
}

// Fix reason: a localeCompare without locale follows the process language setting (e.g. da-DK sorts "aa" after "z"),
// so resuming the same session under a different language setting changed the tools section's bytes and invalidated the cache. Pinned to en-US, matching the order under formerly common settings.
const TOOL_NAME_SORT_LOCALE = "en-US";

function byName(left: { name: string }, right: { name: string }): number {
  return left.name.localeCompare(right.name, TOOL_NAME_SORT_LOCALE);
}
