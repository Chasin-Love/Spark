import { parse } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";
import type { DesignSourcePath } from "./contract.js";

// Attribute-panel write-back to source (docs/browser-use/2026-11-03-browser-design-mode-spec.md section 5). Host-side only, never enters the page.
// Only edits the style attribute in the target element's start tag, the text of a text-only element, or one CSS variable declaration in :root; every other byte of the file is preserved.
// Returns null when not found or mismatched and the caller does not write: better no write than writing to another element.

type ParsedNode = DefaultTreeAdapterMap["node"];
type ParsedElement = DefaultTreeAdapterMap["element"];

interface SourceRange {
  start: number;
  end: number;
}

export interface SourceElementLocation {
  /** The start tag's range */
  startTag: SourceRange;
  /** The whole style attribute (`style="..."`) range and its decoded value; null when the attribute is absent */
  style: (SourceRange & { value: string }) | null;
  /** For a text-only element, the range between the start and end tags and the decoded text; null when it has children, has no end tag, or is a raw-text element */
  text: (SourceRange & { value: string }) | null;
}

/** These elements' content is not plain text; never replaced */
const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title", "noscript", "template"]);

const isElement = (node: ParsedNode): node is ParsedElement => "tagName" in node;

function elementChildren(node: ParsedNode): ParsedElement[] {
  return "childNodes" in node ? node.childNodes.filter(isElement) : [];
}

function attribute(element: ParsedElement, name: string): string | null {
  return element.attrs.find((attr) => attr.name === name)?.value ?? null;
}

/**
 * Finds the element in source along the page-given path: every level's tag matches, the parent's element-child count matches, and the last level's id / class match.
 * A sibling-count mismatch means the page script added or removed nodes, and an index hit could be another element; give up.
 */
export function locateSourceElement(
  source: string,
  path: DesignSourcePath,
): SourceElementLocation | null {
  const document = parse(source, { sourceCodeLocationInfo: true });
  const root = elementChildren(document)[0];
  if (!root || root.tagName !== "html") return null;
  let current: ParsedElement = root;
  for (const step of path.steps) {
    const children = elementChildren(current);
    const next = children[step.index];
    if (children.length !== step.siblings || !next || next.tagName !== step.tag.toLowerCase()) {
      return null;
    }
    current = next;
  }
  if (attribute(current, "id") !== path.id || attribute(current, "class") !== path.className) {
    return null;
  }
  const location = current.sourceCodeLocation;
  const startTag = location?.startTag;
  // html / head / body may omit their tags (the parser supplies them), in which case the source has no start tag to edit
  if (!location || !startTag) return null;
  const styleRange = location.attrs?.style;
  const styleValue = attribute(current, "style");
  const onlyText =
    !RAW_TEXT_TAGS.has(current.tagName) &&
    current.childNodes.every((child) => child.nodeName === "#text");
  return {
    startTag: { start: startTag.startOffset, end: startTag.endOffset },
    style:
      styleRange && styleValue !== null
        ? { start: styleRange.startOffset, end: styleRange.endOffset, value: styleValue }
        : null,
    text:
      onlyText && location.endTag
        ? {
            start: startTag.endOffset,
            end: location.endTag.startOffset,
            value: current.childNodes
              .map((child) => ("value" in child ? child.value : ""))
              .join(""),
          }
        : null,
  };
}

type StyleItem = { name: string; value: string } | { comment: string };

const IMPORTANT_RE = /!\s*important\s*$/iu;

/**
 * Panel-written properties -> the shorthands / longhands that would fight them for the same style (same list as pageRuntime's RELATED_STYLE_PROPERTIES; change both together).
 * Example: writing background-color vs background with !important; writing padding vs padding-top with !important.
 */
const RELATED_STYLE_PROPERTIES: Readonly<Record<string, readonly string[]>> = {
  "background-color": ["background"],
  "font-size": ["font"],
  "font-weight": ["font"],
  padding: ["padding-top", "padding-right", "padding-bottom", "padding-left"],
  "border-radius": [
    "border-top-left-radius",
    "border-top-right-radius",
    "border-bottom-right-radius",
    "border-bottom-left-radius",
  ],
};

/**
 * Splits style declarations on semicolons; semicolons inside parentheses or quotes (url(...;...), content: ";") don't count.
 * Semicolons and colons inside comments are not declaration separators (!3450 CR-03): comments between declarations stay verbatim as their own item, comments inside values stay in the value.
 */
function splitDeclarations(style: string): StyleItem[] {
  const items: StyleItem[] = [];
  const pushDeclaration = (part: string) => {
    const colon = part.indexOf(":");
    if (colon <= 0) return;
    const name = part.slice(0, colon).trim();
    const value = part.slice(colon + 1).trim();
    if (name && value) items.push({ name, value });
  };
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  let unclosedCommentAt: number | null = null;
  for (let index = 0; index < style.length; index += 1) {
    const char = style[index];
    if (quote) {
      if (char === quote && style[index - 1] !== "\\") quote = null;
    } else if (char === "/" && style[index + 1] === "*") {
      const close = style.indexOf("*/", index + 2);
      const commentEnd = close === -1 ? style.length : close + 2;
      // Only a comment between declarations becomes its own item; one inside a value (color: /* brand */ red) stays with that declaration.
      // An unclosed comment gets */ appended: otherwise later appended declarations would be swallowed into the comment and the page would change without the source (!3450 CR-01)
      if (depth === 0 && style.slice(start, index).trim() === "") {
        const comment = style.slice(index, commentEnd);
        items.push({ comment: close === -1 ? `${comment.trimEnd()} */` : comment });
        start = commentEnd;
      } else if (close === -1) {
        unclosedCommentAt = index;
      }
      index = commentEnd - 1;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === ";" && depth === 0) {
      pushDeclaration(style.slice(start, index));
      start = index + 1;
    }
  }
  pushDeclaration(
    unclosedCommentAt === null ? style.slice(start) : `${style.slice(start).trimEnd()} */`,
  );
  return items;
}

/** Edits a few declarations on the original style: existing ones replaced in place, missing ones appended, null values deleted; other declarations and comments keep their order */
export function mergeStyleDeclarations(
  style: string,
  changes: Readonly<Record<string, string | null>>,
): string {
  const targets = new Map(
    Object.entries(changes).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const applied = new Set<string>();
  const merged: StyleItem[] = [];
  const items = splitDeclarations(style);
  // When the winning declaration carries !important (with duplicates, the !important one wins), keep it on edit: the panel only changes values and must not silently lower priority (!3450 CR-01)
  const important = new Set(
    items.flatMap((item) =>
      "name" in item && IMPORTANT_RE.test(item.value) ? [item.name.toLowerCase()] : [],
    ),
  );
  // When a related shorthand / longhand carries !important (!3450 SG-01): the new value carries !important too and moves to the end, where the later one wins at equal priority,
  // and the page preview is set important by the same rule, keeping source and preview consistent
  const relatedImportant = new Set(
    [...targets.keys()].filter((key) =>
      (RELATED_STYLE_PROPERTIES[key] ?? []).some((related) => important.has(related)),
    ),
  );
  for (const item of items) {
    if ("comment" in item) {
      merged.push(item);
      continue;
    }
    const key = item.name.toLowerCase();
    if (!targets.has(key)) {
      merged.push(item);
      continue;
    }
    if (relatedImportant.has(key)) continue;
    // Bugfix (!3450 SG-01): a same-name declaration may appear more than once (color: red; color: blue); the later one wins.
    // The old code changed only the first and the later one still won, so the page color never changed. Now the first occurrence takes the new value and every other same-name declaration is removed.
    if (applied.has(key)) continue;
    applied.add(key);
    const next = targets.get(key);
    if (next !== null && next !== undefined) {
      const value = important.has(key) && !IMPORTANT_RE.test(next) ? `${next} !important` : next;
      merged.push({ name: item.name, value });
    }
  }
  for (const [name, value] of targets) {
    if (applied.has(name) || value === null) continue;
    const forced = relatedImportant.has(name) && !IMPORTANT_RE.test(value);
    merged.push({ name, value: forced ? `${value} !important` : value });
  }
  return merged
    .map((item) => ("comment" in item ? item.comment : `${item.name}: ${item.value};`))
    .join(" ")
    .replace(/;$/u, "");
}

const escapeAttribute = (value: string) => value.replace(/&/gu, "&amp;").replace(/"/gu, "&quot;");

/** Newlines are written as literal text newlines, never `<br>`: after write-back the element still holds only text and stays editable (!3450 SG-01) */
const escapeText = (value: string) =>
  value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");

/**
 * Edits an element: styles merge into the style attribute (removed when empty after merging), text replaces a text-only element's content.
 * Returns null when text is requested but the element isn't text-only.
 */
export function rewriteSourceElement(
  source: string,
  location: SourceElementLocation,
  edit: { styles?: Readonly<Record<string, string | null>>; text?: string },
): string | null {
  const replacements: Array<SourceRange & { content: string }> = [];
  if (edit.styles && Object.keys(edit.styles).length > 0) {
    const style = mergeStyleDeclarations(location.style?.value ?? "", edit.styles);
    const attributeText = style ? `style="${escapeAttribute(style)}"` : "";
    if (location.style) {
      // When removing the attribute, delete one preceding whitespace too, leaving no double space in the start tag
      const removeSpace = !attributeText && /\s/u.test(source[location.style.start - 1] ?? "");
      replacements.push({
        start: removeSpace ? location.style.start - 1 : location.style.start,
        end: location.style.end,
        content: attributeText,
      });
    } else if (attributeText) {
      // Inserted before the start tag's `>` / `/>`
      const { end } = location.startTag;
      const insertAt = source[end - 2] === "/" ? end - 2 : end - 1;
      replacements.push({ start: insertAt, end: insertAt, content: ` ${attributeText}` });
    }
  }
  if (edit.text !== undefined) {
    if (!location.text) return null;
    replacements.push({ ...location.text, content: escapeText(edit.text) });
  }
  // Replace back to front so earlier offsets stay valid (the text range follows the start tag)
  let result = source;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    result =
      result.slice(0, replacement.start) + replacement.content + result.slice(replacement.end);
  }
  return result;
}

/** Comments are swapped for equal-length whitespace: positions don't move, and a `--x: 1` inside a comment is never read as a declaration */
const blankComments = (css: string) =>
  css.replace(/\/\*[\s\S]*?\*\//gu, (comment) => comment.replace(/[^\n]/gu, " "));

const ROOT_SELECTORS = new Set([":root", "html"]);

/**
 * Finds this variable's declaration value range (excluding `!important` and surrounding whitespace) in `<style>`'s `:root` / `html` rules.
 * Returns null when missing, or when the source declares it more than once (media queries, theme switching): no way to know which to change.
 */
export function locateSourceCssVariable(source: string, name: string): SourceRange | null {
  const document = parse(source, { sourceCodeLocationInfo: true });
  const found: SourceRange[] = [];
  const declaration = new RegExp(
    `(?:^|[;{\\s])${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*:([^;}]*)`,
    "gu",
  );
  const visit = (node: ParsedNode) => {
    if (isElement(node) && node.tagName === "style") {
      const text = node.childNodes[0];
      const location = text?.sourceCodeLocation;
      if (text && text.nodeName === "#text" && location) {
        const css = blankComments(source.slice(location.startOffset, location.endOffset));
        for (const rule of css.matchAll(/([^{}]*)\{([^{}]*)\}/gu)) {
          const selectors = (rule[1] ?? "").split(",").map((part) => part.trim());
          const body = rule[2] ?? "";
          const bodyStart = location.startOffset + (rule.index ?? 0) + (rule[1] ?? "").length + 1;
          for (const match of body.matchAll(declaration)) {
            const raw = match[1] ?? "";
            const value = raw.replace(/\s*!important\s*$/iu, "");
            const leading = value.length - value.trimStart().length;
            const valueStart =
              bodyStart + (match.index ?? 0) + match[0].length - raw.length + leading;
            const record = { start: valueStart, end: valueStart + value.trim().length };
            // A same-name declaration outside :root / html rules counts too: editing the :root one might leave the page showing the other
            found.push(
              selectors.every((selector) => ROOT_SELECTORS.has(selector))
                ? record
                : { start: -1, end: -1 },
            );
          }
        }
      }
    }
    for (const child of "childNodes" in node ? node.childNodes : []) visit(child);
    if (isElement(node) && "content" in node) visit(node.content);
  };
  visit(document);
  const only = found.length === 1 ? found[0] : undefined;
  return only && only.start >= 0 ? only : null;
}

export function rewriteSourceCssVariable(
  source: string,
  name: string,
  value: string,
): string | null {
  const range = locateSourceCssVariable(source, name);
  if (!range) return null;
  return source.slice(0, range.start) + value + source.slice(range.end);
}
