/**
 * The package-own deterministic hash: FNV-1a (32-bit) over canonicalized JSON.
 * node:crypto is not used - src/ stays pure and portable; the hash serves only as a defensive consistency check at replay
 * (not a cryptographic use, low collision-resistance requirements; determinism and portability are the point).
 */

/**
 * Canonical JSON serialization: object keys sorted by code point, giving a stable byte order to semantically equal values.
 * Covers only the JSON values host calls will use (string/number/boolean/null/array/plain object).
 * Non-JSON values like undefined / functions should never appear on this path; when met, they serialize as "null" to keep the function total.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    // Primitives: handed to JSON.stringify (number/boolean/string); undefined/functions fall back to null.
    const s = JSON.stringify(value);
    return s === undefined ? "null" : s;
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const v = obj[key];
    // Skips undefined members, consistent with the JSON.stringify object semantics.
    if (v === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(v)}`);
  }
  return `{${parts.join(",")}}`;
}

/** The FNV-1a 32-bit hash, output as an 8-hex-digit string. */
export function fnv1a(input: string): string {
  // The FNV offset basis / prime (32-bit). Math.imul guarantees 32-bit multiplication wraparound.
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i) & 0xff;
    // The high bytes are folded in too, avoiding hashing only the low bytes and losing the discrimination of multibyte characters.
    hash ^= (input.charCodeAt(i) >> 8) & 0xff;
    hash = Math.imul(hash, 0x01000193);
  }
  // Converted to unsigned and zero-padded to 8 hex digits.
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Computes the defensive hash of one host-call input: FNV-1a over canonicalized JSON. */
export function inputHash(value: unknown): string {
  return fnv1a(canonicalJson(value));
}
