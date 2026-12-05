import { MCP_APPS_STRUCTURED_CONTENT_MAX_BYTES } from "@spark/shared/mcp-apps";

/** The maximum UTF-8 bytes allowed after serializing the structuredContent of `ui/message` (the same cap as tool results). */
export const PLUGIN_UI_FOLLOW_UP_STRUCTURED_MAX_BYTES = MCP_APPS_STRUCTURED_CONTENT_MAX_BYTES;

export type PluginUiFollowUpPromptResult =
  | { ok: true; prompt: string }
  | { ok: false; reason: "empty_prompt" | "structured_too_large"; bytes?: number };

/**
 * The message sent out = the plugin text as is + the JSON of structuredContent (a ```json block),
 * with no plain-text notice such as "from a plugin / untrusted"; the source goes only into message metadata (`source.kind = "pluginUi"`).
 * A structuredContent that cannot be serialized (circular reference, etc.) is handled as absent.
 */
export function buildPluginUiFollowUpPrompt(
  prompt: string,
  structuredContent: unknown,
): PluginUiFollowUpPromptResult {
  const text = prompt.trim();
  if (!text) return { ok: false, reason: "empty_prompt" };
  if (structuredContent === undefined) return { ok: true, prompt: text };
  let json: string;
  try {
    json = JSON.stringify(structuredContent, null, 2);
  } catch {
    return { ok: true, prompt: text };
  }
  if (json === undefined) return { ok: true, prompt: text };
  const bytes = new TextEncoder().encode(json).length;
  if (bytes > PLUGIN_UI_FOLLOW_UP_STRUCTURED_MAX_BYTES) {
    return { ok: false, reason: "structured_too_large", bytes };
  }
  return { ok: true, prompt: `${text}\n\n\`\`\`json\n${json}\n\`\`\`` };
}
