import type { MentionItem } from "./mentionTypes.js";

const LINK_MENTION_MARKDOWN_PATTERN =
  /\[((?:\\.|[^\\\]])*)\]\((?:<((?:\\.|[^>])*?)>|((?:\\.|[^)])*))\)/g;
const INLINE_MENTION_TOKEN_PATTERN =
  /(^|\s)(\$[a-zA-Z0-9._-]+|\/[a-zA-Z0-9._-]+|@[a-zA-Z0-9._-]+|#(?:sess|session)_[a-zA-Z0-9._-]+)(?=$|\s)/g;

function escapeMarkdownLabel(label: string): string {
  return label.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
}

function escapeMarkdownDestination(destination: string): string {
  return destination.replaceAll("\\", "\\\\").replaceAll(">", "\\>");
}

function unescapeMarkdownText(text: string): string {
  let result = "";

  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\\" && index + 1 < text.length) {
      result += text[index + 1];
      index += 1;
      continue;
    }

    result += text[index];
  }

  return result;
}

function normalizeMarkdownDestination(destination: string): string {
  if (
    destination.startsWith("/") ||
    destination.startsWith("./") ||
    destination.startsWith("../") ||
    destination.startsWith("#") ||
    /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(destination)
  ) {
    return destination;
  }

  // Streamdown/rehype-harden treats a bare path like `foo/bar.ts` as a custom protocol `foo:`,
  // so a file reference in a user message would be rendered as `[blocked]`. It is uniformly completed to `./foo/bar.ts` here,
  // making it explicitly a relative-path link, which keeps Markdown semantics and also passes the security check to display normally.
  return `./${destination}`;
}

function normalizeFileMentionRelativePath(
  relativePath: string,
  kind: "file" | "directory",
): string {
  const trimmedRelativePath = relativePath.trim();
  if (kind === "directory") {
    return `${trimmedRelativePath.replace(/[\\/]+$/, "")}/`;
  }

  return trimmedRelativePath;
}

export function buildFileMentionMarkdown(
  relativePath: string,
  label: string,
  kind: "file" | "directory" = "file",
): string {
  const normalizedRelativePath = normalizeFileMentionRelativePath(relativePath, kind);
  return `[${escapeMarkdownLabel(label)}](${escapeMarkdownDestination(normalizeMarkdownDestination(normalizedRelativePath))})`;
}

export function buildSkillMentionMarkdown(label: string, skillPath?: string): string {
  if (!skillPath) {
    return `$${label}`;
  }

  return `[${escapeMarkdownLabel(`$${label}`)}](${escapeMarkdownDestination(normalizeMarkdownDestination(skillPath))})`;
}

export function buildSubagentMentionMarkdown(label: string): string {
  return `@${label}`;
}

export function buildSessionMentionMarkdown(sessionId: string, label?: string): string {
  const trimmedLabel = label?.trim();
  if (!trimmedLabel || trimmedLabel === sessionId) {
    return `#${sessionId}`;
  }
  return `[${escapeMarkdownLabel(`#${trimmedLabel}`)}](#${escapeMarkdownDestination(sessionId)})`;
}

// The canonical persistence carrier of a Plugin reference:
/**
 * A page element picked in the built-in browser's design mode: `[@name](forge-element://reference id)`.
 * The id matches the `Reference: forge-element://…` in the web element block at the end of the message, and the model uses it to map references in the body to elements.
 */
export const ELEMENT_MENTION_SCHEME = "forge-element://";

export function buildElementMentionMarkdown(label: string, referenceId: string): string {
  return `[${escapeMarkdownLabel(`@${label}`)}](${ELEMENT_MENTION_SCHEME}${escapeMarkdownDestination(referenceId)})`;
}

// `[@Label](plugin://stable-id)`. The identity is only in the destination; the label is for display only.
export function buildPluginMentionMarkdown(label: string, pluginId: string): string {
  return `[${escapeMarkdownLabel(`@${label}`)}](plugin://${escapeMarkdownDestination(pluginId)})`;
}

export function buildMentionMarkdown(
  item: Pick<MentionItem, "category" | "data" | "label" | "value">,
): string {
  if (item.category === "files") {
    return buildFileMentionMarkdown(
      item.data?.relativePath ?? item.value,
      item.label,
      item.data?.kind === "directory" ? "directory" : "file",
    );
  }
  if (item.category === "skills") {
    // Bugfix: a skill mention used to serialize to `$slug`, with no concrete skill path available in the message,
    // and later display and parsing could only degrade to a plain-text token. This is uniformly changed to `[$Label](path)`,
    // so a skill, like a file, has a stable link carrier; if historical data does not carry a path yet, it keeps falling back to the old format to avoid losing content.
    return buildSkillMentionMarkdown(item.value, item.data?.path);
  }
  if (item.category === "subagents") {
    return buildSubagentMentionMarkdown(item.value);
  }
  if (item.category === "sessions") {
    return buildSessionMentionMarkdown(item.value, item.label);
  }
  if (item.category === "plugins") {
    return buildPluginMentionMarkdown(item.label, item.data?.pluginId ?? item.value);
  }

  return `@${item.value}`;
}

export function renderMentionMarkdownAsPlainText(content: string): string {
  return content.replaceAll(LINK_MENTION_MARKDOWN_PATTERN, (_, label: string) => {
    const normalizedLabel = unescapeMarkdownText(label);
    return normalizedLabel.startsWith("@") ? normalizedLabel.slice(1) : normalizedLabel;
  });
}

type MentionTextPart =
  | { type: "text"; text: string }
  | { type: "file"; label: string; href: string }
  | { type: "directory"; label: string }
  | { type: "skill"; label: string }
  | { type: "command"; label: string }
  | { type: "subagent"; label: string }
  | { type: "session"; label: string }
  | { type: "plugin"; label: string; pluginId?: string }
  | { type: "element"; label: string };

const PLUGIN_STABLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/;

function parsePluginStableId(destination: string): string | undefined {
  if (!destination.startsWith("plugin://")) return undefined;
  const candidate = destination.slice("plugin://".length);
  return candidate.length <= 256 && PLUGIN_STABLE_ID_PATTERN.test(candidate)
    ? candidate
    : undefined;
}

/**
 * Formats a skill slug (such as code-review) into a readable title in the chat bubble (Code Review).
 * A phrase that already contains spaces is returned as is, to avoid breaking a user-defined display name.
 */
export function formatSkillMentionDisplayLabel(label: string): string {
  const t = label.trim();
  if (!t) {
    return label;
  }
  if (t.includes(" ") && !t.includes("-") && !t.includes("_")) {
    return t;
  }
  const words = t.split(/[-_]/).filter(Boolean);
  if (words.length === 0) {
    return label;
  }
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(" ");
}

function isDirectoryMentionDestination(destination: string): boolean {
  return /[\\/]$/.test(destination);
}

function parseInlineMentionTokens(segment: string): MentionTextPart[] {
  const parts: MentionTextPart[] = [];
  INLINE_MENTION_TOKEN_PATTERN.lastIndex = 0;
  let cursor = 0;

  for (const match of segment.matchAll(INLINE_MENTION_TOKEN_PATTERN)) {
    const prefix = match[1] ?? "";
    const token = match[2] ?? "";
    if (!token) {
      continue;
    }
    const matchStart = match.index ?? 0;
    const tokenStart = matchStart + prefix.length;
    if (tokenStart > cursor) {
      parts.push({
        type: "text",
        text: segment.slice(cursor, tokenStart),
      });
    }
    if (token.startsWith("$")) {
      parts.push({ type: "skill", label: token.slice(1) });
    } else if (token.startsWith("/")) {
      parts.push({ type: "command", label: token.slice(1) });
    } else if (token.startsWith("@")) {
      parts.push({ type: "subagent", label: token.slice(1) });
    } else if (token.startsWith("#")) {
      parts.push({ type: "session", label: token.slice(1) });
    } else {
      parts.push({ type: "text", text: token });
    }
    cursor = tokenStart + token.length;
  }

  if (cursor < segment.length) {
    parts.push({ type: "text", text: segment.slice(cursor) });
  }

  return parts;
}

export function parseMentionMarkdown(content: string): MentionTextPart[] {
  const parts: MentionTextPart[] = [];
  LINK_MENTION_MARKDOWN_PATTERN.lastIndex = 0;
  let cursor = 0;

  for (const match of content.matchAll(LINK_MENTION_MARKDOWN_PATTERN)) {
    const fullMatch = match[0] ?? "";
    const label = match[1] ? unescapeMarkdownText(match[1]) : "";
    const destination = match[2] ?? match[3] ?? "";
    const matchStart = match.index ?? 0;
    if (matchStart > cursor) {
      parts.push(...parseInlineMentionTokens(content.slice(cursor, matchStart)));
    }
    // An old session_ reference must continue to display as a session; judging by the single prefix sess_ would wrongly fall into the file branch.
    if (/^#(?:sess|session)_[a-zA-Z0-9._-]+$/.test(destination)) {
      parts.push({ type: "session", label: label.startsWith("#") ? label.slice(1) : label });
    } else if (destination.startsWith(ELEMENT_MENTION_SCHEME)) {
      parts.push({ type: "element", label: label.startsWith("@") ? label.slice(1) : label });
    } else if (destination.startsWith("plugin://")) {
      // A Plugin reference link must never fall into the file branch or be handled as an external link;
      // after sending, only the label used to be kept, the message layer lost the stable ID, and could only show a fixed fallback icon.
      // A valid destination identity is kept as is here for the UI to associate with the Session catalog; an invalid target still stays
      // display-only, with no label guessing, percent decode or canonical rewriting.
      const pluginId = parsePluginStableId(destination);
      parts.push({
        type: "plugin",
        label: label.startsWith("@") ? label.slice(1) : label,
        ...(pluginId ? { pluginId } : {}),
      });
    } else if (label.startsWith("$")) {
      parts.push({ type: "skill", label: label.slice(1) });
    } else if (isDirectoryMentionDestination(destination)) {
      // A directory mention used to be restored only as an ordinary file, and the message echo layer could not get folder semantics,
      // so a folder candidate would keep showing as an ordinary file icon in the bubble. The directory type is restored here by whether the link target ends with a slash.
      parts.push({ type: "directory", label: label.startsWith("@") ? label.slice(1) : label });
    } else {
      // A file reference used to discard its destination, leaving only the blue label, and the message layer could not open the real image.
      // Only Markdown punctuation escapes are restored, keeping ordinary backslashes in Windows paths.
      parts.push({
        type: "file",
        label: label.startsWith("@") ? label.slice(1) : label,
        href: destination.replace(/\\([\\()[\]<>])/g, "$1"),
      });
    }
    cursor = matchStart + fullMatch.length;
  }

  if (cursor < content.length) {
    parts.push(...parseInlineMentionTokens(content.slice(cursor)));
  }

  return parts;
}
