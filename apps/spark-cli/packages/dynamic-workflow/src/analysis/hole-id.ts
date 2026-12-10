/**
 * Hole site ids (the Hole sites section of docs/analysis.md "Sites"): `hole#<8 hex digits>`, keyed by the hole
 * **name** (FNV-1a 32-bit, by Unicode code point, the name trimmed first), independent of nesting depth.
 *
 * Why not a position counter: a completion inserts code mid-script, and any position-numbered scheme would renumber holes after the insertion point,
 * while journal keys, ask specs, and the site phase table all rely on ids surviving completion. Why no longer an outer-id prefix
 * (the pre-2026-09-28 `hole#1/hole#1/ask#1`): each nesting layer adds 7 characters, and relay-style completion (each step leaving
 * another hole at the end) hits the 64-char id ceiling of the protocol in eight or nine steps - and that ceiling is right, because protocol payloads must
 * be bounded. Names are unique across a valid script (9012), so a name key is stable across completions and does not grow with depth. Two
 * different names colliding on one hash are reported by 9012 (32 bits, at most tens of holes per script, probability about 1e-7), never guessed.
 *
 * Sites inside the function body still carry the `<holeId>/` prefix (`hole#a91f3c07/ask#1`), but only **one layer**: a hole left inside
 * the body is itself again `hole#<hash>`, and sites inside its body carry its own prefix. The nesting relation is no longer written in the id, but on the site
 * table as the `fill` field (HoleSite.fill: the hole enclosing it).
 */

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** The hex digit count in a hole id; the protocol-side id ceiling (64) is unrelated, here just keeping ids short and fixed. */
export const HOLE_ID_HEX_LENGTH = 8;

/** The shape of a hole site id. The UI and the stability recheck recognize "this id is a hole" by it. */
export const HOLE_SITE_ID_PATTERN = /^hole#[0-9a-f]{8}$/u;

/** Mints the site id from the hole name. The name is trimmed first (uniqueness is also compared post-trim). */
export function holeSiteId(name: string): string {
  let hash = FNV_OFFSET;
  for (const char of name.trim()) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return `hole#${hash.toString(16).padStart(HOLE_ID_HEX_LENGTH, "0")}`;
}

export function isHoleSiteId(id: string): boolean {
  return HOLE_SITE_ID_PATTERN.test(id);
}

/**
 * The hole a site id belongs to: `hole#x/ask#1` -> `hole#x`; the id of a hole itself or of an out-of-body site -> undefined.
 * Only one prefix layer is examined (an id has only one); which hole a hole itself belongs to must be asked of the site-table `fill`.
 */
export function holePrefixOf(siteId: string): string | undefined {
  const cut = siteId.indexOf("/");
  return cut < 0 ? undefined : siteId.slice(0, cut);
}
