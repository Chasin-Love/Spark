/**
 * The public entry for Provider builtin tool wire-protocol compatibility (docs/design/v2/model/anthropic-stream-compat.md
 * "Provider builtin tool multi-round replay"). Called only by anthropic-stream-compat at the Anthropic fetch boundary.
 */
export {
  PROVIDER_BUILTIN_TOOL_SERVER_NAME,
  ProviderBuiltinToolStreamRewriter,
  rewriteProviderBuiltinToolContent,
} from "./compat.js";
export type { SseFrame } from "./compat.js";
