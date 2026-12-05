import type { JsonSchema } from "./types.js";

/**
 * Deterministic serialization: recursively sort the object keys of a schema, then JSON.stringify, keeping snapshots stable regardless of the
 * insertion order at emission. Arrays (enum/required/prefixItems/anyOf etc.) keep their original order untouched -
 * their order is meaningful (and fixed by the checker property/member order).
 */

export function serializeSchema(schema: JsonSchema): string {
  return `${JSON.stringify(canonicalize(schema), null, 2)}\n`;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}
