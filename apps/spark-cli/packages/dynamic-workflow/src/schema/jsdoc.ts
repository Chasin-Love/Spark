import ts from "typescript";
import type { JsonSchema, JsonValue } from "./types.js";

/**
 * JSDoc harvesting: extracts the documentation comments and supported
 * constraint tags on symbols (interface members, type aliases, ask result types) into JSON Schema fragments.
 *
 * - documentation body -> `description`.
 * - tag subset -> constraint keywords: `@minimum @maximum @exclusiveMinimum @exclusiveMaximum`.
 *   @minLength @maxLength @pattern @format @minItems @maxItems @default`。
 *
 * Tags outside the subset are silently ignored (not an error).
 */

/** Number-taking tags -> the corresponding numeric keyword names. */
const NUMERIC_TAGS: Record<string, keyof JsonSchema> = {
  exclusiveMaximum: "exclusiveMaximum",
  exclusiveMinimum: "exclusiveMinimum",
  maximum: "maximum",
  maxItems: "maxItems",
  maxLength: "maxLength",
  minimum: "minimum",
  minItems: "minItems",
  minLength: "minLength",
};

/** String-taking tags -> the corresponding string keyword names. */
const STRING_TAGS: Record<string, keyof JsonSchema> = {
  format: "format",
  pattern: "pattern",
};

/**
 * Harvests the description and constraint tags on a symbol, returning a schema fragment with only the relevant keywords,
 * for the synthesis side to merge into the schema of that symbol.
 */
export function harvestConstraints(symbol: ts.Symbol, checker: ts.TypeChecker): Partial<JsonSchema> {
  const out: Partial<JsonSchema> = {};

  const doc = ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim();
  if (doc.length > 0) out.description = doc;

  for (const tag of symbol.getJsDocTags(checker)) applyTag(out, tag);
  return out;
}

function applyTag(out: Partial<JsonSchema>, tag: ts.JSDocTagInfo): void {
  const raw = ts.displayPartsToString(tag.text).trim();

  const numericKey = NUMERIC_TAGS[tag.name];
  if (numericKey !== undefined) {
    const value = Number(raw);
    if (Number.isFinite(value)) (out as Record<string, unknown>)[numericKey] = value;
    return;
  }

  const stringKey = STRING_TAGS[tag.name];
  if (stringKey !== undefined) {
    if (raw.length > 0) (out as Record<string, unknown>)[stringKey] = raw;
    return;
  }

  if (tag.name === "default") {
    out.default = parseDefault(raw);
  }
  // Tags outside the subset: ignored.
}

/** The `@default` value is parsed as JSON first (number/boolean/object/array/quoted string), falling back to a bare string on failure. */
function parseDefault(raw: string): JsonValue {
  if (raw.length === 0) return "";
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return raw;
  }
}

/** Merges a harvested fragment into an existing schema: constraint keywords are added, description never overwrites an existing value. */
export function mergeConstraints(schema: JsonSchema, extra: Partial<JsonSchema>): JsonSchema {
  const merged: JsonSchema = { ...schema };
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) continue;
    if (key === "description" && merged.description !== undefined) continue;
    (merged as Record<string, unknown>)[key] = value;
  }
  return merged;
}
