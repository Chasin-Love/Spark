import type { McpAppsContentBlock } from "./hostContract.js";

/** Joins the text of the content blocks into one plain text; non-text blocks are skipped. */
export function concatMcpAppsTextContent(content: readonly McpAppsContentBlock[]): string {
  return content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n");
}
