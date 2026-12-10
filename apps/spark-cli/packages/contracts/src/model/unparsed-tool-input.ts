// ============================================================
// The unparseable tool JSON marker
// ============================================================
// When the tool arguments a model emitted are not legal JSON, the adapter swaps them for a `{}` carrying this marker, and the executor returns
// an "unparseable JSON" error from it without executing the tool (docs/model-tool-call-validation.md "Malformed tool input JSON").
//
// Why a symbol key rather than a raw string or a field on ModelToolCall: tool_use input enters provider history and the
// persisted tool part; a string is not a legal tool_use input under some protocols, and after a cold restore it becomes
// `{ value: <string> }`, inconsistent with the live request; a symbol key never enters JSON, so history, persistence, model-io and protocol events all see
// `{}`, and the marker travels in-process with the same input object to the executor, no extra field in every call map.

/** The prefix length of the raw string shown in the error body (UTF-16 code units). */
export const UNPARSED_TOOL_INPUT_PREVIEW_LENGTH = 200;

const UNPARSED_TOOL_INPUT = Symbol.for("forge.unparsedToolInput");

export interface UnparsedToolInput {
  /** The first 200 code units of the raw string; a trailing high surrogate is dropped. */
  preview: string;
  /** The UTF-16 length of the raw string. */
  length: number;
}

export function markUnparsedToolInput(raw: string): Record<string, never> {
  const marked: Record<PropertyKey, unknown> = {};
  marked[UNPARSED_TOOL_INPUT] = {
    preview: previewOf(raw),
    length: raw.length,
  } satisfies UnparsedToolInput;
  return marked as Record<string, never>;
}

export function readUnparsedToolInput(input: unknown): UnparsedToolInput | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  return (input as Record<PropertyKey, UnparsedToolInput | undefined>)[UNPARSED_TOOL_INPUT];
}

function previewOf(raw: string): string {
  const head = raw.slice(0, UNPARSED_TOOL_INPUT_PREVIEW_LENGTH);
  const last = head.charCodeAt(head.length - 1);
  // Never cut a surrogate pair: a trailing high surrogate is dropped.
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}
