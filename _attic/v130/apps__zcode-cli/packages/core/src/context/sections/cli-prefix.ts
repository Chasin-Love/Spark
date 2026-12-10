// ============================================================
// CLI Prefix Section Builder
// ============================================================

import type { ContextSection } from "../types.js";
import { estimateTokens } from "../utils.js";
import { productName } from "../branding.js";

const cliPrefixPrompt = (name: string) => `You are ${name}, an interactive agent`;

export function buildCliPrefixSection(name: string = productName()): ContextSection {
  const content = cliPrefixPrompt(name);

  return {
    name: "CLI Prefix",
    source: "cli_prefix",
    injectionTarget: "system",
    cacheHint: "stable",
    chars: content.length,
    tokens: estimateTokens(content),
    content,
    preview: content.slice(0, 100),
  };
}
