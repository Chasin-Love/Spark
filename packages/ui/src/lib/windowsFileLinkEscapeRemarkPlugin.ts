import type { Plugin } from "unified";

interface MarkdownPoint {
  offset?: number;
}

interface MarkdownNode {
  children?: MarkdownNode[];
  position?: { end?: MarkdownPoint; start?: MarkdownPoint };
  title?: string | null;
  type: string;
  url?: string;
}

// Drive-letter absolute paths and UNC. Only a hit on these goes back to slice the original text; ordinary URLs never enter this plugin's rewrite surface.
// UNC here requires only a single leading backslash: in the source, the `\\host`'s `\\` is itself a punctuation escape,
// and only one backslash remains after parsing; requiring two would instead miss every UNC that really needs restoring.
const windowsDestinationPattern = /^(?:[a-zA-Z]:[\\/]|\\)/u;

// CommonMark: `\X` in a link destination yields X only when X is ASCII punctuation, and is otherwise kept as is.
// The four ranges are !-/, :-@, [-`, {-~, which together are exactly all of ASCII punctuation.
const punctuationEscapePattern = /\\([!-/:-@[-`{-~])/gu;

function unescapeCommonMarkPunctuation(raw: string): string {
  return raw.replace(punctuationEscapePattern, "$1");
}

/**
 * Cuts out the destination original text by node shape.
 *
 * - Inline `link` / `image`: `[label](dest)` / `![alt](dest)`, taking the fragment before the closing `)`.
 *   A Windows path does not contain `](`, so taking the last separator inside the gate is safe; this way brackets
 *   inside label/alt also do not skew the slice.
 * - `definition`: `[ref]: dest`, taking the fragment after `]:`. The URL of a reference-style link is
 *   provided by the definition, and the same escape loss holds there too, so it must be restored together.
 */
function extractRawDestination(node: MarkdownNode, slice: string): string | null {
  if (node.type === "definition") {
    const marker = slice.indexOf("]:");
    return marker < 0 ? null : slice.slice(marker + 2).trim();
  }

  if (!slice.endsWith(")")) return null;
  const marker = slice.lastIndexOf("](");
  return marker < 0 ? null : slice.slice(marker + 2, -1).trim();
}

/**
 * Retrieves from the VFile original text this node's un-unescaped destination original text.
 *
 * `[x](C:\Users\developer\.spark\a.png)` has its `\.`
 * eaten as a punctuation escape already at the remark-parse stage (`\U` `\z` `\w` survive because what follows is not punctuation), and what mdast gets
 * is `C:\Users\developer.forge\a.png`. The loss happens at parse time, and the existing rewrite plugins at the rehype stage
 * see the already-lost string and have no way to restore it, so it must be done at the remark stage.
 *
 * The slice is considered correct and the restoration unambiguous only when "the original text, unescaped by CommonMark rules, exactly equals node.url";
 * otherwise it is better to leave things as they are than to write a possibly wrong path.
 */
function recoverRawDestination(node: MarkdownNode, source: string): string | null {
  const url = node.url;
  if (typeof url !== "string" || !windowsDestinationPattern.test(url)) return null;
  // A link with a title needs quote syntax parsed to locate the end of the destination, and a wrong cut would count the quote into
  // the path; this scenario does not occur, so restoration is simply abandoned.
  if (node.title !== null && node.title !== undefined) return null;

  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (typeof start !== "number" || typeof end !== "number" || end <= start) return null;

  const raw = extractRawDestination(node, source.slice(start, end));
  // The escape rules of the angle-bracket form differ from the bare form, and it is likewise handled as not restoring.
  if (raw === null || !raw || raw.startsWith("<") || raw === url) return null;
  if (unescapeCommonMarkPunctuation(raw) !== url) return null;

  return raw;
}

export const windowsFileLinkEscapeRemarkPlugin: Plugin =
  function windowsFileLinkEscapeRemarkPlugin() {
    return (tree: unknown, file: unknown) => {
      const source = String(file ?? "");
      if (!source) return;

      const visit = (node: MarkdownNode): void => {
        if (node.type === "link" || node.type === "image" || node.type === "definition") {
          const raw = recoverRawDestination(node, source);
          if (raw !== null) node.url = raw;
        }

        node.children?.forEach(visit);
      };

      visit(tree as MarkdownNode);
    };
  };
