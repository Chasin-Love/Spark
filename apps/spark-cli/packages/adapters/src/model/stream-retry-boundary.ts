import type { ModelStreamEvent } from "@spark/contracts";

// Note: these events are buffered, not yielded, until a committed stream boundary appears.
// If a network reset happens first, the partial tool-input attempt can be discarded.
// A non-empty reasoning_delta is the first user-perceived output token and must not wait for a text or tool boundary to be released.
const RETRY_SAFE_PRELUDE_STREAM_EVENT_TYPES = new Set<ModelStreamEvent["type"]>([
  "start",
  "text_start",
  "text_end",
  "reasoning_start",
  "reasoning_end",
  "tool_input_start",
  "tool_input_delta",
  "tool_input_end",
]);

export function isRetrySafePreludeStreamEvent(event: ModelStreamEvent): boolean {
  // The SDK turns a pure signature into an empty reasoning_delta; treating it as output would stop adapter retry,
  // and with no text and no complete tool call core cannot recover either. Empty deltas are staged with the prelude and released in original signature order on success.
  if (event.type === "reasoning_delta" || event.type === "text_delta") {
    return event.text.length === 0;
  }
  return RETRY_SAFE_PRELUDE_STREAM_EVENT_TYPES.has(event.type);
}
