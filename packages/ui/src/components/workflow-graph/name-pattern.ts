import type { WorkflowCausalityGraphData } from "./types.js";

/**
 * The single render point for "the name only takes shape at runtime".
 *
 * What the analyzer gives is a shape, not a name: `` agent(`researcher${i + 1}`) `` cannot be folded into 8 concrete names (that would
 * require expanding `map`, and `xN` exists precisely to refuse expanding); only the template's two affixes are available. The projection
 * therefore carries only the two affixes, and the ellipsis is added **here** - same principle as the anonymous fallback copy (see the
 * lane-name.ts header): the projection is a memoized pure function; copy and glyphs take shape at render time, and only data lives in it.
 *
 * The ellipsis (rather than `*` or `${...}`) is deliberate: it still reads as a name and introduces no new visual vocabulary.
 */
const ELLIPSIS = "…";

/** The name shape of a lane / card; the shape comes from the protocol, not redefined here. */
export type NamePattern = NonNullable<WorkflowCausalityGraphData["lanes"][number]["namePattern"]>;

/**
 * `{head: "researcher"}` -> `researcher...`, `{tail: "-worker"}` -> `...-worker`, both -> `a...b`.
 *
 * With both affixes absent, returns undefined rather than a lone `...`: the analyzer never emits such a pattern, but `{}` passes
 * `.strict()` contract-wise, and not handling it here would leave a meaningless ellipsis on screen.
 */
export function formatNamePattern(pattern: NamePattern | undefined): string | undefined {
  if (pattern === undefined) return undefined;
  const head = pattern.head ?? "";
  const tail = pattern.tail ?? "";
  if (head === "" && tail === "") return undefined;
  return `${head}${ELLIPSIS}${tail}`;
}
