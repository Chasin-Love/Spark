import { expect } from "@wdio/globals";

interface ToolBlock {
  type: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string | Array<{ type: string; text?: string }>;
  is_error?: boolean;
}
const APP_SESSION_TOOLS = [
  "ListProjects",
  "ListSessions",
  "ReadSession",
  "CreateSession",
  "ForkSession",
  "SendToSession",
  "WaitSessions",
  "InterruptSession",
  "RenameSession",
  "OpenSession",
  "SetSessionArchived",
  "SetSessionPinned",
];
export type AppControlToolEvidence = Record<
  string,
  { call: ToolBlock; result: ToolBlock; parsed: unknown }
>;

/** Keep only the calls and receipts from actual provider requests; a fixture mentioning a tool name does not count as coverage. */
export function appControlToolBlock(
  request: unknown,
  type: "tool_result" | "tool_use",
  id: string,
) {
  const messages = (request as { messages: Array<{ content: unknown }> }).messages;
  const block = messages
    .flatMap((message) => (Array.isArray(message.content) ? (message.content as ToolBlock[]) : []))
    .find(
      (item) => item?.type === type && (type === "tool_result" ? item.tool_use_id : item.id) === id,
    );
  if (!block) throw new Error(`SCT missing real ${type}: ${id}`);
  return block;
}

/**
 * The Anthropic Messages projection folds a reminder right after a tool result into the last tool_result
 * (docs: apps/spark-cli/docs/design/v2/loop/meta-user-context.md, `foldRemindersIntoToolResults`).
 * The tool's own JSON comes first and the reminder is appended as "\n\n<system-reminder>"; only this tail is stripped, the tool body is not rewritten.
 */
function stripFoldedReminders(text: string): string {
  const index = text.indexOf("\n\n<system-reminder>");
  return index < 0 ? text : text.slice(0, index);
}

export function readAppControlToolResult<T>(
  request: unknown,
  id: string,
  evidence: AppControlToolEvidence,
): T {
  const call = appControlToolBlock(request, "tool_use", id);
  const result = appControlToolBlock(request, "tool_result", id);
  const text =
    typeof result.content === "string"
      ? result.content
      : (result.content
          ?.filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("\n") ?? "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFoldedReminders(text));
  } catch {
    parsed = text;
  }
  evidence[id] = { call, result, parsed };
  // Unified tool names no longer carry the app_ prefix; only session tools registered by the App-hosted Agent are accepted.
  expect(APP_SESSION_TOOLS).toContain(call.name);
  expect(result.is_error).not.toBe(true);
  expect(typeof parsed).toBe("object");
  return parsed as T;
}
