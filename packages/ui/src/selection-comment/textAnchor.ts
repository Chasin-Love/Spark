import type { ConversationSelectionTextAnchor } from "@/lib/conversationSelectionReference.js";

/**
 * Selection text anchor: records a DOM Range as "source row -> which selectable region -> character offset",
 * and later (after virtual scroll unmounts and remounts, streaming appends, or page reflow) restores it to a Range to draw the marks.
 *
 * No DOM references are stored and no full-text search is used: the same sentence may appear several times in an answer, and only the offset can point to the one the user really selected.
 * Restoring must validate the text, and if validation fails the mark is abandoned: better to draw too few than to draw in the wrong place.
 */

export const SELECTABLE_REGION_SELECTOR = "[data-conversation-selectable]";

function textNodesOf(region: Element): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

/** Whitespace in the selected text (Selection.toString adds newlines between blocks) does not take part in the comparison. */
export function normalizeSelectionText(text: string): string {
  return text.replace(/\s+/g, "");
}

function offsetWithin(region: Element, container: Node, offset: number): number | null {
  // An endpoint landing on an element node is equivalent to "before the offset-th child of that element": converted into the length of all text before it.
  const probe = document.createRange();
  probe.selectNodeContents(region);
  try {
    probe.setEnd(container, offset);
  } catch {
    return null;
  }
  return probe.toString().length;
}

/** Records the text anchor for a just-created reference; returns null when the selection is not inside a single selectable region. */
export function describeSelectionTextAnchor(
  range: Range,
  rowElement: HTMLElement,
): ConversationSelectionTextAnchor | null {
  const regions = Array.from(rowElement.querySelectorAll(SELECTABLE_REGION_SELECTOR));
  const startElement =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  const region = startElement?.closest(SELECTABLE_REGION_SELECTOR);
  if (!region || !region.contains(range.endContainer)) return null;
  const regionIndex = regions.indexOf(region);
  if (regionIndex < 0) return null;
  const start = offsetWithin(region, range.startContainer, range.startOffset);
  const end = offsetWithin(region, range.endContainer, range.endOffset);
  if (start === null || end === null || end <= start) return null;
  return { regionIndex, start, end, rangeText: normalizeSelectionText(range.toString()) };
}

/** Restores the anchor; returns null when the row is not mounted, the content changed or the text does not match. */
export function resolveSelectionTextAnchor(
  rowElement: HTMLElement,
  anchor: ConversationSelectionTextAnchor,
  expectedText: string,
): Range | null {
  const region = rowElement.querySelectorAll(SELECTABLE_REGION_SELECTOR)[anchor.regionIndex];
  if (!region) return null;
  let cursor = 0;
  let startNode: { node: Text; offset: number } | null = null;
  let endNode: { node: Text; offset: number } | null = null;
  for (const node of textNodesOf(region)) {
    const length = node.data.length;
    if (!startNode && anchor.start < cursor + length) {
      startNode = { node, offset: anchor.start - cursor };
    }
    if (anchor.end <= cursor + length) {
      endNode = { node, offset: anchor.end - cursor };
      break;
    }
    cursor += length;
  }
  if (!startNode || !endNode) return null;
  const range = document.createRange();
  try {
    range.setStart(startNode.node, startNode.offset);
    range.setEnd(endNode.node, endNode.offset);
  } catch {
    return null;
  }
  const expected = anchor.rangeText ?? normalizeSelectionText(expectedText);
  return normalizeSelectionText(range.toString()) === expected ? range : null;
}

export interface SelectionLineRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The root node of a formula rendered by KaTeX. */
const FORMULA_SELECTOR = ".katex";
/** The host element of the code block body (the content is in an open Shadow DOM) and the code lines inside it. */
export const CODE_BLOCK_HOST_SELECTOR = "diffs-container";
const CODE_LINE_SELECTOR = "[data-line]";

/** The code block hosts crossed by the selection, in document order. Selection endpoints cannot enter the Shadow DOM, so any intersection means the whole block is selected. */
function selectedCodeBlocks(range: Range): Element[] {
  const root =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (!root) return [];
  return Array.from(root.querySelectorAll(CODE_BLOCK_HOST_SELECTOR)).filter(
    (host) => host.shadowRoot && range.intersectsNode(host),
  );
}

/**
 * A digest of the current content of the code blocks crossed by the selection. The code body is in a Shadow DOM, and when it changes (highlighting finishes asynchronously, output still streaming)
 * the selection text and endpoints given by the browser do not change, so when caching the original selection text it must be included as an invalidation condition.
 */
export function selectionCodeSignature(range: Range): string {
  return selectedCodeBlocks(range)
    .map((host) => {
      const lines = host.shadowRoot?.querySelectorAll(CODE_LINE_SELECTOR) ?? [];
      let length = 0;
      for (const line of lines) length += line.textContent?.length ?? 0;
      return `${lines.length}:${length}`;
    })
    .join("|");
}

/** Non-whitespace characters, counted by code point (math italic letters in formulas are surrogate pairs, and counting by UTF-16 length would overcount). */
function visibleChars(text: string): string[] {
  return Array.from(text).filter((char) => !/\s/.test(char));
}

function fencedCode(code: string): string {
  return `\`\`\`\n${code}\n\`\`\``;
}

/** A segment of the selection text: ordinary text is kept character by character; a formula is replaced as a whole by TeX; a code block is inserted between two segments of text. */
type SelectionPiece =
  | { kind: "text"; count: number; spaceBefore: boolean; newBlock: boolean }
  | {
      kind: "formula";
      count: number;
      tex: string;
      display: boolean;
      /** Whether this segment in the original text is preceded by whitespace and whether it starts a new block; the whitespace around a formula follows the original text. */
      spaceBefore: boolean;
      newBlock: boolean;
    }
  | { kind: "code"; code: string };

/** The nearest non-inline ancestor (paragraph, list item, table cell). */
function blockAncestor(element: Element): Element {
  let block = element;
  while (block.parentElement && getComputedStyle(block).display.startsWith("inline")) {
    block = block.parentElement;
  }
  return block;
}

/**
 * Split the selection into segments in document order, and count how many non-whitespace characters each segment takes in the browser's selection text.
 * Only text nodes that are actually rendered and selectable are counted - the browser's selection text contains only those too.
 */
function describeSelectionPieces(range: Range): SelectionPiece[] {
  const root =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (!root) return [];
  const pieces: SelectionPiece[] = [];
  const formulaPieces = new Map<Element, Extract<SelectionPiece, { kind: "formula" }>>();
  const probe = document.createRange();
  // A code block host sits between text nodes; in document order it is inserted before the first text node after it.
  const hosts = selectedCodeBlocks(range);
  const flushCodeBefore = (node: Node | null) => {
    while (hosts.length > 0) {
      const host = hosts[0]!;
      if (node && !(host.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
      hosts.shift();
      const code = Array.from(host.shadowRoot?.querySelectorAll(CODE_LINE_SELECTOR) ?? [])
        .map((line) => (line.textContent ?? "").replace(/\n$/, ""))
        .join("\n");
      if (code.trim()) pieces.push({ kind: "code", code });
    }
  };
  // Whether the previous segment of text ends with whitespace and which block it falls in: used to restore the spaces and paragraph breaks around a formula.
  let trailingSpace = false;
  let lastBlock: Element | null = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  // Walk only the text nodes covered by the selection: start from the selection start and stop once past the end, without traversing the whole message.
  walker.currentNode = range.startContainer;
  const first = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer : null;
  for (let node = first ?? walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (range.comparePoint(text, 0) > 0) break;
    if (!range.intersectsNode(text) || !text.parentElement) continue;
    flushCodeBefore(text);
    if (getComputedStyle(text.parentElement).userSelect === "none") continue;
    const from = text === range.startContainer ? range.startOffset : 0;
    const to = text === range.endContainer ? range.endOffset : text.data.length;
    const slice = text.data.slice(from, to);
    const count = visibleChars(slice).length;
    if (count === 0) {
      if (slice.length > 0) trailingSpace = true;
      continue;
    }
    // display:none nodes (the annotation in a formula that holds the TeX source) are not in the selection text.
    probe.selectNodeContents(text);
    if (probe.getClientRects().length === 0) continue;
    const formula = text.parentElement.closest(FORMULA_SELECTOR);
    const tex = formula?.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    if (formula && tex?.trim()) {
      let piece = formulaPieces.get(formula);
      if (!piece) {
        const block = blockAncestor(formula.parentElement ?? formula);
        piece = {
          kind: "formula",
          count: 0,
          tex: tex.trim(),
          display: formula.closest(".katex-display") !== null,
          spaceBefore: trailingSpace,
          newBlock: block !== lastBlock,
        };
        lastBlock = block;
        formulaPieces.set(formula, piece);
        pieces.push(piece);
      }
      piece.count += count;
      trailingSpace = false;
      continue;
    }
    const block = blockAncestor(text.parentElement);
    const last = pieces[pieces.length - 1];
    if (last?.kind === "text" && block === lastBlock) {
      last.count += count;
    } else {
      pieces.push({
        kind: "text",
        count,
        spaceBefore: trailingSpace || /^\s/.test(slice),
        newBlock: block !== lastBlock,
      });
    }
    lastBlock = block;
    trailingSpace = /\s$/.test(slice);
  }
  flushCodeBefore(null);
  return pieces;
}

/**
 * The original text corresponding to the selection, sent to the model. It is based on the selection text given by the browser, with two corrections:
 *
 * - Code blocks: the body is rendered in a Shadow DOM, which Selection.toString() does not include. When the user drags from above a code block to
 *   below it, the reference would contain no code. Here the crossed code blocks are added, as fenced code blocks, at the position where they sit.
 * - Formulas: the browser gives visually hidden MathML and rendered-layer characters, one character per line, which the model cannot read.
 *   Here they are replaced as a whole by the formula's TeX source (inline $…$, display $$…$$).
 *
 * The approach is to split the selection into segments and count the non-whitespace characters of each, then consume the selection text character by character. This assumes the character counts on both sides
 * agree; when they do not (an unknown render form) no replacement is done and the code blocks are only appended at the end, so content is not lost and nothing is inserted in the wrong place.
 */
export function readSelectionText(selection: Selection, range: Range): string {
  const text = selection.toString();
  // The vast majority of selections contain neither code blocks nor formulas: rule them out first with a cheap query, without per-node counting.
  const root =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (!root) return text;
  const hasFormula =
    root.closest(FORMULA_SELECTOR) !== null ||
    Array.from(root.querySelectorAll(FORMULA_SELECTOR)).some((formula) =>
      range.intersectsNode(formula),
    );
  if (!hasFormula && selectedCodeBlocks(range).length === 0) return text;
  const pieces = describeSelectionPieces(range);
  if (!pieces.some((piece) => piece.kind !== "text")) return text;
  const chars = Array.from(text);
  const expected = pieces.reduce(
    (sum, piece) => sum + (piece.kind === "code" ? 0 : piece.count),
    0,
  );
  if (expected !== chars.filter((char) => !/\s/.test(char)).length) {
    const blocks = pieces.flatMap((piece) =>
      piece.kind === "code" ? [fencedCode(piece.code)] : [],
    );
    return [text.trimEnd(), ...blocks].join("\n\n");
  }
  // Cause: the code body used to be joined into output, and then "three or more newlines collapsed to two" was applied to the whole result. The
  // consecutive blank lines in the code (such as in a template string) were also squashed, so the code the model got differed from what the user selected.
  // Now the code body forms its own segment and is kept as is, and newline tidying applies only to the body text.
  const chunks: string[] = [];
  let output = "";
  const flushProse = () => {
    const prose = output.replace(/\n{3,}/g, "\n\n").trim();
    if (prose) chunks.push(prose);
    output = "";
  };
  let index = 0;
  /** Consume the next count non-whitespace characters in the selection text (together with the whitespace between them), and return this segment of original text. */
  const take = (count: number): string => {
    const start = index;
    let remaining = count;
    while (remaining > 0 && index < chars.length) {
      if (!/\s/.test(chars[index]!)) remaining -= 1;
      index += 1;
    }
    return chars.slice(start, index).join("");
  };
  /** The whitespace between segments. */
  const takeGap = (): string => {
    const start = index;
    while (index < chars.length && /\s/.test(chars[index]!)) index += 1;
    return chars.slice(start, index).join("");
  };
  // The internal layout of a formula leaves newlines and spaces in the selection text, which are not part of the original. The whitespace on both sides of formulas and code blocks
  // is rebuilt from the original: within the same block check whether the original had a space, when starting a new block keep the paragraph break, and display formulas and code blocks bring their own blank lines.
  // previous records what the previous segment was: the gap after text is kept as is, and the rest must be rebuilt.
  let previous: "start" | "text" | "inline" | "block" = "start";
  /** The separator when starting a new block: reuse the number of newlines the browser gives (one between list items, two between paragraphs). */
  const blockBreak = (gap: string): string => {
    const newlines = gap.split("\n").length - 1;
    return "\n".repeat(Math.min(Math.max(newlines, 1), 2));
  };
  for (const piece of pieces) {
    const gap = takeGap();
    if (piece.kind === "text") {
      if (previous === "inline") {
        output += piece.newBlock ? blockBreak(gap) : piece.spaceBefore ? " " : "";
      } else if (previous === "text") {
        output += gap;
      }
      output += take(piece.count);
      previous = "text";
    } else if (piece.kind === "formula") {
      take(piece.count);
      if (piece.display) {
        output = `${output.trimEnd()}\n\n$$${piece.tex}$$\n\n`;
        previous = "block";
      } else {
        const separator =
          previous === "start" || previous === "block"
            ? ""
            : piece.newBlock
              ? blockBreak(gap)
              : piece.spaceBefore
                ? " "
                : "";
        output = `${previous === "block" ? output : output.trimEnd()}${separator}$${piece.tex}$`;
        previous = "inline";
      }
    } else {
      flushProse();
      chunks.push(fencedCode(piece.code));
      previous = "block";
    }
  }
  flushProse();
  return chunks.join("\n\n");
}

/**
 * The text rectangles of the Range on each line, sorted top to bottom.
 *
 * Cause: Range.getClientRects() additionally returns the border box for an element that is selected as a whole. It used to filter by
 * "not taller than 1.8 times the shortest rectangle", and the border box of a single-line paragraph is about as tall as a text line, so it could not be filtered out,
 * and an annotation spanning several paragraphs would get an extra underline that fills the whole line and sits lower.
 * Changed to take only the rectangles of the text nodes themselves within the selection: element boxes do not appear, and there is no need to guess by height.
 */
export function getSelectionLineRects(range: Range): SelectionLineRect[] {
  const root =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (!root) return [];
  // Each text rectangle records the block-level container it is in (paragraph, list item, table cell).
  const rects: (SelectionLineRect & { block: Element })[] = [];
  const blocks = new Map<Element, Element>();
  const blockOf = (element: Element): Element => {
    let block = blocks.get(element);
    if (!block) {
      block = element;
      while (block.parentElement && getComputedStyle(block).display.startsWith("inline")) {
        block = block.parentElement;
      }
      blocks.set(element, block);
    }
    return block;
  };
  const formulas = new Set<Element>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const part = document.createRange();
  // Walk from the selection start to the selection end: this is recomputed every frame during streaming output, so it cannot traverse all the text nodes of the whole message each time.
  walker.currentNode = range.startContainer;
  const first = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer : null;
  for (let node = first ?? walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (range.comparePoint(text, 0) > 0) break;
    if (!range.intersectsNode(text) || !text.parentElement) continue;
    // UI text caught in the middle of the selection (table toolbar, code block language label) is not selectable and is not part of the annotated original text.
    if (getComputedStyle(text.parentElement).userSelect === "none") continue;
    // A math formula counts as one rectangle as a whole. Inside a formula every character, subscript/superscript and fraction bar is a separately positioned small box,
    // and it also carries a visually hidden MathML; taking rectangles per text node would draw one formula as dozens of broken lines at different heights.
    const formula = text.parentElement.closest(FORMULA_SELECTOR);
    if (formula) {
      if (formulas.has(formula)) continue;
      formulas.add(formula);
      // The outer box of a display formula fills the whole line; the union of the formula's content parts (.base) is the formula's own width.
      const parts = Array.from(formula.querySelectorAll(".base"), (base) =>
        base.getBoundingClientRect(),
      ).filter((rect) => rect.width > 0.5 && rect.height > 0.5);
      const boxes = parts.length > 0 ? parts : [formula.getBoundingClientRect()];
      const box = {
        left: Math.min(...boxes.map((rect) => rect.left)),
        right: Math.max(...boxes.map((rect) => rect.right)),
        top: Math.min(...boxes.map((rect) => rect.top)),
        bottom: Math.max(...boxes.map((rect) => rect.bottom)),
      };
      if (box.right - box.left > 0.5 && box.bottom - box.top > 0.5) {
        rects.push({ ...box, block: blockOf(formula.parentElement ?? formula) });
      }
      continue;
    }
    part.setStart(text, text === range.startContainer ? range.startOffset : 0);
    part.setEnd(text, text === range.endContainer ? range.endOffset : text.data.length);
    const block = blockOf(text.parentElement);
    for (const rect of part.getClientRects()) {
      if (rect.width > 0.5 && rect.height > 0.5) {
        rects.push({
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          block,
        });
      }
    }
  }
  // A code block fully crossed by the selection: the body is in a Shadow DOM that the traversal above cannot enter, so it is added line by line here.
  // Each line's text rectangle is clipped to the visible range of the code block (code blocks scroll horizontally, and the overflow is not drawn).
  for (const host of selectedCodeBlocks(range)) {
    const clip = (host.parentElement ?? host).getBoundingClientRect();
    for (const line of host.shadowRoot?.querySelectorAll(CODE_LINE_SELECTOR) ?? []) {
      part.selectNodeContents(line);
      for (const rect of part.getClientRects()) {
        const left = Math.max(rect.left, clip.left);
        const right = Math.min(rect.right, clip.right);
        if (
          right - left > 0.5 &&
          rect.height > 0.5 &&
          rect.bottom > clip.top &&
          rect.top < clip.bottom
        ) {
          rects.push({ left, right, top: rect.top, bottom: rect.bottom, block: line });
        }
      }
    }
  }
  // The same visual line in the same block is merged into one line. Bold, links and inline code are each separate text nodes, and inline code
  // also has padding on both sides and a smaller font size: drawing a line per rectangle would break on both sides of inline code, and the line heights would not align.
  // The selection is continuous, so everything from leftmost to rightmost in the same line of the same block belongs to the selection, and the union can be taken directly.
  // A vertical overlap of more than half of the shorter one counts as the same line; different blocks (such as two table cells on the same line) are not merged.
  const lines: (SelectionLineRect & { block: Element })[] = [];
  for (const rect of rects) {
    const line = lines.find((candidate) => {
      if (candidate.block !== rect.block) return false;
      const overlap = Math.min(candidate.bottom, rect.bottom) - Math.max(candidate.top, rect.top);
      return overlap > Math.min(candidate.bottom - candidate.top, rect.bottom - rect.top) / 2;
    });
    if (line) {
      line.left = Math.min(line.left, rect.left);
      line.right = Math.max(line.right, rect.right);
      line.top = Math.min(line.top, rect.top);
      line.bottom = Math.max(line.bottom, rect.bottom);
    } else {
      lines.push({ ...rect });
    }
  }
  // When a list item is selected from its start, the underline extends left to include the number/bullet. The number is a browser-generated marker with no text node,
  // so drawing only the text would leave a missing piece at the start of every list item. Only lists whose marker sits inside the line are handled (the first-line text is further right
  // than the list item content area); for lists whose marker is outside the content area, the first-line left edge is already the content area's left edge, and the result is unchanged.
  const firstLineOfItem = new Map<Element, SelectionLineRect>();
  for (const line of lines) {
    const item = line.block.closest("li");
    if (!item || !range.isPointInRange(item, 0)) continue;
    const current = firstLineOfItem.get(item);
    if (!current || line.top < current.top) firstLineOfItem.set(item, line);
  }
  for (const [item, line] of firstLineOfItem) {
    const style = getComputedStyle(item);
    const contentLeft =
      item.getBoundingClientRect().left +
      Number.parseFloat(style.borderLeftWidth) +
      Number.parseFloat(style.paddingLeft);
    line.left = Math.min(line.left, contentLeft);
  }
  return lines
    .map(({ left, right, top, bottom }) => ({ left, right, top, bottom }))
    .sort((a, b) => a.top - b.top || a.left - b.left);
}
