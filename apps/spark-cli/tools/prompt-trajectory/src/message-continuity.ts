import { isDeepStrictEqual } from "node:util";
import { toolSearchComparisonMessages } from "./tool-search-comparison.js";
import type { JsonObject, OpenAiMessage, TrajectoryDerivationOptions } from "./types.js";

export function isAppendOnly(
  previous: readonly OpenAiMessage[],
  next: readonly OpenAiMessage[],
  options: TrajectoryDerivationOptions = {},
): boolean {
  if (options.ignoreToolSearchChanges) {
    previous = toolSearchComparisonMessages(previous);
    next = toolSearchComparisonMessages(next);
  }
  if (next.length < previous.length) return false;
  return previous.every(
    (message, index) =>
      isTrajectoryMessageEqual(message, next[index]) ||
      (index === previous.length - 1 && isUserContentAppend(message, next[index])),
  );
}

export function completeAssistantMessage(
  summary: OpenAiMessage,
  previous: readonly OpenAiMessage[],
  next: unknown,
  options: TrajectoryDerivationOptions,
): OpenAiMessage {
  if (!Array.isArray(next) || !next.every(isMessage)) return summary;
  const before = options.ignoreToolSearchChanges
    ? toolSearchComparisonMessages(previous)
    : previous;
  const after = options.ignoreToolSearchChanges ? toolSearchComparisonMessages(next) : next;
  if (!isAppendOnly(before, after)) return summary;
  const recorded = after[before.length];
  if (recorded?.role !== "assistant" || !Array.isArray(recorded.content)) return summary;
  // The response summary has no thinking/signature; the notice filter may change indexes, so the reply must be located in the same comparison view.
  // The summary text is all text blocks concatenated directly and placed before tools; in the request each text block is separate, so fold them the same way before comparing.
  const comparable = {
    ...recorded,
    content: foldTextBlocksFirst(
      recorded.content.filter((block: unknown) => {
        if (!block || typeof block !== "object") return true;
        const { type } = block as JsonObject;
        return type !== "thinking" && type !== "redacted_thinking";
      }),
      summaryText(summary),
    ),
  };
  return isTrajectoryMessageEqual(summary, comparable) ? structuredClone(recorded) : summary;
}

function isTextBlock(block: unknown): block is { text: string } {
  return !!block && typeof block === "object" && (block as JsonObject).type === "text";
}

function summaryText(summary: OpenAiMessage): string {
  return Array.isArray(summary.content) ? (summary.content.find(isTextBlock)?.text ?? "") : "";
}

function foldTextBlocksFirst(content: unknown[], summary: string): unknown[] {
  const texts = content.filter(isTextBlock).map((block) => block.text);
  // Request rules drop whitespace-only text blocks (docs/design/v2/model/assistant-block-order.md, "whitespace filtering"),
  // while the summary still contains that whitespace. When the request's text blocks appear in order in the summary and differ only by whitespace, compare by the summary text.
  const text = droppedOnlyWhitespace(summary, texts) ? summary : texts.join("");
  return [
    ...(text.length > 0 ? [{ type: "text", text }] : []),
    ...content.filter((block) => !isTextBlock(block)),
  ];
}

function droppedOnlyWhitespace(summary: string, texts: readonly string[]): boolean {
  let cursor = 0;
  for (const text of texts) {
    const index = summary.indexOf(text, cursor);
    if (index < 0 || summary.slice(cursor, index).trim() !== "") return false;
    cursor = index + text.length;
  }
  return summary.slice(cursor).trim() === "";
}

function isMessage(value: unknown): value is OpenAiMessage {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as JsonObject).role === "string"
  );
}

function isUserContentAppend(previous: OpenAiMessage, next: OpenAiMessage): boolean {
  if (previous.role !== "user" || next.role !== "user") return false;
  const { content: before, ...previousFields } = previous;
  const { content: after, ...nextFields } = next;
  if (!Array.isArray(before) || !Array.isArray(after) || after.length <= before.length)
    return false;
  // Merging adjacent user messages extends the last message; only appends that keep the old blocks as-is are accepted, so history rewrites are not hidden.
  return (
    isTrajectoryMessageEqual(previousFields, nextFields) &&
    isDeepStrictEqual(removeCacheControl(before), removeCacheControl(after.slice(0, before.length)))
  );
}

export function isTrajectoryMessageEqual(previous: OpenAiMessage, next: OpenAiMessage): boolean {
  // Anthropic cache markers drift; ignore them only when comparing, and the output still keeps the raw values of the latest request.
  return isDeepStrictEqual(removeCacheControl(previous), removeCacheControl(next));
}

function removeCacheControl(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(removeCacheControl);
  const result: JsonObject = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    if (key !== "cache_control") result[key] = removeCacheControl(nestedValue);
  }
  return result;
}
