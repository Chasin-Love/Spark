import type { MentionCategory } from "@/mentions/mentionTypes.js";

export const PROMPT_MENTION_BASE_CLASS_NAME =
  // An inline-flex token with align-middle aligns by the parent text baseline + x-height, not to the visual center of the line box.
  // When typing body text after a token in the input box it sits about 1px lower; align-top lets a token and body text of the same line-height share the line box top as the baseline.
  "inline-flex cursor-default items-center gap-1 align-top text-ui-base leading-5 font-medium";

export function getPromptMentionVariantClassName(category: MentionCategory): string {
  if (category === "skills") {
    return "text-skill-node-foreground";
  }
  if (category === "subagents") {
    return "text-subagent-node-foreground";
  }
  if (category === "commands") {
    return "text-command-node-foreground capitalize";
  }
  if (category === "sessions") {
    return "text-session-node-foreground";
  }
  if (category === "plugins" || category === "extensions") {
    return "text-plugin-node-foreground";
  }
  if (category === "whiteboards" || category === "elements") {
    return "text-file-node-foreground";
  }
  return "text-file-node-foreground";
}
