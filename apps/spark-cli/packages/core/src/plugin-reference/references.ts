// Strict canonical parsing of Plugin conversation references.
// Contract:
// - Only a Markdown link destination of the form `plugin://stable-id` is accepted, and the scheme name is case-sensitive (lowercase only).
// - stable-id must be `name@marketplace`, both segments matching [A-Za-z0-9][A-Za-z0-9._-]*, with a total length <= 256.
// - Reject query, fragment, credentials, whitespace, control characters and `%` (no implicit percent-decoding).
// - Identity comes only from the destination; the label never takes part in parsing.

const PLUGIN_REFERENCE_SCHEME = "plugin://";
// Consistent with mentionMarkdown's link syntax: the label supports \ escapes, and the destination supports <...> or a bare form.
const MARKDOWN_LINK_PATTERN =
  /\[(?:\\.|[^\\\]])*\]\((?:<((?:\\.|[^>])*?)>|((?:\\.|[^)\s])*))\)/g;
const PLUGIN_ID_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const MAX_PLUGIN_REFERENCES_PER_TURN = 8;
const MAX_PLUGIN_STABLE_ID_LENGTH = 256;

/**
 * Validate whether a candidate string is a strictly legal Plugin stable ID (`name@marketplace`).
 * This validation is used both in the parser and as a defense on the reminder output side (fail closed).
 */
export function isValidPluginStableId(candidate: string): boolean {
  if (candidate.length === 0 || candidate.length > MAX_PLUGIN_STABLE_ID_LENGTH) {
    return false;
  }
  const separatorIndex = candidate.indexOf("@");
  if (separatorIndex <= 0 || separatorIndex !== candidate.lastIndexOf("@")) {
    return false;
  }
  const name = candidate.slice(0, separatorIndex);
  const marketplace = candidate.slice(separatorIndex + 1);
  // Segment-level character-set validation is the complete safety boundary: query/fragment/credentials/whitespace/control characters/% are all outside the
  // [A-Za-z0-9._-] set and are always rejected, with no implicit percent-decoding or lenient matching.
  return PLUGIN_ID_SEGMENT_PATTERN.test(name) && PLUGIN_ID_SEGMENT_PATTERN.test(marketplace);
}

function parsePluginDestination(destination: string): string | null {
  // The scheme name is case-sensitive: neither `Plugin://` nor `PLUGIN://` is accepted.
  if (!destination.startsWith(PLUGIN_REFERENCE_SCHEME)) {
    return null;
  }
  const stableId = destination.slice(PLUGIN_REFERENCE_SCHEME.length);
  if (!isValidPluginStableId(stableId)) {
    return null;
  }
  return stableId;
}

function isPluginSchemeDestination(destination: string): boolean {
  // Only destinations that are "intended to be the plugin protocol" count toward the invalid statistics;
  // case variants (Plugin:// and so on) also count as an intent hit but fail to parse, to keep label spoofing from bypassing the statistics.
  return /^plugin:\/\//i.test(destination);
}

export interface ExtractPluginReferencesResult {
  /** References in the order of first appearance in the body, deduplicated by stable ID.*/
  references: string[];
  /** The number of references dropped for exceeding the per-turn cap (fail closed; the caller logs debug truncated).*/
  truncatedCount: number;
  /** The number of destinations that hit the plugin protocol intent but failed to parse (format-level rejection before unknown).*/
  invalidCount: number;
}

/**
 * Extract Plugin references (stable IDs) from the canonical user text.
 * Identity comes only from the link destination; the Markdown label takes no part at all.
 */
export function extractPluginReferences(input: string): ExtractPluginReferencesResult {
  const references: string[] = [];
  const seen = new Set<string>();
  let truncatedCount = 0;
  let invalidCount = 0;

  MARKDOWN_LINK_PATTERN.lastIndex = 0;
  for (const match of input.matchAll(MARKDOWN_LINK_PATTERN)) {
    const destination = match[1] ?? match[2] ?? "";
    if (!isPluginSchemeDestination(destination)) {
      continue;
    }
    const stableId = parsePluginDestination(destination);
    if (stableId === null) {
      invalidCount++;
      continue;
    }
    if (seen.has(stableId)) {
      continue;
    }
    if (references.length >= MAX_PLUGIN_REFERENCES_PER_TURN) {
      truncatedCount++;
      continue;
    }
    seen.add(stableId);
    references.push(stableId);
  }

  return { references, truncatedCount, invalidCount };
}
