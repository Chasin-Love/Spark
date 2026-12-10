import {
  findMarkdownCodeRanges,
  overlapsAssistantTextRanges,
  type AssistantTextRange,
} from "@/lib/assistantDirectiveParser.js";
import { extractSparkFileCitationDirectives } from "@/lib/sparkFileCitation.js";

function resolveCitationFileName(path: string): string {
  const normalizedPath = path.trim().replaceAll("\\", "/");
  return normalizedPath.split("/").at(-1) ?? normalizedPath;
}

/**
 * The image syntax of `![alt](dest ...)`. dest allows `<...>` wrapping (may contain spaces) or a bare URL;
 * an optional trailing title is kept as is - only the leading `!` is removed, and the other bytes are untouched.
 */
const markdownImagePattern = /!(\[[^\]]*\]\((?:<[^>\n]*>|[^)\s]*)(?:[^)\n]*)\))/gu;

/** Image addresses that would make the visitor's browser send a request to a third party: absolute http(s) and protocol-relative `//host`. */
function isRemoteImageDestination(destination: string): boolean {
  const trimmed = destination.trim().replace(/^<|>$/gu, "");
  return /^(?:https?:)?\/\//iu.test(trimmed);
}

function readImageDestination(imageSyntax: string): string {
  // imageSyntax looks like `[alt](dest "title")`; take the part from after the first `(` to the first whitespace/end.
  const open = imageSyntax.indexOf("(");
  const inner = imageSyntax.slice(open + 1, -1);
  if (inner.startsWith("<")) return inner.slice(0, inner.indexOf(">") + 1);
  const whitespace = inner.search(/\s/u);
  return whitespace < 0 ? inner : inner.slice(0, whitespace);
}

/**
 * Downgrade remote images to ordinary links.
 *
 * The public share page (ConversationShareReadonlyTimeline) does not pass workspacePath /
 * sessionId / readAttachment, so MarkdownImage falls back to `displaySrc = resolvedSrc`
 * and renders `<img src={remote} loading="lazy">`, so any anonymous visitor automatically sends a request to the
 * third party specified by the publisher as soon as the page opens, leaking IP / UA / Referer - equivalent to a publisher-controlled tracking
 * pixel. This version of streamdown has no allowedImagePrefixes available (linkSafety is also turned off),
 * so it is stripped at the only public projection choke point: `![alt](url)` -> `[alt](url)`,
 * with no automatic request, no information lost, loading only when the visitor clicks, and taking effect immediately for old shares already published.
 * Only http(s) and protocol-relative addresses are handled: data: does not use the network, and relative paths fall on the origin itself.
 */
function degradeRemoteImages(
  markdown: string,
  protectedRanges: readonly AssistantTextRange[],
): string {
  const matches = [...markdown.matchAll(markdownImagePattern)].filter(
    (match) =>
      !overlapsAssistantTextRanges(match.index, match.index + match[0].length, protectedRanges) &&
      isRemoteImageDestination(readImageDestination(match[1]!)),
  );
  let result = markdown;
  // Replace from back to front, so that rewrites in front do not invalidate the indexes behind.
  for (const match of matches.reverse()) {
    result = `${result.slice(0, match.index)}${match[1]!}${result.slice(match.index + match[0].length)}`;
  }
  return result;
}

/**
 * The share body must not hand a local citation directive directly to MessageResponse: it would both expose paths
 * and, when workspace authority is held, be interpreted as a file operation. The public projection keeps only the uniquely matching
 * artifact display name; protocol examples inside code blocks are protected by the directive parser and kept verbatim.
 *
 * It also strips the automatic loading of remote images, see degradeRemoteImages.
 */
export function normalizeConversationShareMarkdown(
  markdown: string,
  artifactNames: ReadonlyMap<string, string> = new Map(),
): string {
  const protectedRanges = findMarkdownCodeRanges(markdown);
  const directives = extractSparkFileCitationDirectives(markdown).filter(
    (directive) => !overlapsAssistantTextRanges(directive.start, directive.end, protectedRanges),
  );

  let result = markdown;
  for (const directive of [...directives].reverse()) {
    const fileName = directive.path ? resolveCitationFileName(directive.path) : "";
    const candidates = [...artifactNames.values()].filter(
      (displayName) => displayName.trim().toLowerCase() === fileName.toLowerCase(),
    );
    const replacement = candidates.length === 1 ? candidates[0]!.trim() : "";
    result = `${result.slice(0, directive.start)}${replacement}${result.slice(directive.end)}`;
  }
  // Citation stripping only shortens the body and produces no new image syntax, but code fence ranges may shift left,
  // so the protected intervals are recomputed on the rewritten body, and then the image downgrade is done.
  return degradeRemoteImages(result, findMarkdownCodeRanges(result));
}
