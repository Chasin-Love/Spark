// ============================================================
// Tool call -> one human-readable "target" clue
// ============================================================
// The `lastTool.target` of `node-progress` answers "where it is working": file tools give a path, Bash gives the command head,
// search tools give the pattern. It is **not the input** - the input can hold a whole patch, a stretch of base64, a full file body, while this
// event is read into the main agent context and drawn on GUI cards, so only one bounded scalar key is taken; everything else reads as "unrecognizable".
//
// Recognize by **key name**, not tool name: tool names change, and MCP tool names are not in our hands at all, while `file_path` / `command`
// and friends are the established convention of this repos tool inputs (the read/edit/write/bash/glob/grep schemas in contracts).
// Unrecognized means absent - synthesizing an "(unknown)" placeholder would only make a reader take it for a real target.

import {
  LAST_TOOL_NAME_MAX_CHARS,
  LAST_TOOL_TARGET_MAX_CHARS,
  type AskLastTool,
} from "@spark/dynamic-workflow";

/**
 * Input keys probed in priority order. The first **non-empty string** hit is the target; the path family keeps its tail (the filename is the distinguishing part),
 * the rest keep their head (the beginning of a command, pattern, url is the distinguishing part).
 */
const TARGET_KEYS: readonly { key: string; keep: "head" | "tail" }[] = [
  { key: "file_path", keep: "tail" },
  { key: "notebook_path", keep: "tail" },
  { key: "path", keep: "tail" },
  { key: "command", keep: "head" },
  { key: "pattern", keep: "head" },
  { key: "url", keep: "head" },
  { key: "query", keep: "head" },
];

/** The ellipsis marker (prefixed when keeping the tail): the reader must see the clue was truncated. */
const ELLIPSIS = "…";

/** The narrow view of one tool call: name + input. Either may be absent (old events, empty-name calls). */
export interface ToolCallSummaryInput {
  toolName?: string;
  input?: unknown;
}

/**
 * Compress one tool call into `lastTool`. Absent name means the whole thing absent - a nameless "last tool" says nothing.
 */
export function summarizeToolCall(call: ToolCallSummaryInput): AskLastTool | undefined {
  const name = typeof call.toolName === "string" ? call.toolName.trim() : "";
  if (name.length === 0) return undefined;
  const target = deriveToolTarget(call.input);
  return {
    name: name.slice(0, LAST_TOOL_NAME_MAX_CHARS),
    ...(target === undefined ? {} : { target }),
  };
}

/** Take the target clue from the input; absent when it is not an object, has no known key, or that key is not a non-empty string. */
export function deriveToolTarget(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  for (const { key, keep } of TARGET_KEYS) {
    const value = record[key];
    if (typeof value !== "string") continue;
    // A multi-line command takes only its first line with consecutive whitespace collapsed: the command head is "what is running", a whole heredoc is not.
    const flattened = value.split("\n", 1)[0]!.replace(/\s+/g, " ").trim();
    if (flattened.length === 0) continue;
    return bound(flattened, keep);
  }
  return undefined;
}

/** Truncate to {@link LAST_TOOL_TARGET_MAX_CHARS}: keep-head cuts directly; keep-tail prefixes the ellipsis, then cuts. */
function bound(text: string, keep: "head" | "tail"): string {
  if (text.length <= LAST_TOOL_TARGET_MAX_CHARS) return text;
  if (keep === "head") return text.slice(0, LAST_TOOL_TARGET_MAX_CHARS);
  return ELLIPSIS + text.slice(text.length - (LAST_TOOL_TARGET_MAX_CHARS - ELLIPSIS.length));
}
